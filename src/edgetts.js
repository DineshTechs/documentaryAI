'use strict';
// Microsoft Edge "Read aloud" neural voices: free, no key (the same service the Edge browser uses).
// Unofficial: Microsoft can change it, so it is offered as a backup voice. The browser version it must claim changes
// with Edge releases; on a refusal the current Edge version is looked up and the request is tried once more.
// Small WebSocket client of our own (no packages needed, works on any Node version).
const https = require('https');
const http = require('http');
const crypto = require('crypto');

const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const HOST = 'speech.platform.bing.com';
let EDGE_VERSION = '143.0.3650.75';

const VOICES = [
  ['hi-IN-MadhurNeural', 'Madhur · Hindi · male'], ['hi-IN-SwaraNeural', 'Swara · Hindi · female'],
  ['en-IN-PrabhatNeural', 'Prabhat · English (India) · male'], ['en-IN-NeerjaNeural', 'Neerja · English (India) · female'],
  ['en-US-AndrewNeural', 'Andrew · English (US) · male'], ['en-US-GuyNeural', 'Guy · English (US) · male'],
  ['en-US-AriaNeural', 'Aria · English (US) · female'], ['en-GB-RyanNeural', 'Ryan · English (UK) · male'],
  ['en-GB-SoniaNeural', 'Sonia · English (UK) · female'], ['bn-IN-BashkarNeural', 'Bashkar · Bengali · male'],
  ['ta-IN-ValluvarNeural', 'Valluvar · Tamil · male'], ['te-IN-MohanNeural', 'Mohan · Telugu · male'],
  ['mr-IN-ManoharNeural', 'Manohar · Marathi · male'], ['gu-IN-NiranjanNeural', 'Niranjan · Gujarati · male'],
  ['ur-IN-SalmanNeural', 'Salman · Urdu · male'], ['pa-IN-OjasNeural', 'Ojas · Punjabi · male'],
];
const defaultVoice = (lang) => (/hindi|हिन्दी|हिंदी|bhojpuri|hi\b/i.test(lang || '') ? 'hi-IN-MadhurNeural' : 'en-IN-PrabhatNeural');

let skew = 0; // seconds our clock differs from Microsoft's (corrected from the Date header of a refusal)
function secMsGec() {
  let t = Math.floor(Date.now() / 1000 + skew) + 11644473600; // Windows epoch
  t -= t % 300;
  return crypto.createHash('sha256').update(`${BigInt(t) * 10000000n}${TOKEN}`).digest('hex').toUpperCase();
}

// --- minimal WebSocket client (RFC 6455): text out, text + binary in
function wsConnect(url, headers, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'wss:' ? https : http;
    const key = crypto.randomBytes(16).toString('base64');
    const req = lib.request({
      host: u.hostname, port: u.port || (u.protocol === 'wss:' ? 443 : 80), path: u.pathname + u.search, method: 'GET',
      headers: { ...headers, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13', Host: u.host },
      timeout,
    });
    req.on('response', (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => reject(Object.assign(new Error(`HTTP ${res.statusCode}${b ? `: ${b.slice(0, 200)}` : ''}`), { status: res.statusCode, date: res.headers.date }))); });
    req.on('timeout', () => req.destroy(new Error('connection timed out')));
    req.on('error', reject);
    req.on('upgrade', (res, socket, head) => {
      const expect = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      if (res.headers['sec-websocket-accept'] !== expect) { socket.destroy(); return reject(new Error('bad WebSocket handshake')); }
      const ws = { socket, onmessage: null, onclose: null, closed: false };
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0), frag = null, fragOp = 0;
      socket.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          if (buf.length < 2) return;
          const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          const mOff = off; if (masked) off += 4;
          if (buf.length < off + len) return;
          let payload = buf.subarray(off, off + len);
          if (masked) { const m = buf.subarray(mOff, mOff + 4); payload = Buffer.from(payload.map((b, i) => b ^ m[i % 4])); }
          buf = buf.subarray(off + len);
          if (op === 8) { ws.closed = true; socket.end(); if (ws.onclose) ws.onclose(); return; }
          if (op === 9) { send(ws, payload, 10); continue; } // ping -> pong
          if (op === 10) continue;
          if (op === 0) { frag = Buffer.concat([frag || Buffer.alloc(0), payload]); if (!fin) continue; payload = frag; frag = null; }
          else if (!fin) { frag = Buffer.from(payload); fragOp = op; continue; }
          const kind = op === 0 ? fragOp : op;
          if (ws.onmessage) ws.onmessage(kind === 1 ? payload.toString('utf8') : Buffer.from(payload), kind === 2);
        }
      });
      socket.on('close', () => { if (!ws.closed) { ws.closed = true; if (ws.onclose) ws.onclose(); } });
      socket.on('error', () => {});
      resolve(ws);
    });
    req.end();
  });
}
function send(ws, data, op = 1) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const mask = crypto.randomBytes(4), len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | op, 0x80 | len])
    : len < 65536 ? Buffer.from([0x80 | op, 0x80 | 126, len >> 8, len & 255])
      : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(len), 2); return h; })();
  const body = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
  ws.socket.write(Buffer.concat([head, mask, body]));
}
const close = (ws) => { try { send(ws, Buffer.alloc(0), 8); ws.socket.end(); } catch (_) { /* */ } };

