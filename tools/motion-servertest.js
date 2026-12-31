#!/usr/bin/env node
'use strict';
// Motion graphics, step 1: can this server draw and encode vertical video fast enough?
// Renders 5 s of 1080x1920 at 30 fps with @napi-rs/canvas, piping raw RGBA frames into ffmpeg (no PNG per frame,
// waits for ffmpeg when its input is full), and prints render time and peak memory. It also writes one still with a
// Hindi line (conjuncts) so the text shaping can be checked by eye.
//
//   node tools/motion-servertest.js            -> out in data/motion-test/
//   node tools/motion-servertest.js --seconds 10 --threads 2
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createCanvas } = require('@napi-rs/canvas');
const ff = require('../src/renderer/ffmpeg');
const { registerMotionFonts, font } = require('../src/motion/fonts');

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const W = 1080, H = 1920, FPS = 30, SECS = +arg('seconds', 5), THREADS = String(arg('threads', 2)), PRESET = arg('preset', 'veryfast'), CRF = String(arg('crf', 20));
const OUT = path.resolve(__dirname, '..', 'data', 'motion-test');
fs.mkdirSync(OUT, { recursive: true });

// peak memory: this process (sampled) and ffmpeg (VmHWM from /proc on Linux)
let peakNode = 0, peakFf = 0;
const sample = (pid) => {
  peakNode = Math.max(peakNode, process.memoryUsage().rss);
  try { const m = /VmHWM:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); if (m) peakFf = Math.max(peakFf, +m[1] * 1024); } catch (_) { /* not Linux */ }
};
const mb = (b) => `${(b / 1048576).toFixed(0)} MB`;

// ---- a frame in the reference style: sunburst, rising words, a chip, a bouncing ₹ card, a Hindi line
const Y = '#F6B319', K = '#1B1A3A', Wc = '#FFF6E0', R = '#E4432B';
const cl = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), out = (p) => 1 - Math.pow(1 - p, 3);
const back = (p) => (p <= 0 ? 0 : p >= 1 ? 1 : 1 + 2.5 * Math.pow(p - 1, 3) + 1.5 * Math.pow(p - 1, 2));
const s = (t, a, d) => cl((t - a) / d);
function words(c, str, x, y, z, col, t, t0, al = 'left') {
  c.font = font(z); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  const ws = str.split(' '), sp = c.measureText(' ').width, wd = ws.map((w) => c.measureText(w).width);
  const tot = wd.reduce((a, b) => a + b, 0) + sp * (ws.length - 1);
  let X = al === 'center' ? x - tot / 2 : x;
  ws.forEach((w, i) => { const p = out(s(t, t0 + i * 0.13, 0.35)); if (p > 0) { c.globalAlpha = p; c.fillStyle = col; c.fillText(w, X, y + (1 - p) * 50); c.globalAlpha = 1; } X += wd[i] + sp; });
}
function frame(c, t) {
  c.fillStyle = Y; c.fillRect(0, 0, W, H);
  c.save(); c.translate(540, 900); c.rotate(t * 0.04); c.fillStyle = '#FBC746';
  for (let i = 0; i < 14; i++) { c.rotate(Math.PI / 7); c.beginPath(); c.moveTo(0, 0); c.lineTo(-150, 1500); c.lineTo(150, 1500); c.fill(); }
  c.restore();
  words(c, 'Aapka ₹100', 90, 370, 128, K, t, -0.35);
  words(c, 'chhota ho raha hai.', 90, 500, 88, '#B3200C', t, 1);
  const k = back(s(t, 0.3, 0.5));
  if (k > 0) {
    c.save(); c.translate(540, 940); c.rotate(Math.sin(t * 5) * 0.03); c.scale(k, k);
    c.beginPath(); c.roundRect(-380 + 16, -200 + 18, 760, 400, 34); c.fillStyle = K; c.fill();
    c.beginPath(); c.roundRect(-380, -200, 760, 400, 34); c.fillStyle = '#BFE3CF'; c.fill(); c.lineWidth = 12; c.strokeStyle = K; c.stroke();
    c.font = font(180); c.textAlign = 'center'; c.fillStyle = K; c.fillText('₹100', 0, 62); c.restore();
  }
  const p = back(s(t, 1.6, 0.4));
  if (p > 0) {
    c.save(); c.translate(540, 1240); c.scale(p, p); c.font = font(46); const w = c.measureText('12 SAAL BAAD').width + 72;
    c.beginPath(); c.roundRect(-w / 2, -44, w, 88, 44); c.fillStyle = R; c.fill(); c.fillStyle = Wc; c.textAlign = 'center'; c.fillText('12 SAAL BAAD', 0, 17); c.restore();
  }
  words(c, 'शक्ति, प्रश्न, क्या, ज़्यादा', 540, 1420, 84, K, t, 2.2, 'center');
  words(c, 'Bina kharch kiye.', 540, 1530, 64, K, t, 2.8, 'center');
}

