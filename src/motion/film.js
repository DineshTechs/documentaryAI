'use strict';
// A Motion Graphics film from start to finish, as an app project (kind "motion"):
//   plan    the AI writes the scenes (script.makePlan) → you approve the script
//   voice   the narration voice for every scene, the scene timing, music + effects, subtitles
//   preview a still picture of every scene → you approve the look
//   render  a background job draws the film (motion/jobs), then the film is finished like any other
// Approvals use the same fields and events as documentaries (status "awaiting_approval", pending, "approval" and
// "done" events), so Telegram buttons, Autopilot and the web app work the same way. News films always wait for
// you, also under Autopilot.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../store');

const STAGES = ['plan', 'voice', 'preview', 'render', 'done'];
const RUN = new Map(); // pid → {cancelled}
const F = { plan: 'motion/plan.json', timed: 'motion/timed.json', sound: 'motion/soundtrack.m4a', video: 'out/final.mp4', srt: 'out/final.srt', sheet: 'out/.motion/stills/sheet.jpg' };

const agentMod = () => require('../agent');
const rootOf = (p) => agentMod().projectRoot(p);
const file = (p, k) => path.join(rootOf(p), F[k]);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const writeJson = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1));
  // the plan as readable text too: the SEO and metadata steps read the film's .md files
  if (/plan\.json$/.test(f) && v && Array.isArray(v.scenes)) {
    const srcs = [...new Set(v.scenes.flatMap((s) => (s.sources || []).map((x) => x.url)))];
    fs.writeFileSync(path.join(path.dirname(f), 'script.md'), `# ${v.title || ''}\n\n${v.scenes.map((s, i) => `${i + 1}. ${s.narration}`).join('\n')}\n${srcs.length ? `\n## Sources\n${srcs.map((u) => `- ${u}`).join('\n')}\n` : ''}`);
  }
};
const sig = (v) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);
const voiceSig = (plan) => sig([plan.language, (plan.scenes || []).map((s) => [s.narration, s.voice || ''])]);
const isMotion = (p) => !!p && p.kind === 'motion';
// motion settings (Settings → Motion graphics): default language and theme, and your channel's own colours ("channel" theme)
const settings = () => ({ language: 'Hinglish', theme: '', brand: null, ...(store.getSetting('motion', {}) || {}) });
const brandNow = () => require('../channels').brand() || settings().brand; // the film's channel colours, else Settings → Motion graphics
function themeNames() { const L = require('./layout'); return [...Object.keys(L.THEMES), ...(brandNow() ? ['channel'] : [])]; }
function applyTheme(plan, name) {
  const L = require('./layout');
  if (name === 'channel' && brandNow()) { plan.theme = 'channel'; plan.theme_custom = { ...L.THEMES.classic, ...brandNow(), name: 'Channel' }; }
  else if (L.THEMES[name]) { plan.theme = name; delete plan.theme_custom; }
  return plan;
}
const log = (pid, text, meta) => store.addEvent(pid, 'system', text, meta);
const mstate = (p) => p.motion_state || {};
const setState = (pid, patch) => { const p = store.getProject(pid); return store.updateProject(pid, { motion_state: { ...mstate(p), ...patch } }); };
const stage = (pid, s) => { const p = store.getProject(pid); if (p.stage !== s) { store.updateProject(pid, { stage: s }); store.addEvent(pid, 'stage', s); } };

function isRunning(pid) {
  pid = Number(pid);
  if (RUN.has(pid)) return true;
  try { return require('./jobs').all().some((j) => j.pid === pid && /^(queued|running)$/.test(j.state)); } catch (_) { return false; }
}

// the options a new motion film is made with (project.motion)
function options(p) {
  const m = p.motion || {};
  return { topic: [p.topic || p.title, p.brief].filter(Boolean).join('\n'), category: m.category || 'facts', language: p.language || m.language || 'Hinglish',
    format: m.format || (p.aspect === '16:9' ? 'long' : 'short'), tone: m.tone || '', duration_s: p.duration_s || (m.format === 'long' ? 240 : 40), auto_length: !!m.auto_length };
}
const manualOnly = (p) => (p.motion || {}).category === 'news'; // news: always approved by you

