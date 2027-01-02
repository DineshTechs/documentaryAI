'use strict';
// Documentary Studio web server (plain Node.js http; works on cPanel "Setup Node.js App", any VPS, or your PC).
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const config = require('./config');
const store = require('./store');
const llm = require('./llm');
const tts = require('./tts');
const agent = require('./agent');
const services = require('./services');
const youtube = require('./youtube');
const seo = require('./seo');
const research = require('./research');
const { LOOKS } = require('./renderer/looks');
const { Router, HttpError, jsonBody, multipart, readCookie, cookieHeader, json, sendFile } = require('./http');
const httpLib = require('./http');
let pieceLoaded = false;
const loadPiece = () => { if (pieceLoaded) return; pieceLoaded = true; const kb = +store.getSetting('stream_piece_kb', 0); if (kb >= 512) httpLib.PIECE.bytes = kb * 1024; };

const STATIC = path.join(config.ROOT, 'static');
const r = new Router();
const SESSION = 'ds_session';


const loggedIn = (req) => !config.APP_PASSWORD || (readCookie(req, SESSION) || {}).ok === true
  || (httpTok(req) || {}).ok === true; // Telegram Mini App: signed token in a header (cookies can be blocked in Telegram's web/desktop apps)
function httpTok(req) { return require('./http').readToken(String(req.headers['x-session'] || (req.query && req.query.st) || '')); }
const projectOr404 = (id) => { const p = store.getProject(id); if (!p) throw new HttpError(404, 'Film not found'); return p; };
const root = (p) => agent.projectRoot(p);

function projectJson(p) {
  let estimate = null;
  if (p.kind !== 'motion') { try { estimate = require('./eta').estimate(p); } catch (_) {} }
  return { ...p, running: agent.isRunning(p.id), eta: estimate };
}