// --- the Read-aloud protocol
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const stamp = () => new Date().toUTCString().replace('GMT', 'GMT+0000 (Coordinated Universal Time)');

async function latestEdgeVersion() {
  try {
    const r = await fetch('https://edgeupdates.microsoft.com/api/products', { signal: AbortSignal.timeout(15000) });
    const j = await r.json();
    const stable = (j || []).find((p) => p.Product === 'Stable');
    const rel = ((stable && stable.Releases) || []).find((x) => x.Platform === 'Windows') || ((stable && stable.Releases) || [])[0];
    return rel && rel.ProductVersion ? rel.ProductVersion : null;
  } catch (_) { return null; }
}

async function speakOnce(text, { voice, rate = '+0%', pitch = '+0Hz', baseUrl } = {}) {
  const major = EDGE_VERSION.split('.')[0];
  const conn = crypto.randomUUID().replace(/-/g, '');
  const url = baseUrl || `wss://${HOST}/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TOKEN}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=1-${EDGE_VERSION}&ConnectionId=${conn}`;
  const ws = await wsConnect(url, {
    Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold', Pragma: 'no-cache', 'Cache-Control': 'no-cache',
    'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36 Edg/${major}.0.0.0`,
    'Accept-Encoding': 'gzip, deflate, br, zstd', 'Accept-Language': 'en-US,en;q=0.9',
    Cookie: `muid=${crypto.randomBytes(16).toString('hex').toUpperCase()};`, // Microsoft now refuses requests without it
  });
  return new Promise((resolve, reject) => {
    const chunks = [];
    const timer = setTimeout(() => { close(ws); reject(new Error('Edge voice: no answer in 90 s')); }, 90000);
    const done = (err) => { clearTimeout(timer); close(ws); if (err) reject(err); else if (!chunks.length) reject(new Error('Edge voice: no audio came back (voice name wrong?)')); else resolve(Buffer.concat(chunks)); };
    ws.onmessage = (msg, binary) => {
      if (binary) {
        const hl = msg.readUInt16BE(0);
        const head = msg.subarray(2, 2 + hl).toString('utf8');
        if (/Path:audio/.test(head)) chunks.push(msg.subarray(2 + hl));
      } else if (/Path:turn\.end/.test(msg)) done();
    };
    ws.onclose = () => done(chunks.length ? null : new Error('Edge voice: connection closed before any audio'));
    send(ws, `X-Timestamp:${stamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
      '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}');
    const id = crypto.randomUUID().replace(/-/g, '');
    send(ws, `X-RequestId:${id}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp()}Z\r\nPath:ssml\r\n\r\n` +
      `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${xmlEsc(voice)}'><prosody pitch='${pitch}' rate='${rate}' volume='+0%'>${xmlEsc(text)}</prosody></voice></speak>`);
  });
}

async function speak(text, opts = {}) {
  const voice = opts.voice || 'en-IN-PrabhatNeural';
  try { return await speakOnce(text, { ...opts, voice }); }
  catch (e) {
    if (e.status !== 403 || opts.baseUrl) throw new Error(`Edge voice: ${e.message}`);
    // refused: correct our clock from Microsoft's (the token depends on the time) and use the current Edge version
    if (e.date) { const d = Date.parse(e.date); if (d) skew = (d - Date.now()) / 1000; }
    const v = await latestEdgeVersion();
    if (v) EDGE_VERSION = v;
    try { return await speakOnce(text, { ...opts, voice }); }
    catch (e2) { throw new Error(`Edge voice refused the request (${e2.message}; Edge version ${EDGE_VERSION}). Microsoft may have changed or blocked the service from this server.`); }
  }
}

module.exports = { speak, VOICES, defaultVoice, secMsGec, _wsConnect: wsConnect, _send: send, _setVersion: (v) => { EDGE_VERSION = v; } };