function planSummary(plan) {
  const lines = plan.scenes.map((s, i) => `${i + 1}. **${s.template}**: ${s.narration}`);
  const flags = plan.scenes.flatMap((s, i) => (s.flags || []).map((f) => `scene ${i + 1}: ${f}`));
  const srcs = [...new Set(plan.scenes.flatMap((s) => (s.sources || []).map((x) => x.url)))];
  return [`**${plan.title || ''}**`, `${plan.language} · ${plan.format === 'long' ? 'long video' : 'Short'} · ${plan.category} · theme ${plan.theme} · hook: ${plan.hook_style}`, '', ...lines,
    srcs.length ? `\nSources: ${srcs.join(' · ')}` : '', flags.length ? `\n⚑ ${flags.join('\n⚑ ')}` : ''].filter((x) => x !== '').join('\n');
}

function ask(pid, kind, title, summary, files) {
  const p = store.getProject(pid);
  const pending = { tool_call_id: `motion-${kind}-${Date.now()}`, kind, title, summary, files, manual: manualOnly(p) || undefined };
  store.updateProject(pid, { pending, status: 'awaiting_approval' });
  store.addEvent(pid, 'approval', title, pending);
}

// run from the first unfinished step; returns when it needs you, when the render job is queued, or when stopped
async function run(pid) {
  pid = Number(pid);
  if (RUN.has(pid)) return 'already running';
  const r = { cancelled: false, signal: new AbortController().signal };
  RUN.set(pid, r);
  store.updateProject(pid, { status: 'running' });
  try {
    let p = store.getProject(pid);
    const root = rootOf(p);
    fs.mkdirSync(path.join(root, 'motion'), { recursive: true });
    // 1. plan
    let plan = readJson(file(p, 'plan'));
    if (!plan || mstate(p).replan) {
      stage(pid, 'plan');
      const feedback = mstate(p).replan;
      const o = options(p);
      if (feedback) o.notes = `Changes requested on the previous version:\n${feedback}\n\nPrevious version (keep what was not criticised):\n${JSON.stringify((plan || {}).scenes || []).slice(0, 6000)}`;
      log(pid, feedback ? 'Rewriting the motion script with your changes…' : 'Writing the motion script (scenes, numbers, sources)…');
      plan = await require('./script').makePlan(o, { pid, onLog: (m) => log(pid, `Script: ${m}`, { minor: true }), themeFixed: require('./layout').THEMES[(p.motion || {}).theme] ? p.motion.theme : null });
      if (r.cancelled) return 'stopped';
      if ((p.motion || {}).theme) applyTheme(plan, p.motion.theme);
      writeJson(file(p, 'plan'), plan);
      store.updateProject(pid, { motion_state: { ...mstate(store.getProject(pid)), replan: null, plan_ok: null, preview_ok: null } });
      try { { const y = plan.youtube || {}; require('../youtube').saveMeta(pid, { title: y.title || plan.title, description: y.description || '', tags: y.tags || [], hashtags: y.hashtags || [] }); } } catch (_) { /* metadata is made again before the upload */ }
    }
    p = store.getProject(pid);
    if (mstate(p).plan_ok !== sig(plan.scenes)) {
      ask(pid, 'motion_plan', 'Approve the motion script', planSummary(plan), [F.plan]);
      return 'waiting';
    }
    // 2. voice, timing, soundtrack, subtitles
    let timed = readJson(file(p, 'timed'));
    if (!timed || timed.voice_sig !== voiceSig(plan) || !fs.existsSync(file(p, 'sound'))) {
      stage(pid, 'voice');
      log(pid, 'Recording the narration and timing the scenes…');
      const audio = require('./audio');
      const work = JSON.parse(JSON.stringify(plan));
      await audio.voiceScenes(p, work, r);
      if (r.cancelled) return 'stopped';
      const snd = await audio.soundtrack(root, work, { seed: (p.id * 37) % 1000, outFile: file(p, 'sound') });
      fs.mkdirSync(path.dirname(file(p, 'srt')), { recursive: true });
      fs.writeFileSync(file(p, 'srt'), audio.subtitles(work));
      timed = { ...work, voice_sig: voiceSig(plan), loudness: { lufs: snd.lufs, true_peak: snd.true_peak } };
      writeJson(file(p, 'timed'), timed);
      log(pid, `Voice and soundtrack ready: ${timed.total.toFixed(1)} s, ${snd.lufs} LUFS.`);
      store.updateProject(pid, { duration_s: Math.round(timed.total) }); // the real length (the topic may have chosen it)
    } else if (sig(timed.scenes.map((s) => [s.template, s.data])) !== sig(plan.scenes.map((s) => [s.template, s.data])) || timed.theme !== plan.theme) {
      // pictures edited, words the same: keep the voice, take the new pictures
      timed = { ...timed, theme: plan.theme, theme_custom: plan.theme_custom, scenes: timed.scenes.map((s, i) => ({ ...s, template: plan.scenes[i].template, data: plan.scenes[i].data, calc: plan.scenes[i].calc })) };
      writeJson(file(p, 'timed'), timed);
    }
    // 3. preview stills
    stage(pid, 'preview');
    const R = require('./render');
    const st = await R.stills(root, timed);
    p = store.getProject(pid);
    const look = sig([timed.theme, timed.theme_custom, timed.scenes.map((s) => [s.template, s.data, s.duration])]);
    if (mstate(p).preview_ok === 'render-after-voice') setState(pid, { preview_ok: look }); // you pressed Render
    else if (mstate(p).preview_ok !== look) {
      ask(pid, 'motion_preview', 'Check the scene previews', `${timed.scenes.length} scenes, ${timed.total.toFixed(1)} s. Each picture is the end of its scene. Open the film's **Scenes** tab to edit a scene, change its template or the theme.`, [path.relative(root, st.sheet)]);
      return 'waiting';
    }
    // 4. render (background job, one at a time)
    stage(pid, 'render');
    const jobs = require('./jobs');
    const job = jobs.add({ root, plan_file: file(p, 'timed'), soundtrack: file(p, 'sound'), out: F.video, pid, label: p.title });
    setState(pid, { job: job.id });
    log(pid, `Rendering the film in the background (${timed.scenes.length} scenes).`);
    return 'rendering';
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 800);
    store.updateProject(pid, { status: 'error' });
    store.addEvent(pid, 'error', e && e.stop ? `⛔ Stopped at the voice stage: ${msg}` : `Motion film failed: ${msg}`, { fatal: true });
    return 'error';
  } finally {
    RUN.delete(pid);
    const p = store.getProject(pid);
    if (p && p.status === 'running' && !isRunning(pid)) store.updateProject(pid, { status: r.cancelled ? 'stopped' : 'idle' });
  }
}