// ---------------------------------------------------------------- auth
// which code is running (git commit + start time), so a deploy can be checked from outside
const STARTED = new Date().toISOString();
const COMMIT = (() => {
  try {
    const g = path.join(config.ROOT, '.git');
    const head = fs.readFileSync(path.join(g, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head.slice(0, 7);
    const ref = head.slice(4).trim();
    try { return fs.readFileSync(path.join(g, ref), 'utf8').trim().slice(0, 7); }
    catch (_) { const m = fs.readFileSync(path.join(g, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`)); return m ? m.slice(0, 7) : null; }
  } catch (_) { return null; }
})();
// public Privacy Policy and Terms of Service (needed for Google's OAuth consent screen)
const legal = require('./legal');
const htmlPage = (res, html) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }); res.end(html); };
// "/" : public home page for visitors (Google checks it); the app itself for the logged-in owner. /login always opens the app.
r.get('/', (req, res) => (loggedIn(req) ? sendFile(req, res, path.join(STATIC, 'index.html')) : htmlPage(res, legal.home(req.headers.host))));
for (const u of ['/login', '/app']) r.get(u, (req, res) => sendFile(req, res, path.join(STATIC, 'index.html')));
for (const u of ['/privacy', '/privacy-policy']) r.get(u, (req, res) => htmlPage(res, legal.privacy(req.headers.host)));
for (const u of ['/terms', '/terms-of-service', '/tos']) r.get(u, (req, res) => htmlPage(res, legal.terms(req.headers.host)));
// ---------------------------------------------------------------- Telegram Mini App + autopilot
r.get('/tg', (req, res) => sendFile(req, res, path.join(STATIC, 'tg.html')));
r.post('/api/tg/login', async (req, res) => {
  const { initData = '' } = await jsonBody(req);
  const user = telegram.verifyWebApp(String(initData));
  if (!user) return json(res, { error: 'Not allowed. Pair this Telegram account with the bot first (Settings → Telegram), then open the app from the bot.' }, 403);
  json(res, { ok: true, token: require('./http').signToken({ ok: true, tg: user.id }), name: user.first_name || '' }, 200, { 'set-cookie': cookieHeader(req, SESSION, { ok: true, tg: user.id }) });
});
const autopilot = require('./autopilot');
// ---------------------------------------------------------------- channels (Settings → Channels)
const channelsLib = require('./channels');
const chParam = (req) => (channelsLib.exists(req.query.channel) ? req.query.channel : 'main');
const channelJson = (c) => ({ ...c, youtube: { connected: youtube.connectedAs(c.id), channel: (youtube.loginOf(c.id) || {}).channel_title || null },
  films: store.projects().filter((p) => channelsLib.idOf(p) === c.id).length, ideas: store.ideas().filter((i) => channelsLib.idOf(i) === c.id && !i.project_id).length });
r.get('/api/channels', (req, res) => json(res, channelsLib.list().map(channelJson)));
r.post('/api/channels', async (req, res) => { try { const c = channelsLib.add(await jsonBody(req)); if (c.autofill && c.autofill.enabled) require('./ideafill').fill(c.id).catch(() => {}); json(res, channelJson(c)); } catch (e) { throw new HttpError(400, e.message); } });
r.put('/api/channels/:cid', async (req, res, { cid }) => { try { json(res, channelJson(channelsLib.update(cid, await jsonBody(req)))); } catch (e) { throw new HttpError(400, e.message); } });
r.post('/api/channels/:cid/fill', async (req, res, { cid }) => { if (!channelsLib.exists(cid)) throw new HttpError(404, 'No such channel'); try { json(res, await require('./ideafill').fill(cid, { force: true })); } catch (e) { throw new HttpError(400, e.message); } });
r.delete('/api/channels/:cid', (req, res, { cid }) => { try { channelsLib.remove(cid); json(res, { ok: true }); } catch (e) { throw new HttpError(400, e.message); } });

r.get('/api/autopilot', (req, res) => json(res, autopilot.status(chParam(req))));
r.get('/api/system', (req, res) => json(res, require('./system').status()));
r.post('/api/system/clean', async (req, res) => { const b = await jsonBody(req); json(res, require('./system').clean(Array.isArray(b.kinds) ? b.kinds : null)); });
r.put('/api/autopilot', async (req, res) => { try { json(res, autopilot.save(await jsonBody(req), chParam(req))); } catch (e) { throw new HttpError(400, e.message); } });
r.get('/api/shorts-autopilot', (req, res) => json(res, autopilot.shortsStatus(chParam(req))));
r.put('/api/shorts-autopilot', async (req, res) => { try { json(res, autopilot.saveShorts(await jsonBody(req), chParam(req))); } catch (e) { throw new HttpError(400, e.message); } });
r.post('/api/shorts-autopilot/run', async (req, res) => { try { const p = await autopilot.runNow('manual', 'shorts', chParam(req)); json(res, { id: p.id, title: p.title }); } catch (e) { throw new HttpError(400, e.message); } });
r.post('/api/autopilot/run', async (req, res) => { try { const p = await autopilot.runNow('manual', 'films', chParam(req)); json(res, { id: p.id, title: p.title }); } catch (e) { throw new HttpError(400, e.message); } });

r.get('/api/health', (req, res) => json(res, { ok: true, app: 'documentary-studio', logged_in: loggedIn(req), commit: COMMIT, started: STARTED, piece_kb: (loadPiece(), 0) || Math.round(httpLib.PIECE.bytes / 1024) }));
// test how big a response the hosting lets through: /api/health/bytes?kb=2048 (plain text, max 32 MB)
r.get('/api/health/bytes', (req, res) => {
  const kb = Math.max(1, Math.min(32768, parseInt(req.query.kb || '1024', 10) || 1024));
  const line = 'documentary-studio size test '.padEnd(1023, '.') + '\n';
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': kb * 1024, 'cache-control': 'no-store' });
  let n = 0; const more = () => { while (n < kb) { n++; if (!res.write(line)) return res.once('drain', more); } res.end(); }; more();
});
// the browser found the largest piece the hosting allows: use it for videos too
r.post('/api/stream-piece', async (req, res) => {
  const kb = Math.max(512, Math.min(16384, parseInt((await jsonBody(req)).kb, 10) || 2048));
  httpLib.PIECE.bytes = kb * 1024; store.setSetting('stream_piece_kb', kb);
  json(res, { piece_kb: kb });
});
// Too many wrong passwords from one address → locked for 15 minutes (the app can be on the internet)
const FAILS = new Map();
const clientIp = (req) => String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
r.post('/api/login', async (req, res) => {
  const ip = clientIp(req), now = Date.now();
  const f = FAILS.get(ip) || { n: 0, until: 0, first: now };
  if (f.until > now) return json(res, { error: `Too many wrong passwords. Try again in ${Math.ceil((f.until - now) / 60000)} min.` }, 429);
  const { password = '' } = await jsonBody(req);
  const a = Buffer.from(String(password)), b = Buffer.from(config.APP_PASSWORD);
  if (config.APP_PASSWORD && a.length === b.length && crypto.timingSafeEqual(a, b)) {
    FAILS.delete(ip);
    return json(res, { ok: true }, 200, { 'set-cookie': cookieHeader(req, SESSION, { ok: true }) });
  }
  if (now - f.first > 15 * 60000) Object.assign(f, { n: 0, first: now });
  f.n += 1; if (f.n >= 10) f.until = now + 15 * 60000;
  FAILS.set(ip, f); if (FAILS.size > 5000) FAILS.clear();
  await new Promise((s) => setTimeout(s, 1000));
  json(res, { error: config.APP_PASSWORD ? 'Wrong password' : 'Set APP_PASSWORD in .env first' }, 403);
});
r.post('/api/logout', (req, res) => json(res, { ok: true }, 200, { 'set-cookie': `${SESSION}=; Path=/; Max-Age=0` }));

// ---------------------------------------------------------------- settings
const SETTING_KEYS = ['providers', 'default_llm', 'tts', 'youtube', 'channel', 'search', 'telegram', 'llm_prices'];
const MASK = '••••';
const SECRET = /(key|secret|token)$/i;
const HIDDEN = new Set(['access_token', 'refresh_token', 'expires_at', 'allowed', 'pair_code']);
function mask(o) {
  if (Array.isArray(o) || !o || typeof o !== 'object') return o;
  const out = {};
  for (const [k, v] of Object.entries(o)) {
    if (HIDDEN.has(k)) continue;
    out[k] = SECRET.test(k) && typeof v === 'string' && v ? MASK + v.slice(-4) : mask(v);
  }
  return out;
}
function merge(nw, old) {
  if (nw && typeof nw === 'object' && !Array.isArray(nw)) {
    const out = { ...(old && typeof old === 'object' ? old : {}) };
    for (const [k, v] of Object.entries(nw)) {
      if (HIDDEN.has(k)) continue;
      if (typeof v === 'string' && v.startsWith(MASK)) continue;
      out[k] = merge(v, out[k]);
    }
    return out;
  }
  return nw;
}
// Code changed on disk since this process started? (git pull / new files without a restart)
const codeStamp = () => {
  let max = 0;
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) walk(p); else if (/\.(js|md)$/.test(f.name)) max = Math.max(max, fs.statSync(p).mtimeMs);
  } };
  try { walk(__dirname); } catch (_) {}
  return max;
};
const STARTED_CODE = codeStamp();
const STARTED_AT = Date.now();
function settingsJson(req) {
  const data = Object.fromEntries(SETTING_KEYS.map((k) => [k, store.getSetting(k, {}) || {}]));
  const yt = data.youtube;
  data.youtube_status = { connected: !!yt.refresh_token, channel: yt.channel_title || null, redirect_uri: youtube.redirectUri(req) };
  const out = mask(data);
  out.llm_priority = llm.priorityList();
  out.llm_order = store.getSetting('llm_order', []) || [];
  out.llm_status = llm.providerStatus();
  // usage + the price used for every model you have set up or used
  const months = store.getSetting('usage_monthly', {}) || {};
  const models = new Map();
  for (const m of Object.values(months)) for (const k of Object.keys(m.by_model || {})) { const [pr, ...rest] = k.split(':'); models.set(k, [pr, rest.join(':')]); }
  for (const [pr, c] of Object.entries(store.getSetting('providers', {}) || {})) if (c && c.model) models.set(`${pr}:${c.model}`, [pr, c.model]);
  out.usage = { today: llm.usageDay(), days: store.getSetting('usage_daily', {}) || {}, months, prices: [...models.values()].filter(([, m]) => m).map(([pr, m]) => { const x = llm.priceFor(pr, m); return { provider: pr, model: m, price: x && x.p, source: x ? x.source : null }; }) };
  out.system = { database: store.status(), node: process.version, version: require('../package.json').version, url: youtube.publicUrl(req),
    data_dir: config.DATA_DIR, films: store.projects().length, restart_needed: codeStamp() > STARTED_CODE + 1000, pid: process.pid, started: STARTED_AT };
  return out;
}
r.get('/api/settings', async (req, res) => { await store.reloadSettings(); json(res, settingsJson(req)); });
// Channel profile from just the channel link: fills name, language, style/audience and footer
r.post('/api/channel/analyze', async (req, res) => {
  const { url = '' } = await jsonBody(req);
  const prof = await youtube.analyzeChannel(url);
  const old = store.getSetting('channel', {}) || {};
  store.setSetting('channel', { ...old, ...prof });
  json(res, store.getSetting('channel', {}));
});
r.put('/api/settings', async (req, res) => {
  const body = await jsonBody(req);
  await store.reloadSettings();
  for (const k of SETTING_KEYS) if (k in body) store.setSetting(k, merge(body[k], store.getSetting(k, {}) || {}));
  if (Array.isArray(body.llm_priority)) {
    const list = [...new Set(body.llm_priority.map(String))].filter((k) => llm.PROVIDERS[k]);
    store.setSetting('llm_priority', list);
    // keep the old single "default" in step (Telegram /status and older code read it)
    if (list[0]) store.setSetting('default_llm', { provider: list[0], model: llm.modelFor(list[0]) });
  }
  if (Array.isArray(body.llm_order)) store.setSetting('llm_order', body.llm_order.map(String).filter((k) => llm.PROVIDERS[k]));
  if ('telegram' in body) telegram.configure().catch(() => {});
  store.save(true); await store.flush(); // write to the database now, so other copies of the app see it straight away
  json(res, settingsJson(req));
});
r.post('/api/settings/test-llm', async (req, res) => {
  const b = await jsonBody(req);
  json(res, { ok: true, reply: await llm.test(b.provider, b.model) });
});
r.post('/api/settings/test-tts', async (req, res) => {
  const b = await jsonBody(req).catch(() => ({}));
  const prov = (b && tts.API_PROVIDERS.includes(b.provider) ? b.provider : tts.settings().provider) || 'none';
  if (tts.UPLOAD_PROVIDERS.has(prov)) throw new HttpError(400, 'With this option you upload your own voice-over MP3 to each film, so there is nothing to test here.');
  const out = path.join(config.DATA_DIR, '_tts_test.mp3');
  const t = await tts.synthesize(/hindi/i.test((store.getSetting('channel', {}) || {}).language || '') ? 'यह आपकी डॉक्यूमेंट्री की आवाज़ का परीक्षण है।' : 'This is a test of the narration voice for your documentary.', out, null, prov);
  if (!t.ok) throw new HttpError(400, t.note);
  sendFile(req, res, out);
});
r.get('/api/tts/aiawaaz/:what', async (req, res, { what }) => {
  if (!['voices', 'account'].includes(what)) throw new HttpError(404, 'Not found');
  json(res, { text: await tts.aiawaazInfo(what) });
});
r.get('/api/tts/voices/:provider', async (req, res, { provider }) => {
  if (!['openai', 'elevenlabs', 'aiawaaz', 'edge'].includes(provider)) throw new HttpError(404, 'Not found');
  try {
    let voices = await tts.listVoices(provider, /fresh=1/.test(req.url));
    let plan = null;
    if (provider === 'aiawaaz') { voices = await tts.markAccess(voices); plan = await tts.awaazPlan(); }
    // ElevenLabs free plan: hide Voice Library voices the API refuses (?all=1 shows them)
    if (provider === 'elevenlabs') { plan = (voices[0] || {}).plan || null; if (!/all=1/.test(req.url) && voices.some((v) => v.access === 'ok')) voices = voices.filter((v) => v.access !== 'locked'); }
    json(res, { voices: voices.map(({ raw, ...v }) => v), plan, versions: provider === 'aiawaaz' ? tts.planVersions() : [], check: provider === 'aiawaaz' ? tts.checkJob : null });
  } catch (e) { throw new HttpError(400, e.message); }
});
// test each AI Awaaz voice once (tiny text) to learn which ones the plan includes
r.post('/api/tts/voices/aiawaaz/check', async (req, res) => {
  const b = await jsonBody(req).catch(() => ({}));
  try { json(res, await tts.checkVoices({ onlyUnknown: b.all !== true })); } catch (e) { throw new HttpError(400, e.message); }
});
r.get('/api/tts/voices/aiawaaz/check', async (req, res) => json(res, tts.checkJob));
r.post('/api/tts/voices/aiawaaz/forget', async (req, res) => { store.setSetting('aiawaaz_voice_access', {}); json(res, { ok: true }); });
r.get('/api/llm/models/:provider', async (req, res, { provider }) => {
  if (provider === 'default') provider = llm.defaultProviderModel()[0] || 'anthropic';
  if (!llm.PROVIDERS[provider]) throw new HttpError(404, 'Unknown provider');
  try { json(res, { models: await llm.listModels(provider, /fresh=1/.test(req.url)) }); } catch (e) { throw new HttpError(400, e.message); }
});
r.get('/api/net/check', async (req, res) => {
  const host = new URL(req.url, 'http://x').searchParams.get('host');
  json(res, await require('./netcheck').checkAll(host ? [host] : null));
});
r.get('/api/eta', (req, res) => {
  const d = Math.min(3600, Math.max(10, parseInt(new URL(req.url, 'http://x').searchParams.get('duration') || '90', 10)));
  json(res, require('./eta').estimate({ duration_s: d, stage: 'story', status: 'new' }));
});
r.get('/api/meta', (req, res) => json(res, {
  providers: Object.fromEntries(Object.entries(llm.PROVIDERS).map(([k, v]) => [k, { label: v.label, base_url: v.base_url, model_hint: v.model_hint, no_key: !!v.no_key, note: v.note || '', default_model: v.default_model || '' }])),
  tts_providers: tts.TTS_PROVIDERS, categories: youtube.CATEGORIES, skill_installed: true, stages: agent.STAGES,
  channel_language: (store.getSetting('channel', {}) || {}).language || 'English',
  looks: Object.fromEntries(Object.entries(LOOKS).map(([k, v]) => [k, v.label])),
}));
r.get('/api/setup-check', async (req, res) => {
  const { setupCheck } = require('./check');
  const out = await setupCheck({ render: req.query.render !== '0' });
  json(res, { ok: out.ok, output: out.lines.join('\n') });
});

// ---------------------------------------------------------------- projects
r.get('/api/projects', (req, res) => {
  const list = [...store.projects()].sort((a, b) => b.updated - a.updated).map((p) => {
    const m = store.getMeta(p.id);
    return { ...projectJson(p), youtube: { youtube_id: m.youtube_id, upload_status: m.upload_status, publish_at: m.publish_at } };
  });
  json(res, list);
});
r.post('/api/projects', async (req, res) => {
  const b = await jsonBody(req);
  json(res, projectJson(services.createProject(b, !!b.autostart)));
});
r.get('/api/projects/:id', (req, res, { id }) => json(res, projectJson(projectOr404(id))));
r.patch('/api/projects/:id', async (req, res, { id }) => {
  projectOr404(id);
  const b = await jsonBody(req);
  const allowed = {};
  for (const k of ['title', 'topic', 'brief', 'duration_s', 'look', 'aspect', 'language', 'provider', 'model', 'final_video', 'final_srt', 'picture_strategy']) if (k in b) allowed[k] = b[k];
  if ('picture_strategy' in allowed && !require('./pictureplan').STRATEGIES[allowed.picture_strategy]) delete allowed.picture_strategy;
  json(res, projectJson(store.updateProject(id, allowed)));
});
r.delete('/api/projects/:id', (req, res, { id }) => {
  const p = projectOr404(id);
  agent.stop(id);
  if (req.query.files === '1') fs.rmSync(root(p), { recursive: true, force: true });
  store.deleteProject(id);
  json(res, { ok: true });
});
r.post('/api/projects/:id/start', (req, res, { id }) => { projectOr404(id); services.startOrResume(Number(id)); json(res, projectJson(store.getProject(id))); });
r.post('/api/projects/:id/stop', (req, res, { id }) => { projectOr404(id); agent.stop(Number(id)); json(res, { ok: true }); });
r.post('/api/projects/:id/message', async (req, res, { id }) => {
  projectOr404(id);
  const text = String((await jsonBody(req)).text || '').trim();
  if (!text) throw new HttpError(400, 'Empty message');
  json(res, { result: agent.sendUserMessage(Number(id), text) });
});
r.post('/api/projects/:id/approve', async (req, res, { id }) => {
  projectOr404(id);
  const b = await jsonBody(req);
  json(res, { result: agent.respondApproval(Number(id), !!b.approved, b.feedback || '') });
});
r.post('/api/projects/:id/render', async (req, res, { id }) => {
  projectOr404(id);
  const { quality = 'final' } = await jsonBody(req);
  agent.manualRender(Number(id), quality === 'draft' ? 'draft' : 'final');
  json(res, { ok: true });
});
r.post('/api/projects/:id/reset', (req, res, { id }) => { projectOr404(id); agent.resetConversation(Number(id)); json(res, { ok: true }); });
r.delete('/api/projects/:id/events', async (req, res, { id }) => { projectOr404(id); await store.clearEvents(Number(id)); json(res, { ok: true }); });
r.post('/api/events/clear-all', async (req, res) => { json(res, { ok: true, films: await store.clearEvents() }); });
r.get('/api/projects/:id/events', (req, res, { id }) => {
  const p = projectOr404(id);
  json(res, { events: store.eventsAfter(Number(id), Number(req.query.after || 0)), project: projectJson(p), live: agent.liveOutput(Number(id)) });
});

// ---------------------------------------------------------------- files
r.get('/api/projects/:id/files', (req, res, { id }) => {
  const p = projectOr404(id);
  const base = root(p);
  fs.mkdirSync(base, { recursive: true });
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || out.length > 3000) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else { const st = fs.statSync(full); out.push({ path: path.relative(base, full).split(path.sep).join('/'), size: st.size, mtime: st.mtimeMs / 1000 }); }
    }
  };
  walk(base);
  out.sort((a, b) => a.path.localeCompare(b.path));
  json(res, out);
});
r.get('/api/projects/:id/raw', (req, res, { id }) => {
  const p = projectOr404(id);
  let f;
  try { f = agent.safePath(p, req.query.path || ''); } catch (_) { throw new HttpError(403, 'Forbidden'); }
  loadPiece();
  sendFile(req, res, f, { download: req.query.dl === '1' });
});
// a plain slice of a file (downloads of films over the hosting's 500 MB limit: no Content-Range, so it isn't refused)
r.get('/api/projects/:id/part', (req, res, { id }) => {
  const p = projectOr404(id);
  let f;
  try { f = agent.safePath(p, req.query.path || ''); } catch (_) { throw new HttpError(403, 'Forbidden'); }
  let st; try { st = fs.statSync(f); } catch (_) { throw new HttpError(404, 'Not found'); }
  const start = Math.max(0, parseInt(req.query.start || '0', 10) || 0);
  const len = Math.max(1, Math.min(8 << 20, parseInt(req.query.len || String(2 << 20), 10) || (2 << 20)));
  const end = Math.min(st.size, start + len) - 1;
  if (start >= st.size) { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 0, 'x-file-size': st.size, 'cache-control': 'no-store' }); return res.end(); }
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': end - start + 1, 'x-file-size': st.size, 'cache-control': 'no-store' });
  const rs = fs.createReadStream(f, { start, end });
  res.on('close', () => rs.destroy()); rs.on('error', () => res.destroy()); rs.pipe(res);
});
// lighter 720p copy for the Preview tab when a film is too big for the hosting
r.get('/api/projects/:id/preview-copy', (req, res, { id }) => { const p = projectOr404(id); json(res, require('./previewcopy').status(root(p), String(req.query.path || p.final_video || ''))); });
// Shorts are their own films now (Motion Graphics Shorts, Settings → Shorts); they are no longer cut from documentaries
r.post('/api/projects/:id/shorts', () => { throw new HttpError(410, 'Shorts are no longer cut from documentaries. Make a Short from Films → Shorts.'); });
r.post('/api/projects/:id/preview-copy', async (req, res, { id }) => {
  const p = projectOr404(id);
  const src = String((await jsonBody(req)).path || p.final_video || '');
  agent.safePath(p, src);
  json(res, require('./previewcopy').start(root(p), src));
});
// why won't a video play? size, can the file be read start to end, where the index (moov) is, codecs
r.get('/api/projects/:id/video-check', async (req, res, { id }) => {
  const p = projectOr404(id);
  let f;
  try { f = agent.safePath(p, req.query.path || p.final_video || ''); } catch (_) { throw new HttpError(403, 'Forbidden'); }
  const out = { path: req.query.path || p.final_video, piece_kb: Math.round(httpLib.PIECE.bytes / 1024) };
  try { const st = fs.statSync(f); out.size_mb = +(st.size / 1048576).toFixed(1); out.modified = st.mtime; } catch (e) { out.error = `file missing: ${e.code}`; return json(res, out); }
  const fd = fs.openSync(f, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const readAt = (pos, n) => { const b = Buffer.alloc(Math.min(n, Math.max(0, size - pos))); fs.readSync(fd, b, 0, b.length, pos); return b; };
    try { readAt(0, 1 << 20); readAt(Math.max(0, size - (1 << 20)), 1 << 20); out.readable = true; } catch (e) { out.readable = false; out.read_error = e.message; }
    // fingerprints of a few byte ranges: the browser compares them with what it actually receives
    const crypto = require('crypto');
    out.bytes = out.size_mb ? [0, Math.floor(size / 2), Math.max(0, size - 65536)].map((at) => ({ at, sha: crypto.createHash('sha1').update(readAt(at, 65536)).digest('hex').slice(0, 12) })) : [];
    out.size = size;
    // top-level MP4 boxes: moov before mdat = plays while loading ("faststart")
    const boxes = []; let pos = 0;
    while (pos < size && boxes.length < 12) {
      const h = readAt(pos, 16); if (h.length < 8) break;
      let len = h.readUInt32BE(0); const type = h.toString('latin1', 4, 8);
      if (len === 1 && h.length >= 16) len = Number(h.readBigUInt64BE(8)); else if (len === 0) len = size - pos;
      boxes.push(`${type}${len > 1048576 ? `(${(len / 1048576).toFixed(0)}MB)` : ''}`);
      if (len < 8) break; pos += len;
    }
    out.boxes = boxes.join(' ');
    out.faststart = boxes.findIndex((b) => b.startsWith('moov')) >= 0 && boxes.findIndex((b) => b.startsWith('moov')) < boxes.findIndex((b) => b.startsWith('mdat'));
    out.complete = pos === size;
  } finally { fs.closeSync(fd); }
  try {
    const ff = require('./renderer/ffmpeg');
    const info = await new Promise((resolve) => {
      const pr = ff.spawnSafe(ff.ffmpegPath(), ['-hide_banner', '-i', f], { stdio: ['ignore', 'ignore', 'pipe'] });
      let e = ''; pr.stderr.on('data', (d) => { e += d; }); pr.on('close', () => resolve(e)); pr.on('error', () => resolve(''));
    });
    out.streams = (info.match(/Stream #.*$/gm) || []).map((x) => x.replace(/^Stream #\S+\s*/, '').slice(0, 160));
    const d = info.match(/Duration: ([\d:.]+)/); if (d) out.duration = d[1];
  } catch (_) { /* optional */ }
  json(res, out);
});
r.put('/api/projects/:id/file', async (req, res, { id }) => {
  const p = projectOr404(id);
  const b = await jsonBody(req);
  const f = agent.safePath(p, b.path, true);
  if (String(b.path).endsWith('.json')) { try { JSON.parse(b.content); } catch (e) { throw new HttpError(400, `Not saved: invalid JSON (${e.message})`); } }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, b.content || '');
  store.addEvent(p.id, 'system', `You edited ${b.path}`);
  json(res, { ok: true });
});
r.post('/api/projects/:id/upload', async (req, res, { id }) => {
  const p = projectOr404(id);
  const { fields, files } = await multipart(req);
  const sub = String(fields.dir || 'uploads').replace(/^\/+|\/+$/g, '');
  const dest = agent.safePath(p, sub, true);
  fs.mkdirSync(dest, { recursive: true });
  const saved = [];
  for (const f of files) {
    const name = services.safeFilename(path.basename(f.filename));
    fs.writeFileSync(path.join(dest, name), f.data);
    saved.push(`${sub}/${name}`);
  }
  services.notifyUploads(p.id, saved);
  json(res, { saved });
});

// ---------------------------------------------------------------- pictures storyboard (confirm before rendering)
const storyboard = require('./storyboard');
// ---------------------------------------------------------------- Motion Graphics films (src/motion/film.js)
const motionFilm = () => require('./motion/film');
const motionOr400 = (id) => { const p = projectOr404(id); if (p.kind !== 'motion') throw new HttpError(400, 'Not a Motion Graphics film'); return p; };
// each runs in the film's channel, so the channel's colours and voice apply
const inCh = (p, fn) => channelsLib.run(p.channel_id, fn);
r.get('/api/projects/:id/motion', (req, res, { id }) => { const p = motionOr400(id); json(res, inCh(p, () => motionFilm().editorState(p))); });
r.put('/api/projects/:id/motion', async (req, res, { id }) => {
  const p = motionOr400(id), b = await jsonBody(req);
  try { json(res, inCh(p, () => motionFilm().saveScenes(Number(id), b))); } catch (e) { throw new HttpError(e.status || 400, e.message); }
});
r.post('/api/projects/:id/motion/stills', async (req, res, { id }) => { const p = motionOr400(id); json(res, await inCh(p, () => motionFilm().previewStills(Number(id)))); });
r.post('/api/projects/:id/motion/scene/:n/render', async (req, res, { id, n }) => { const p = motionOr400(id); json(res, await inCh(p, () => motionFilm().renderOneScene(Number(id), Number(n)))); });
r.post('/api/projects/:id/motion/render', (req, res, { id }) => { motionOr400(id); json(res, { result: motionFilm().renderNow(Number(id)) }); });
r.get('/api/motion/settings', (req, res) => {
  const S = require('./motion/script');
  json(res, { ...motionFilm().settings(), themes: channelsLib.run(chParam(req), () => motionFilm().themeNames()), theme_colors: require('./motion/layout').THEMES, languages: S.LANGUAGES, categories: S.CATEGORIES,
    youtube: { connected: require('./youtube').motionConnected(), channel: require('./youtube').motionCreds().channel_title || null } });
});
r.put('/api/motion/settings', async (req, res) => {
  const b = await jsonBody(req), S = require('./motion/script'), cur = motionFilm().settings();
  const n = { language: cur.language, theme: cur.theme, brand: cur.brand };
  if (S.LANGUAGES.includes(b.language)) n.language = b.language;
  if (b.theme === '' || motionFilm().themeNames().includes(b.theme) || b.theme === 'channel') n.theme = b.theme;
  if (b.brand === null) n.brand = null;
  else if (b.brand && typeof b.brand === 'object') {
    const hex = (v) => /^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v) : null;
    const br = {};
    for (const k of ['y', 'ink', 'paper', 'red', 'good', 'mint']) if (hex(b.brand[k])) br[k] = hex(b.brand[k]);
    if (br.y) br.burst = br.y;
    if (br.ink) { br.night = br.ink; }
    n.brand = Object.keys(br).length ? br : null;
  }
  if (n.theme === 'channel' && !n.brand) n.theme = '';
  store.setSetting('motion', n);
  json(res, { ok: true });
});

r.get('/api/projects/:id/storyboard', async (req, res, { id }) => { const p = projectOr404(id); json(res, await storyboard.build(p, root(p))); });
r.get('/api/projects/:id/image-search', async (req, res, { id }) => {
  const p = projectOr404(id);
  const q = String(req.query.q || '').trim();
  if (!q) throw new HttpError(400, 'Type what the picture should show');
  json(res, await storyboard.search(q, { aspect: p.aspect === '9:16' ? 'tall' : '' }));
});
r.post('/api/projects/:id/storyboard/place', async (req, res, { id }) => {
  const p = projectOr404(id);
  const b = await jsonBody(req);
  let src = b.src;
  try {
    if (b.pick) src = await storyboard.fetchPick(root(p), b.pick.source, b.pick.id);
    if (src) agent.safePath(p, src);
    json(res, { ...storyboard.place(p, root(p), { line: b.line, sceneIdx: b.sceneIdx, ref: b.ref, src }), src });
  } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, e.message); }
});
r.post('/api/projects/:id/storyboard/auto', async (req, res, { id }) => {
  const p = projectOr404(id);
  const b = await jsonBody(req);
  try { json(res, await storyboard.autoPick(p, root(p), b.line)); } catch (e) { throw new HttpError(400, e.message); }
});
r.post('/api/projects/:id/storyboard/ask-agent', async (req, res, { id }) => {
  const p = projectOr404(id);
  const notes = ((await jsonBody(req)).notes || []).filter((n) => n && n.line);
  if (!notes.length) throw new HttpError(400, 'Mark at least one line');
  const text = `Change the pictures for these narration lines (find, download and show a matching picture, map or diagram on each line; keep the other lines as they are), then ask me to confirm the pictures again (request_approval kind "pictures"):\n${notes.map((n) => `- ${n.line}${n.note ? `: ${n.note}` : ''}`).join('\n')}`;
  const pr = store.getProject(p.id);
  json(res, { result: pr.status === 'awaiting_approval' ? agent.respondApproval(p.id, false, text) : agent.sendUserMessage(p.id, text) });
});
r.post('/api/projects/:id/storyboard/approve', async (req, res, { id }) => {
  const p = projectOr404(id);
  store.updateProject(p.id, { pictures_approved_sig: storyboard.signature(root(p)), pictures_approved_at: Date.now() });
  const pr = store.getProject(p.id);
  let result = 'confirmed';
  if (pr.status === 'awaiting_approval' && pr.pending && pr.pending.kind === 'pictures') result = agent.respondApproval(p.id, true, 'Pictures confirmed in the Pictures tab.');
  else store.addEvent(p.id, 'system', 'You confirmed the pictures.');
  json(res, { result });
});
r.put('/api/storyboard/settings', async (req, res) => {
  const b = await jsonBody(req);
  if ('confirm' in b) store.setSetting('pictures_confirm', b.confirm !== false);
  if (b.strategy && require('./pictureplan').STRATEGIES[b.strategy]) store.setSetting('picture_strategy', b.strategy);
  json(res, { confirm: storyboard.confirmOn(), strategy: store.getSetting('picture_strategy', 'both') });
});
// whole-script picture pool: build in the background, list it for the Replace dialog
r.post('/api/projects/:id/picture-plan', async (req, res, { id }) => { const p = projectOr404(id); json(res, require('./pictureplan').startJob(p, root(p))); });
r.get('/api/projects/:id/picture-pool', async (req, res, { id }) => { const p = projectOr404(id); json(res, require('./pictureplan').poolFor(root(p), String(req.query.line || ''))); });

// ---------------------------------------------------------------- trending topics
r.get('/api/trends', async (req, res) => {
  if (req.query.cached === '1') return json(res, store.getSetting('trends_cache', null));
  try { json(res, await require('./trends').find({ geo: req.query.geo, lang: req.query.lang, theme: req.query.q, refresh: req.query.refresh === '1' })); }
  catch (e) { throw new HttpError(502, e.message); }
});

// ---------------------------------------------------------------- metadata + YouTube
r.get('/api/projects/:id/metadata', (req, res, { id }) => { projectOr404(id); const m = store.getMeta(Number(id)); json(res, { ...m, upload: youtube.uploadSettings(m) }); });
r.get('/api/youtube/playlists', async (req, res) => json(res, await youtube.playlists()));
r.get('/api/youtube/defaults', (req, res) => json(res, { ...youtube.UPLOAD_DEFAULTS, ...(store.getSetting('youtube_defaults', {}) || {}) }));
r.put('/api/youtube/defaults', async (req, res) => {
  const b = await jsonBody(req), d = {};
  for (const k of Object.keys(youtube.UPLOAD_DEFAULTS)) if (k in b) d[k] = b[k];
  store.setSetting('youtube_defaults', d); json(res, d);
});
r.post('/api/projects/:id/youtube-thumbnail', async (req, res, { id }) => { const p = projectOr404(id); json(res, await youtube.retryThumbnail(p, root(p))); });
r.put('/api/projects/:id/metadata', async (req, res, { id }) => { projectOr404(id); json(res, youtube.saveMeta(Number(id), await jsonBody(req))); });
r.post('/api/projects/:id/metadata/generate', async (req, res, { id }) => { const p = projectOr404(id); json(res, await youtube.generateMetadata(p, root(p))); });
r.post('/api/projects/:id/thumbnail', async (req, res, { id }) => {
  const p = projectOr404(id);
  if ((req.headers['content-type'] || '').startsWith('multipart/')) {
    const { files } = await multipart(req, 20 * 1024 * 1024);
    const f = files[0];
    if (!f) throw new HttpError(400, 'No file');
    const ext = path.extname(f.filename).toLowerCase() || '.jpg';
    if (!['.jpg', '.jpeg', '.png'].includes(ext)) throw new HttpError(400, 'Thumbnail must be JPG or PNG');
    const rel = `uploads/thumbnail${ext}`;
    fs.mkdirSync(path.join(root(p), 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(root(p), rel), f.data);
    youtube.saveMeta(p.id, { thumbnail_path: rel });
    return json(res, { path: rel });
  }
  const b = await jsonBody(req);
  if (b.path) { // choose one of the designed thumbnails
    if (!/^out\/thumb_\d\.png$/.test(b.path) || !fs.existsSync(path.join(root(p), b.path))) throw new HttpError(400, 'Unknown thumbnail');
    youtube.saveMeta(p.id, { thumbnail_path: b.path });
    return json(res, { path: b.path });
  }
  json(res, { path: await youtube.extractThumbnail(p, root(p), Number(b.seconds || 0)) });
});
r.post('/api/projects/:id/thumbnails/design', async (req, res, { id }) => {
  const p = projectOr404(id);
  try { json(res, await youtube.designThumbnails(p, root(p))); } catch (e) { throw new HttpError(400, e.message); }
});
// SEO checklist + score, and a one-click fix that fills in what's missing
const seoReport = (p) => youtube.seoReport(p, root(p));
r.get('/api/projects/:id/seo', async (req, res, { id }) => json(res, await seoReport(projectOr404(id))));
r.post('/api/projects/:id/seo/fix', async (req, res, { id }) => { const p = projectOr404(id); json(res, await youtube.fixSeo(p, root(p))); });
r.post('/api/projects/:id/youtube-upload', async (req, res, { id }) => {
  const p = projectOr404(id);
  await youtube.accessToken();
  if (!youtube.startUpload(p, root(p))) throw new HttpError(400, 'An upload is already running');
  json(res, { ok: true });
});
r.get('/api/youtube/connect', (req, res) => {
  const state = crypto.randomBytes(12).toString('base64url');
  const redirect = youtube.redirectUri(req);
  const account = req.query.account === 'motion' || channelsLib.exists(req.query.account) ? req.query.account : 'main'; // a channel from Settings → Channels (or the older "motion" channel)
  json(res, { url: youtube.authUrl(state, redirect) }, 200, { 'set-cookie': cookieHeader(req, 'ds_oauth', { state, redirect, account }, 900) });
});
r.get(youtube.REDIRECT_PATH, async (req, res) => {
  const c = readCookie(req, 'ds_oauth') || {};
  if (!c.state || req.query.state !== c.state) return json(res, { error: 'Invalid OAuth state. Go back to the app and try again.' }, 400);
  if (req.query.error) { res.writeHead(302, { location: `/#/settings/youtube?yt=${encodeURIComponent(req.query.error)}` }); return res.end(); }
  try { await youtube.exchangeCode(req.query.code, c.redirect, c.account === 'motion' || channelsLib.exists(c.account) ? c.account : 'main'); }
  catch (e) { return json(res, { error: `YouTube connection failed: ${e.message}` }, 400); }
  res.writeHead(302, { location: '/#/settings/youtube?yt=connected', 'set-cookie': 'ds_oauth=; Path=/; Max-Age=0' });
  res.end();
});
r.post('/api/youtube/disconnect', async (req, res) => { const b = await jsonBody(req).catch(() => ({})); youtube.disconnect(b.account === 'motion' || channelsLib.exists(b.account) ? b.account : 'main'); json(res, { ok: true }); });

// ---------------------------------------------------------------- ideas + calendar
const ideasLib = require('./ideas');
r.get('/api/ideas', (req, res) => json(res, ideasLib.board()));
r.post('/api/ideas', async (req, res) => {
  const b = await jsonBody(req);
  if (!String(b.title || '').trim()) throw new HttpError(400, 'Title is required');
  json(res, store.addIdea({ title: b.title.trim(), notes: b.notes || '', status: b.status || 'idea', publish_date: b.publish_date || null, pos: ideasLib.nextPos(), channel_id: channelsLib.exists(b.channel_id) ? b.channel_id : 'main',
    ...(['motion', 'documentary'].includes(b.film_type) ? { film_type: b.film_type } : {}), ...(require('./motion/script').CATEGORIES.includes(b.motion_category) ? { motion_category: b.motion_category } : {}), ...(['short', 'long'].includes(b.motion_format) ? { motion_format: b.motion_format } : {}) }));
});
r.patch('/api/ideas/:id', async (req, res, { id }) => {
  const b = await jsonBody(req);
  const f = {};
  for (const k of ['title', 'notes', 'status', 'publish_date']) if (k in b) f[k] = b[k];
  if ('film_type' in b) f.film_type = b.film_type === 'motion' ? 'motion' : b.film_type === 'documentary' ? 'documentary' : null; // null: autopilot's setting decides
  if ('channel_id' in b) f.channel_id = channelsLib.exists(b.channel_id) ? b.channel_id : 'main';
  if (require('./motion/script').CATEGORIES.includes(b.motion_category)) f.motion_category = b.motion_category;
  if (['short', 'long'].includes(b.motion_format)) f.motion_format = b.motion_format;
  if (f.status && !['idea', 'research'].includes(f.status) && !(store.getIdea(id) || {}).project_id) f.manual_status = true; // you moved it: auto-tidy leaves it alone
  if (f.status && ['idea', 'research'].includes(f.status)) f.manual_status = false;
  if ('status' in f && ['idea', 'research'].includes(f.status) && !['idea', 'research'].includes((store.getIdea(id) || {}).status || 'idea')) f.pos = ideasLib.nextPos(); // back into the queue: at the end
  json(res, store.updateIdea(id, f));
});
// queue order: the ids of the Queue + Research cards in the new order
r.post('/api/ideas/reorder', async (req, res) => { const b = await jsonBody(req); ideasLib.reorder(Array.isArray(b.ids) ? b.ids : []); json(res, ideasLib.board()); });
r.post('/api/ideas/tidy', (req, res) => json(res, { changes: ideasLib.tidy(true), board: ideasLib.board() }));
r.delete('/api/ideas/:id', (req, res, { id }) => { store.deleteIdea(id); json(res, { ok: true }); });
r.post('/api/ideas/brainstorm', async (req, res) => {
  const b = await jsonBody(req);
  json(res, await brainstorm(b.theme, Math.max(1, Math.min(20, parseInt(b.count || 8, 10)))));
});
async function brainstorm(theme, n = 8) {
  const ch = store.getSetting('channel', {}) || {};
  const existing = store.ideas().map((i) => i.title).slice(0, 60);
  const data = await llm.completeJson(`Suggest ${n} documentary video ideas for a YouTube channel.
Channel: ${ch.name || ''}. Style/audience: ${ch.style || ''}.
Theme or direction from the creator: ${theme || '(open)'}.
Videos are short narrated cinematic documentaries (history, true crime, science, tech) made from public-domain
archive photos, maps and documents - favour stories with rich public-domain imagery on Wikimedia Commons.
Avoid these existing ideas: ${JSON.stringify(existing)}
Return JSON: {"ideas": [{"title": "...", "notes": "hook, angle, why it would perform, key archive visuals"}]}`);
  return (data.ideas || []).slice(0, n).filter((i) => i.title).map((i) => store.addIdea({ title: i.title, notes: i.notes || '', pos: ideasLib.nextPos() }));
}
r.get('/api/calendar', (req, res) => {
  const ideas = store.ideas().filter((i) => i.publish_date).map(({ id, title, status, publish_date, project_id }) => ({ id, title, status, publish_date, project_id }));
  const uploads = store.allMeta().filter((m) => m.publish_at).map((m) => ({ project_id: m.project_id, publish_at: m.publish_at, youtube_id: m.youtube_id,
    upload_status: m.upload_status, title: (store.getProject(m.project_id) || {}).title })).filter((u) => u.title);
  let planned = [];
  try { planned = require('./autopilot').queue(12).rows.filter((x) => x.slot).map((x) => ({ day: x.slot.slice(0, 10), time: x.slot.slice(11), title: x.idea ? x.idea.title : 'Trending topic (chosen that day)', idea_id: x.idea ? x.idea.id : null })); } catch (_) {}
  const finished = store.projects().filter((p) => p.status === 'done' && p.updated).map((p) => ({ project_id: p.id, title: p.title, day: require('./llm').dayKey(new Date(p.updated * 1000)) }));
  json(res, { ideas, uploads, planned, finished });
});

// ---------------------------------------------------------------- telegram
const telegram = require('./telegram');
r.get('/api/telegram', (req, res) => json(res, telegram.publicStatus()));
r.post('/api/telegram/pair-code', (req, res) => { telegram.newPairCode(); json(res, telegram.publicStatus()); });
r.post('/api/telegram/remove', async (req, res) => { telegram.removeUser((await jsonBody(req)).id); json(res, telegram.publicStatus()); });
r.post('/api/telegram/test', async (req, res) => { await telegram.sendTest(); json(res, { ok: true }); });
r.post('/telegram/webhook/:secret', async (req, res, { secret }) => {
  const body = await jsonBody(req);
  const ok = await telegram.handleWebhook(req, secret, body);
  json(res, { ok }, ok ? 200 : 403);
});

// ---------------------------------------------------------------- server
let lastUrl = null;
async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  req.query = Object.fromEntries(u.searchParams);
  const pathname = u.pathname;
  try {
    if (!pathname.startsWith('/api/health') && !pathname.startsWith('/static/')) {
      const url = youtube.publicUrl(req);
      if (url !== lastUrl) { lastUrl = url; if (store.getSetting('public_url') !== url) store.setSetting('public_url', url); }
    }
    if (pathname === '/index.html') return sendFile(req, res, path.join(STATIC, 'index.html'));
    if (pathname === '/' && !loggedIn(req)) return htmlPage(res, legal.home(req.headers.host)); // public home page
    if (pathname.startsWith('/static/')) {
      const f = path.resolve(STATIC, '.' + pathname.slice('/static'.length));
      if (!f.startsWith(STATIC + path.sep)) throw new HttpError(403, 'Forbidden');
      return sendFile(req, res, f, { cache: false });
    }
    const open = ['/api/login', '/api/health', '/api/health/bytes', '/api/tg/login'];
    const isOpen = open.includes(pathname) || pathname.startsWith('/telegram/webhook/');
    if ((pathname.startsWith('/api/') || pathname.startsWith('/oauth/')) && !isOpen && !loggedIn(req)) {
      return json(res, { error: 'Not logged in' }, 401);
    }
    const m = r.match(req.method, pathname);
    if (!m) {
      if (pathname.startsWith('/api/')) return json(res, { error: 'Not found' }, 404);
      return sendFile(req, res, path.join(STATIC, 'index.html'));
    }
    await m.handler(req, res, m.params);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 400;
    if (e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError) console.error(e); // real bugs only
    json(res, { error: e.message || String(e) }, status);
  }
}

function listen(port = config.PORT, host = config.HOST) {
  const server = http.createServer(handle);
  // connect the database first (MongoDB or local files), then start serving
  const ready = store.init().then((st) => {
    console.log(`Database: ${st.backend}${st.db && st.backend === 'mongodb' ? ` (${st.db})` : ''}${st.error ? ` - ${st.error}` : ''}`);
    // agents don't survive a restart; mark them so the UI offers "Resume"
    for (const p of store.projects()) if (p.status === 'running') store.updateProject(p.id, { status: 'stopped' });
    // films marked "done" whose video was never rendered: back to the render stage, so Resume renders them
    for (const p of store.projects()) {
      if (p.status !== 'done' || !p.final_video) continue;
      let ok = false; try { ok = fs.statSync(path.join(agent.projectRoot(p), p.final_video)).size > 1048576; } catch (_) {}
      if (!ok) {
        store.updateProject(p.id, { status: 'stopped', stage: 'review', final_video: null });
        store.addEvent(p.id, 'system', `This film was marked finished, but ${p.final_video} was never rendered. Press Resume to check the pictures and render it.`);
      }
    }
    start();
  });
  const shutdown = () => { store.close().catch(() => {}).finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  server.ready = ready;
  return server;

  function start() {
  server.requestTimeout = 0;
  server.headersTimeout = 120000;
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`\nPort ${port} is already in use - another copy of Documentary Studio (or another program) is running.\nClose that window first, or set a different PORT in .env.`);
    else console.error(`Could not start the web server: ${e.message}`);
    store.close().catch(() => {}).finally(() => process.exit(1));
  });
  server.listen(port, host, () => console.log(`Documentary Studio running on http://localhost:${port}`));
  // background: fonts, Telegram bot
  require('./renderer/fonts').downloadFonts(config.FONTS_DIR, (m) => console.log(m)).catch(() => {});
  telegram.start();
  autopilot.start();
  require('./motion/jobs').start();
  // Keep-alive: shared hosting (cPanel/Passenger) stops apps that get no web requests. While films are being
  // made or uploaded, the app visits itself once a minute so long renders are not cut off.
  setInterval(() => {
    // not all day: only while something is actually being made or uploaded, or an Autopilot film is due soon
    const busy = store.projects().some((p) => agent.isRunning(p.id)) || store.allMeta().some((m) => m.upload_status && !/^(done|error)/.test(m.upload_status)) || autopilot.dueSoon(30) || require('./motion/jobs').busy();
    if (busy) fetch(`${youtube.publicUrl()}/api/health?keepalive=1`, { signal: AbortSignal.timeout(20000) }).catch(() => {});
  }, 60000).unref();
  }
}

module.exports = { handle, listen, brainstorm };