async function main() {
  registerMotionFonts();
  const bin = ff.ffmpegPath();
  const file = path.join(OUT, 'servertest.mp4');
  const tmp = file + '.part.mp4';
  const canvas = createCanvas(W, H), c = canvas.getContext('2d');
  // the still for checking Hindi letters
  frame(c, 4.5);
  fs.writeFileSync(path.join(OUT, 'servertest-hindi.png'), canvas.toBuffer('image/png'));

  const args = ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', PRESET, '-crf', CRF, '-pix_fmt', 'yuv420p', '-threads', THREADS, '-movflags', '+faststart', tmp];
  const t0 = Date.now();
  const p = ff.spawnSafe(bin, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = ''; p.stderr.on('data', (d) => { err += d; });
  const ended = new Promise((res) => p.on('close', res));
  const timer = setInterval(() => sample(p.pid), 200);
  let drawMs = 0, waitMs = 0;
  const total = Math.round(SECS * FPS);
  for (let i = 0; i < total; i++) {
    const a = Date.now();
    frame(c, i / FPS);
    // raw RGBA (8.3 MB): canvas.data() is the pixel memory itself; copied once so the next frame can be drawn while
    // ffmpeg still reads this one
    const buf = Buffer.from(typeof canvas.data === 'function' ? canvas.data() : c.getImageData(0, 0, W, H).data);
    drawMs += Date.now() - a;
    const b = Date.now();
    if (!p.stdin.write(buf)) await new Promise((r) => p.stdin.once('drain', r)); // backpressure
    waitMs += Date.now() - b;
    if (i % 30 === 0) { sample(p.pid); process.stdout.write(`\r  frame ${i}/${total}`); }
  }
  p.stdin.end();
  const code = await ended;
  clearInterval(timer);
  const secs = (Date.now() - t0) / 1000;
  if (code !== 0) { console.error(`\nffmpeg failed (${code}): ${err.slice(-800)}`); process.exit(1); }
  fs.renameSync(tmp, file);
  const dur = await ff.duration(file).catch(() => 0);
  console.log(`\n
Motion graphics server test
  video:          ${file} (${(fs.statSync(file).size / 1048576).toFixed(1)} MB, ${dur.toFixed(2)} s, ${W}x${H} @ ${FPS} fps)
  hindi still:    ${path.join(OUT, 'servertest-hindi.png')}
  render time:    ${secs.toFixed(1)} s for ${SECS} s of video  (${(total / secs).toFixed(1)} frames/s, ${(secs / SECS).toFixed(2)}x real time)
  drawing:        ${(drawMs / total).toFixed(1)} ms per frame;  waiting for ffmpeg: ${(waitMs / total).toFixed(1)} ms per frame
  peak memory:    node ${mb(peakNode)}${peakFf ? `, ffmpeg ${mb(peakFf)}` : ''}
  encoder:        libx264 -preset ${PRESET} -crf ${CRF} -threads ${THREADS}
  machine:        ${os.cpus().length} CPU(s), ${mb(os.totalmem())} RAM, node ${process.version}, ffmpeg ${bin}
  estimate:       a 45 s Short ≈ ${Math.round((secs / SECS) * 45)} s, an 8 min film ≈ ${Math.round((secs / SECS) * 480 / 60)} min`);
}
main().catch((e) => { console.error('Test failed:', e.message); process.exit(1); });