function start(pid) {
  const p = store.getProject(pid);
  if (!isMotion(p)) throw new Error('Not a motion film');
  if (isRunning(pid)) return 'already running';
  require('../channels').run(p.channel_id, () => run(pid)).catch(() => {});
  return 'started';
}

function stop(pid) {
  const r = RUN.get(Number(pid));
  if (r) r.cancelled = true;
  const j = mstate(store.getProject(pid) || {}).job;
  if (j) require('./jobs').stop(j);
  const p = store.getProject(pid);
  if (p && p.status === 'running') store.updateProject(pid, { status: 'stopped' });
}

// approve / request changes (web app, Telegram, Autopilot)
function respond(pid, approved, feedback = '', alreadyLogged = false) {
  pid = Number(pid);
  const p = store.getProject(pid);
  const pend = p && p.pending;
  if (!pend) return 'no pending approval';
  if (!alreadyLogged) store.addEvent(pid, 'user', (approved ? 'Approved' : 'Changes requested') + (feedback ? `: ${feedback}` : ''));
  store.updateProject(pid, { pending: null, status: 'idle' });
  if (approved) {
    if (pend.kind === 'motion_plan') { const plan = readJson(file(p, 'plan')); setState(pid, { plan_ok: sig(plan.scenes) }); }
    if (pend.kind === 'motion_preview') { const t = readJson(file(p, 'timed')); setState(pid, { preview_ok: sig([t.theme, t.theme_custom, t.scenes.map((s) => [s.template, s.data, s.duration])]) }); }
    store.updateProject(pid, { approved: [...(p.approved || []), { title: pend.title, at: new Date().toISOString() }].slice(-30) });
  } else {
    setState(pid, { replan: feedback || 'Make it better: clearer hook, simpler words, more visual scenes.' });
  }
  start(pid);
  return 'resumed';
}

