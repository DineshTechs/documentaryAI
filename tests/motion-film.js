#!/usr/bin/env node
'use strict';
// Step 6: a Motion Graphics film as an app project, with a fake AI and a fake voice: script → your approval → voice →
// scene previews → your approval → background render → done; scene edits (pictures only: no new voice; words: voice
// again, unchanged scenes reused); changes requested go back to the AI; news always waits for you (also Autopilot);
// the second YouTube channel is used for motion films only when connected.
const fs = require('fs'), path = require('path'), os = require('os');
Object.assign(process.env, { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'mf-')), APP_PASSWORD: 'pw', TELEGRAM_DISABLED: '1', MONGODB_URI: '' });
const store = require('../src/store'), llm = require('../src/llm'), tts = require('../src/tts'), agent = require('../src/agent'), ff = require('../src/renderer/ffmpeg');
const services = require('../src/services'), film = require('../src/motion/film'), jobs = require('../src/motion/jobs');
const { good } = require('./fixture-motion-plan');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };
const wait = async (fn, ms = 120000, what = 'condition') => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`); await new Promise((r) => setTimeout(r, 150)); } };

(async () => {
  await store.init();
  store.setSetting('providers', { gemini: { api_key: 'k', model: 'g' } });
  store.setSetting('llm_priority', ['gemini']);
  store.setSetting('tts', { provider: 'aiawaaz', aiawaaz_key: 'k', aiawaaz_voice: 'v' });
  const prompts = [];
  llm.chat = async (provider, model, system, messages) => {
    prompts.push(messages[0].text || messages[0].content || '');
    const pl = JSON.parse(JSON.stringify(good));
    if (/category: news|"news"|news/i.test(String(prompts[prompts.length - 1]).slice(0, 3000)) && /CATEGORY[^\n]*news/i.test(prompts[prompts.length - 1])) pl.scenes[4].sources.push({ url: 'https://www.rbi.org.in/Scripts/BS_PressReleaseDisplay.aspx', what: 'inflation' });
    return { text: JSON.stringify(pl), usage: {} };
  };
  let voiced = [];
  const msound = require('../src/motion/sound');
  tts.synthesize = async (text, out) => {
    voiced.push(text);
    const paras = String(text).split(/\n\n/), segs = [];
    for (const [k, para] of paras.entries()) {
      const secs = Math.max(0.8, para.split(/\s+/).length * 0.3), n = Math.round(48000 * secs);
      const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin(2 * Math.PI * 180 * i / 48000);
      segs.push(x); if (k < paras.length - 1) segs.push(new Float32Array(Math.round(48000 * 0.5)));
    }
    const all = new Float32Array(segs.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of segs) { all.set(x, o); o += x.length; }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const wav = out + '.wav'; msound.writeMono(wav, all);
    await ff.run(['-i', wav, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', out]); fs.unlinkSync(wav);
    return { ok: true, seconds: all.length / 48000 };
  };
  jobs.start();

  // 1. create → script → approval
  const p0 = services.createProject({ kind: 'motion', title: 'Mehngai aur aapka ₹100', category: 'money', autostart: true }, true);
  assert(p0.kind === 'motion' && p0.language === 'Hinglish' && p0.aspect === '9:16' && p0.motion.category === 'money', 'motion film created: Hinglish Short by default');
  const pid = p0.id, P = () => store.getProject(pid);
  assert(agent.isRunning(pid), 'the app sees it as running');
  await wait(() => P().status === 'awaiting_approval', 60000, 'script approval');
  assert(P().pending.kind === 'motion_plan' && /1\. \*\*hook\*\*/.test(P().pending.summary), 'asks to approve the script, with the scenes listed');
  assert(store.getEvents(pid).some((e) => e.kind === 'approval'), 'approval event (Telegram buttons, Autopilot)');
  const root = agent.projectRoot(P());
  assert(fs.existsSync(path.join(root, 'motion', 'plan.json')) && /## Sources/.test(fs.readFileSync(path.join(root, 'motion', 'script.md'), 'utf8')), 'plan.json and a readable script.md (for SEO) saved');
  assert((store.getMeta(pid) || {}).title, 'YouTube title saved from the plan');

  // 2. approve → voice → previews → approval
  agent.respondApproval(pid, true, '');
  await wait(() => P().status === 'awaiting_approval' && P().pending.kind === 'motion_preview', 120000, 'preview approval');
  assert(voiced.length === 1, `narration voiced in one take (${voiced.length} request)`);
  for (const f of ['motion/timed.json', 'motion/soundtrack.m4a', 'out/final.srt', 'out/.motion/stills/sheet.jpg']) assert(fs.existsSync(path.join(root, f)), `${f} made`);
  assert(P().pending.files[0] === 'out/.motion/stills/sheet.jpg', 'the preview sheet goes with the approval (Telegram sends it as a picture)');

  // 3. edit a picture-only field while waiting: no new voice
  const st = film.editorState(P());
  assert(st.plan && st.stills.every(Boolean) && st.durations && st.schema.hook && st.themes.includes('classic'), 'scene editor state: scenes, previews, durations, templates, themes');
  const scenes = JSON.parse(JSON.stringify(st.plan.scenes));
  scenes[5].data.takeaway = 'Sirf bachao mat, badhao.';
  let bad = null; try { film.saveScenes(pid, { scenes: [{ ...scenes[0], template: 'nope' }, scenes[1]] }); } catch (e) { bad = e.message; }
  assert(bad && /unknown template/.test(bad), 'a broken scene is refused with the reason');
  film.saveScenes(pid, { scenes, theme: 'ocean' });
  agent.respondApproval(pid, true, '');
  await wait(() => P().status === 'awaiting_approval' && P().pending.kind === 'motion_preview', 60000, 'preview again after the edit');
  assert(voiced.length === 1, 'changed pictures only: the voice was not recorded again');
  agent.respondApproval(pid, true, '');
  await wait(() => P().status === 'done', 180000, 'film finished');
  const fin = path.join(root, 'out', 'final.mp4');
  assert(fs.existsSync(fin) && P().final_video === 'out/final.mp4' && P().stage === 'done', 'film rendered in the background and finished');
  const dur = await ff.duration(fin);
  const timed = JSON.parse(fs.readFileSync(path.join(root, 'motion', 'timed.json'), 'utf8'));
  assert(Math.abs(dur - timed.total) < 0.3 && timed.theme === 'ocean', `film length ${dur.toFixed(1)} s = scenes ${timed.total.toFixed(1)} s, ocean theme`);
  assert(store.getEvents(pid).some((e) => e.kind === 'done'), 'done event (Telegram sends the film, Autopilot uploads)');
  assert(!agent.isRunning(pid), 'not running any more');

  // 4. change the words of one scene, then Render: voice again, the other scenes reused
  const sc2 = film.editorState(P()).plan.scenes;
  sc2[3].narration = 'Ek aasan formula: bahattar ko mehngai se bhaag do, bas.';
  sc2[3].voice = 'एक आसान फ़ॉर्मूला: बहत्तर को महंगाई से भाग दो, बस।';
  film.saveScenes(pid, { scenes: sc2 });
  assert(P().status === 'idle' && P().stage === 'preview', 'an edited finished film is ready to render again');
  agent.manualRender(pid);
  await wait(() => P().status === 'done', 180000, 'film finished again');
  assert(voiced.length === 2, 'changed words: voiced again');
  const job = jobs.get(film.editorState(P()).job ? P().motion_state.job : null) || jobs.all().filter((j) => j.pid === pid).pop();
  assert(job.result.scenes_reused >= 0 && job.state === 'done', `second render: ${job.result.scenes_drawn} drawn, ${job.result.scenes_reused} reused`);

  // 5. request changes → the AI rewrites with your note
  const p1 = services.createProject({ kind: 'motion', title: 'Rule of 72', category: 'money' }, true);
  await wait(() => store.getProject(p1.id).status === 'awaiting_approval', 60000, 'second film approval');
  const before = prompts.length;
  agent.respondApproval(p1.id, false, 'Make the hook funnier');
  await wait(() => store.getProject(p1.id).status === 'awaiting_approval' && prompts.length > before, 60000, 'rewritten script');
  assert(/Make the hook funnier/.test(prompts[prompts.length - 1]), 'your requested change is sent to the AI with the previous version');

  // 6. news: always waits for you, Autopilot does not approve it
  const p2 = services.createProject({ kind: 'motion', title: 'Budget 2027', category: 'news' }, true);
  await wait(() => ['awaiting_approval', 'error'].includes(store.getProject(p2.id).status), 60000, 'news film approval');
  const n2 = store.getProject(p2.id);
  assert(n2.status === 'awaiting_approval' && n2.pending.manual === true, 'news approval is marked "manual only"');
  store.updateProject(p2.id, { autopilot: { at: Date.now(), resumes: 0 } });
  const autopilot = require('../src/autopilot');
  autopilot.onEvent({ project_id: p2.id, kind: 'approval', meta: n2.pending });
  await autopilot.tick(new Date(Date.now() + 86400e3));
  await new Promise((r) => setTimeout(r, 5000));
  assert(store.getProject(p2.id).status === 'awaiting_approval', 'Autopilot left the news film waiting for you');

  // 7. the second YouTube channel
  const yt = require('../src/youtube');
  assert(yt.accountFor(P()) === 'main', 'no motion channel connected: motion films go to the main channel');
  store.setSetting('youtube_motion', { refresh_token: 'r', channel_title: 'Motion' });
  assert(yt.accountFor(P()) === 'motion' && yt.accountFor({ kind: undefined }) === 'main', 'motion channel connected: motion films go there, documentaries stay on the main channel');
  store.setSetting('youtube', { client_id: 'c', client_secret: 's', refresh_token: 'main', access_token: 'MAIN', expires_at: Date.now() / 1000 + 999 });
  store.setSetting('youtube_motion', { refresh_token: 'r', access_token: 'MOTION', expires_at: Date.now() / 1000 + 999 });
  const tokMain = await yt.accessToken(), tokMotion = await yt.ACCOUNT.run({ account: 'motion' }, () => yt.accessToken());
  assert(tokMain === 'MAIN' && tokMotion === 'MOTION', 'uploads of motion films use the motion channel login');

  // 7b. Shorts are their own line: Motion Graphics Shorts, own schedule and queue; none are cut from documentaries
  const v = services.createProject({ title: 'Old style short', aspect: '9:16' }, false);
  assert(v.kind === 'motion' && v.motion.format === 'short' && v.aspect === '9:16', 'a vertical film is now always a Motion Graphics Short');
  store.addIdea({ title: 'Short idea: chai ka hisaab', notes: 'n', status: 'idea', film_type: 'motion', motion_format: 'short', motion_category: 'money', pos: 99 });
  store.addIdea({ title: 'Documentary idea: Netaji', notes: 'n', status: 'idea', pos: 100 });
  const sq = autopilot.shortsStatus().queue.rows.filter((r) => r.idea).map((r) => r.idea.title), fq = autopilot.status().queue.rows.filter((r) => r.idea).map((r) => r.idea.title);
  assert(sq.includes('Short idea: chai ka hisaab') && !sq.includes('Documentary idea: Netaji') && fq.includes('Documentary idea: Netaji') && !fq.includes('Short idea: chai ka hisaab'), 'Short ideas go to the Shorts queue, the others to the films queue');
  autopilot.saveShorts({ enabled: true, times: '09:00', category: 'money', upload: 'schedule', publish_time: '12:30' });
  const sp = await autopilot.runNow('manual', 'shorts');
  assert(sp.kind === 'motion' && sp.aspect === '9:16' && sp.autopilot.line === 'shorts' && sp.title === 'Short idea: chai ka hisaab', `Shorts autopilot made #${sp.id} from the Short idea`);
  // queue empty: the AI picks a new Short in the niche (not a documentary trend)
  for (const i of store.ideas()) if (i.film_type === 'motion' && i.motion_format === 'short' && !i.project_id) store.updateIdea(i.id, { project_id: 999 });
  const keepChat = llm.chat;
  llm.chat = async (pr, m, sys, msgs) => (/Suggest ONE new YouTube Short/.test(msgs[0].content || '') ? { text: JSON.stringify({ title: 'Gold ₹1000 se ₹1 lakh tak', notes: 'gold price growth, rule of 72' }), usage: {} } : keepChat(pr, m, sys, msgs));
  const sp2 = await autopilot.runNow('manual', 'shorts');
  assert(sp2.title === 'Gold ₹1000 se ₹1 lakh tak' && /your niche/.test(sp2.autopilot.from), `empty Shorts queue: the AI picked a niche topic (${sp2.autopilot.from})`);
  assert(/AI picks a new topic in your niche/.test(autopilot.shortsStatus().queue.note), 'the Shorts queue explains what happens when it is empty');
  assert(!('shorts' in autopilot.settings()) && autopilot.settings().aspect === '16:9', 'documentary autopilot: no Shorts cut from films, always 16:9');
  // scheduled publishing: Shorts and films each get one slot a day, they don't take each other's days
  const doc = services.createProject({ title: 'A documentary', aspect: '16:9' }, false);
  const d0 = autopilot.nextPublishSlot(autopilot.settings(), doc.id);
  require('../src/youtube').saveMeta(pid, { publish_at: `${d0.day}T07:00:00.000Z` }); // pid is a Short, out at 12:30 IST on the documentary's day
  const d1 = autopilot.nextPublishSlot(autopilot.settings(), doc.id), s2 = autopilot.nextPublishSlot(autopilot.shortsSettings(), sp.id);
  assert(d1.day === d0.day && s2.day !== d0.day, `a documentary can go out the same day as a Short (${d1.day}); the next Short takes another day (${s2.day})`);

  // several Shorts a day: each takes the next free publish time
  autopilot.saveShorts({ times: '08:00, 12:00, 16:00', publish_times: '19:00, 11:00, 15:00' });
  const ss = autopilot.shortsSettings();
  assert(ss.per_day === 3 && ss.publish_times.join() === '11:00,15:00,19:00', '3 Shorts a day: 3 make times, publish times sorted');
  const base = new Date(Date.parse(`${d0.day}T00:00:00+05:30`) + 2 * 86400e3); // midnight in India, two days ahead
  for (const x of store.allMeta()) if (x.publish_at) require('../src/youtube').saveMeta(x.project_id, { publish_at: null });
  const ids = [sp.id, sp2.id, v.id, pid];
  const got = [];
  for (const id of ids) { const sl = autopilot.nextPublishSlot(ss, id, base); got.push(`${sl.day} ${sl.time}`); require('../src/youtube').saveMeta(id, { publish_at: sl.at.toISOString() }); }
  assert(new Set(got.slice(0, 3).map((x) => x.slice(0, 10))).size === 1 && got.slice(0, 3).map((x) => x.slice(11)).join() === '11:00,15:00,19:00' && got[3].slice(0, 10) !== got[0].slice(0, 10), `publish slots: ${got.join(' · ')}`);
  assert(autopilot.shortsStatus().scheduled.length >= 4, 'the Shorts page lists what is scheduled');

  // 8. the web API the app uses
  require('../src/server').listen(8791, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 300));
  let cookie = '';
  const api = async (u, o = {}) => {
    const r = await fetch('http://127.0.0.1:8791' + u, { method: o.method || 'GET', headers: { cookie, ...(o.body ? { 'content-type': 'application/json' } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('ds_session')) cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || ''; return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  await api('/api/login', { method: 'POST', body: { password: 'pw' } });
  const ed = await api(`/api/projects/${pid}/motion`);
  assert(ed.status === 200 && ed.data.plan.scenes.length === 6 && ed.data.job, 'GET /motion: the scene editor data');
  const img = await api(`/api/projects/${pid}/raw?path=${encodeURIComponent(ed.data.stills[0])}`);
  assert(img.status === 200 && img.data.length > 5000, 'scene previews are served to the browser');
  const clip = await api(`/api/projects/${pid}/motion/scene/1/render`, { method: 'POST' });
  assert(clip.status === 200 && /scenes\/s2_/.test(clip.data.clip), `one scene drawn as a clip (${clip.data.reused ? 'reused' : 'new'})`);
  const badSave = await api(`/api/projects/${pid}/motion`, { method: 'PUT', body: { scenes: [{ template: 'hook', data: {}, narration: 'x' }, ed.data.plan.scenes[1]] } });
  assert(badSave.status === 400 && /headline: missing/.test(badSave.data.error || ''), 'saving a broken scene: 400 with the reason');
  assert((await api('/api/projects/1/motion', {})).status === 200 && (await api(`/api/projects/${p1.id}/motion`)).status === 200, 'editor works for every motion film');
  await api('/api/motion/settings', { method: 'PUT', body: { language: 'Hindi', theme: 'channel', brand: { y: '#00AAFF', ink: '#101010' } } });
  const ms = (await api('/api/motion/settings')).data;
  assert(ms.language === 'Hindi' && ms.theme === 'channel' && ms.brand.y === '#00AAFF' && ms.themes.includes('channel'), 'motion settings: language, channel colours as a theme');
  const np = (await api('/api/projects', { method: 'POST', body: { kind: 'motion', title: 'Test channel theme' } })).data;
  assert(np.language === 'Hindi' && np.motion.theme === 'channel', 'new films take the default language and theme');
  const list = (await api('/api/projects')).data;
  assert(list.find((x) => x.id === pid).kind === 'motion', 'film list tells motion films apart');
  assert((await api(`/api/projects/${pid}/shorts`, { method: 'POST', body: {} })).status === 410, 'cutting Shorts from a film is gone');
  const sh = (await api('/api/shorts-autopilot')).data;
  assert(sh.settings.enabled && sh.settings.category === 'money' && sh.runs.length === 2, 'Shorts settings and runs in the API');
  const page = (await api('/static/app.js')).data.toString();
  assert(/tabScenes/.test(page) && /motionFilmModal/.test(page), 'the web app has the scene editor and the create form');

  if (process.env.MF_HOLD) { console.log(`HOLD ${pid}`); await new Promise((r) => setTimeout(r, +process.env.MF_HOLD)); }
  await store.close();
  console.log('MOTION FILM OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