// the render job finished (called by motion/jobs)
function onJobDone(job) {
  const p = job.pid && store.getProject(job.pid);
  if (!isMotion(p) || mstate(p).job !== job.id) return;
  if (job.state === 'done') {
    store.updateProject(p.id, { final_video: F.video, final_srt: F.srt, stage: 'done', status: 'done' });
    const r = job.result || {};
    store.addEvent(p.id, 'done', `Motion film finished: ${(r.seconds || 0).toFixed(1)} s, drawn in ${r.render_s} s${r.scenes_reused ? ` (${r.scenes_reused} unchanged scenes reused)` : ''}.`, { video: F.video, srt: F.srt });
    if (p.idea_id) { const idea = store.getIdea(p.idea_id); if (idea && ['idea', 'research', 'production'].includes(idea.status)) store.updateIdea(idea.id, { status: 'scheduled' }); }
  } else if (job.state === 'error') {
    store.updateProject(p.id, { status: 'error' });
    store.addEvent(p.id, 'error', `Render failed: ${job.error || 'unknown error'}`, { fatal: true });
  } else store.updateProject(p.id, { status: 'stopped' });
}

// ---------------------------------------------------------------- the scene editor
function editorState(p) {
  const root = rootOf(p);
  const plan = readJson(file(p, 'plan')), timed = readJson(file(p, 'timed'));
  const voiced = !!(plan && timed && timed.voice_sig === voiceSig(plan));
  const stills = (plan ? plan.scenes : []).map((_, i) => `out/.motion/stills/s${i + 1}.jpg`).map((rel) => (fs.existsSync(path.join(root, rel)) ? rel : null));
  const jobId = mstate(p).job;
  const job = jobId ? require('./jobs').get(jobId) : null;
  const S = require('./schema'), L = require('./layout');
  return {
    plan, voiced, durations: voiced ? timed.scenes.map((s) => s.duration) : null, total: voiced ? timed.total : null,
    stills, stills_at: fs.existsSync(path.join(root, F.sheet)) ? fs.statSync(path.join(root, F.sheet)).mtimeMs : 0,
    job: job && { state: job.state, progress: job.progress, step: job.step, error: job.error },
    schema: Object.fromEntries(Object.entries(S.TEMPLATES).map(([k, defs]) => [k, Object.fromEntries(Object.entries(defs).map(([f, d]) => [f, { type: d.type, opt: !!d.opt, max: d.max, values: d.values }]))])),
    icons: S.ICON_NAMES, themes: themeNames(), theme_colors: { ...L.THEMES, ...(brandNow() ? { channel: { ...L.THEMES.classic, ...brandNow(), name: 'Channel colours' } } : {}) }, stage: p.stage, status: p.status, running: isRunning(p.id),
  };
}

// save edited scenes (template, data, narration, voice, order) and/or the theme; each scene is checked against its template
function saveScenes(pid, { scenes, theme } = {}) {
  const p = store.getProject(pid);
  if (!isMotion(p)) throw new Error('Not a motion film');
  if (isRunning(pid)) throw new Error('The film is being worked on right now; stop it or wait, then edit.');
  const plan = readJson(file(p, 'plan'));
  if (!plan) throw new Error('No script yet.');
  const S = require('./schema');
  if (Array.isArray(scenes)) {
    if (scenes.length < 2 || scenes.length > 20) throw new Error('A film needs 2 to 20 scenes.');
    const errs = [];
    const clean = scenes.map((s, i) => {
      const sc = { template: String(s.template), data: s.data && typeof s.data === 'object' ? s.data : {}, narration: String(s.narration || '').trim(), voice: s.voice != null ? String(s.voice).trim() : undefined, calc: s.calc, sources: Array.isArray(s.sources) ? s.sources : [], flags: [] };
      errs.push(...S.validateScene(sc, i));
      if (!sc.narration) errs.push(`scene ${i + 1}: narration is empty`);
      if (plan.language === 'Hinglish' && sc.voice === '') delete sc.voice;
      return sc;
    });
    if (errs.length) throw Object.assign(new Error(`Not saved:\n- ${errs.slice(0, 12).join('\n- ')}`), { status: 400 });
    plan.scenes = clean;
  }
  if (theme && themeNames().includes(theme)) { applyTheme(plan, theme); store.updateProject(pid, { motion: { ...(p.motion || {}), theme } }); }
  writeJson(file(p, 'plan'), plan);
  // edits by you count as approved: the script step is not asked again; the look is checked again only if nothing
  // else is pending (press Render to skip it)
  setState(pid, { plan_ok: sig(plan.scenes) });
  const patch = {};
  if (p.status === 'done' || p.stage === 'done') { patch.status = 'idle'; patch.stage = 'preview'; }
  if (p.status === 'awaiting_approval' && p.pending && p.pending.kind === 'motion_plan') { patch.pending = null; patch.status = 'idle'; }
  if (Object.keys(patch).length) store.updateProject(pid, patch);
  store.addEvent(pid, 'user', `Scenes edited${theme ? ` (theme ${theme})` : ''}`);
  return editorState(store.getProject(pid));
}

// preview pictures now (from the timed plan if the voice is up to date, else with estimated lengths)
async function previewStills(pid) {
  const p = store.getProject(pid);
  const plan = readJson(file(p, 'plan'));
  if (!plan) throw new Error('No script yet.');
  const timed = readJson(file(p, 'timed'));
  const use = timed && timed.voice_sig === voiceSig(plan) ? { ...timed, theme: plan.theme, theme_custom: plan.theme_custom, scenes: timed.scenes.map((s, i) => ({ ...s, template: plan.scenes[i].template, data: plan.scenes[i].data })) }
    : { ...plan, scenes: plan.scenes.map((s) => ({ ...s, duration: s.duration || Math.max(3, String(s.narration || '').split(/\s+/).length / 2.6 + 0.6) })) };
  await require('./render').stills(rootOf(p), use);
  return editorState(store.getProject(pid));
}

// one scene drawn as its own clip, to watch it before the whole film
async function renderOneScene(pid, i) {
  const p = store.getProject(pid);
  const plan = readJson(file(p, 'plan')), timed = readJson(file(p, 'timed'));
  if (!plan || !plan.scenes[i]) throw new Error('No such scene.');
  const base = timed && timed.voice_sig === voiceSig(plan) ? timed : { ...plan, scenes: plan.scenes.map((s) => ({ ...s, duration: Math.max(3, String(s.narration || '').split(/\s+/).length / 2.6 + 0.6) })) };
  const use = { ...base, theme: plan.theme, theme_custom: plan.theme_custom, scenes: base.scenes.map((s, k) => ({ ...s, template: plan.scenes[k].template, data: plan.scenes[k].data })) };
  const r = await require('../agent').withRenderSlot(() => require('./render').renderScene(rootOf(p), use, i));
  return { clip: path.relative(rootOf(p), r.file), reused: r.cached };
}

// "Render": voice again if the words changed, skip the preview question (you asked for the film), draw it
function renderNow(pid) {
  const p = store.getProject(pid);
  if (isRunning(pid)) return 'already running';
  const timed = readJson(file(p, 'timed')), plan = readJson(file(p, 'plan'));
  if (!plan) return start(pid);
  setState(pid, { plan_ok: sig(plan.scenes), preview_ok: timed && timed.voice_sig === voiceSig(plan) ? sig([plan.theme, plan.theme_custom, timed.scenes.map((s, i) => [plan.scenes[i].template, plan.scenes[i].data, s.duration])]) : 'render-after-voice' });
  if (p.status === 'awaiting_approval') store.updateProject(pid, { pending: null, status: 'idle' });
  if (p.status === 'done') store.updateProject(pid, { status: 'idle' });
  store.addEvent(pid, 'user', 'Render the film');
  return start(pid);
}

module.exports = { settings, themeNames, applyTheme, STAGES, F, isMotion, isRunning, start, stop, respond, run, onJobDone, editorState, saveScenes, previewStills, renderOneScene, renderNow, planSummary, options, manualOnly, voiceSig };
