'use strict';
// Autopilot: makes films on a schedule with no one watching.
//   1. at the times you set (your time zone), it picks a topic: your saved ideas first, then today's trends
//   2. creates the film and starts the agent
//   3. approves the agent's questions itself (or, if you choose, waits for you to approve the story on Telegram,
//      and approves it after a few hours if you don't answer)
//   4. resumes a film that stopped on an error (a few times), and
//   5. uploads the finished film to YouTube with the privacy you chose.
// Everything it does is written to the film's log, so Telegram tells you about it.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./store');

const DEFAULTS = {
  enabled: false, days: [1, 2, 3, 4, 5, 6, 0], times: ['10:00'], tz: '', per_day: 1,
  source: 'both', theme: '', geo: 'IN', duration_s: 480, aspect: '16:9',
  approve: 'auto', story_wait_h: 3, upload: 'private', publish_time: '18:30', shorts: 1, resumes: 3,
  film_type: 'documentary', motion_category: 'facts', motion_format: 'short', // film_type: documentary | motion | alternate
};
const settings = () => ({ ...DEFAULTS, ...(store.getSetting('autopilot', {}) || {}) });
const state = () => store.getSetting('autopilot_state', {}) || {};
const setState = (fn) => { const s = state(); fn(s); store.setSetting('autopilot_state', s); return s; };
const tzOf = (s) => s.tz || (store.getSetting('telegram', {}) || {}).timezone || 'Asia/Kolkata';
const log = (pid, text, meta) => store.addEvent(pid, 'system', `🤖 Autopilot: ${text}`, meta);

// ---------------------------------------------------------------- time
function zoned(date, tz) { // {y,m,d,hh,mm,dow,ymd} of a moment in a time zone
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const o = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: `${o.year}-${o.month}-${o.day}`, hh: +o.hour, mm: +o.minute, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday) };
}
const cleanTimes = (s) => [...new Set((s.times || []).map((t) => String(t).trim()).filter((t) => /^\d{1,2}:\d{2}$/.test(t)).map((t) => t.padStart(5, '0')))].sort();
// the slot due now ("2026-12-23 10:00"), if any: today is a chosen day and a chosen time has passed (within 6 hours)
function dueSlot(s, now = new Date()) {
  const z = zoned(now, tzOf(s));
  if (!(s.days || []).includes(z.dow)) return null;
  const mins = z.hh * 60 + z.mm;
  const past = cleanTimes(s).filter((t) => { const [h, m] = t.split(':').map(Number); const at = h * 60 + m; return mins >= at && mins - at < 360; });
  return past.length ? `${z.ymd} ${past[past.length - 1]}` : null;
}
// the next scheduled run, for display
function nextRun(s, now = new Date()) {
  const tz = tzOf(s), times = cleanTimes(s), done = state().slots || [];
  if (!s.enabled || !times.length || !(s.days || []).length) return null;
  for (let add = 0; add < 8 * 24 * 60; add += 15) {
    const d = new Date(now.getTime() + add * 60000), z = zoned(d, tz);
    if (!(s.days || []).includes(z.dow)) continue;
    const t = times.find((x) => { const [h, m] = x.split(':').map(Number); return z.hh * 60 + z.mm <= h * 60 + m && h * 60 + m - (z.hh * 60 + z.mm) < 15; });
    if (t && !done.includes(`${z.ymd} ${t}`)) return { slot: `${z.ymd} ${t}`, tz };
  }
  return null;
}

// ---------------------------------------------------------------- topics
const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
function alreadyMade(title) {
  const n = norm(title);
  return store.projects().some((p) => { const m = norm(p.title); return m === n || (n.length > 12 && (m.includes(n) || n.includes(m))); });
}
// the topic queue: unused ideas in the Idea / Research columns, oldest first (the order autopilot takes them)
const queuedIdeas = () => { const I = require('./ideas'); I.ensurePos(); return store.ideas().filter((i) => !i.project_id && I.QUEUED.includes(i.status || '') && !alreadyMade(i.title)).sort(I.byPos); };
// the next n run times
function upcomingSlots(s, n = 6) {
  const out = [];
  let from = new Date();
  const { zonedToUtc } = require('./telegram');
  for (let k = 0; k < n; k++) {
    const r = nextRun(s, from);
    if (!r) break;
    if (!out.includes(r.slot)) out.push(r.slot);
    const [day, t] = r.slot.split(' ');
    from = new Date(zonedToUtc(day, t, r.tz).getTime() + 15 * 60000);
  }
  return out;
}
// what each coming run will make: the next ideas in order, then (when they run out) a trending topic, or nothing
function queue(n = 6) {
  const s = settings();
  const ideas = s.source === 'trends' ? [] : queuedIdeas();
  const slots = upcomingSlots(s, Math.max(n, ideas.length ? Math.min(ideas.length, 12) : n));
  const rows = (slots.length ? slots : ideas.map(() => null)).map((slot, i) => (ideas[i] ? { slot, idea: { id: ideas[i].id, title: ideas[i].title } } : { slot, trend: s.source !== 'ideas', empty: s.source === 'ideas' }));
  const ideasLeft = ideas.length;
  const note = s.source === 'trends' ? 'Topics come only from today\'s trends (Settings → Autopilot → Topics from).'
    : !ideasLeft ? (s.source === 'ideas' ? 'The queue is empty and autopilot uses only your ideas: the next run will NOT make a film until you add ideas.' : 'The queue is empty: each run finds a trending topic for your channel at that moment, the best one not made before.')
    : `${ideasLeft} idea${ideasLeft > 1 ? 's' : ''} in the queue.${s.source === 'both' ? ' After they run out, autopilot uses trending topics.' : ' After they run out, autopilot stops making films until you add more.'}`;
  return { rows, ideas_left: ideasLeft, source: s.source, note, enabled: !!s.enabled };
}
async function pickTopic(s) {
  if (s.source !== 'trends') {
    const idea = queuedIdeas()[0];
    if (idea) return { title: idea.title, topic: idea.notes || idea.title, idea_id: idea.id, from: 'your saved ideas', film_type: idea.film_type || null, motion_category: idea.motion_category, motion_format: idea.motion_format };
    if (s.source === 'ideas') throw new Error('No unused ideas left in Ideas & calendar. Add some, or let autopilot use trending topics.');
  }
  const trends = require('./trends');
  const res = await trends.find({ geo: s.geo || 'IN', lang: /hindi/i.test((store.getSetting('channel', {}) || {}).language || '') ? 'hi' : 'en', theme: s.theme || '', refresh: true });
  const pick = (res.ideas || []).filter((i) => !alreadyMade(i.title)).sort((a, b) => (b.score || 0) - (a.score || 0))[0];
  if (!pick) throw new Error('Trends gave no new documentary topic this time.');
  const notes = [pick.topic, pick.why_now && `Why now: ${pick.why_now}`, pick.hook && `Hook idea (write it in the film's language): ${pick.hook}`, pick.visuals && `Visuals: ${pick.visuals}`].filter(Boolean).join('\n');
  return { title: pick.title, topic: notes, from: `today's trends (${pick.source || 'trend'}, score ${pick.score}/10)` };
}

// ---------------------------------------------------------------- run
const active = () => store.projects().filter((p) => p.autopilot && !['done'].includes(p.status) && p.stage !== 'done' && !p.autopilot_gave_up);
let busy = false;
async function runNow(why = 'manual') {
  if (busy) throw new Error('Autopilot is already starting a film.');
  busy = true;
  try {
    const s = settings();
    const t = await pickTopic(s);
    const services = require('./services');
    // documentary or Motion Graphics: the idea's own type, else the setting ("alternate" takes turns)
    const lastKind = ((state().runs || [])[0] || {}).kind || 'documentary';
    const motion = t.film_type ? t.film_type === 'motion' : s.film_type === 'motion' || (s.film_type === 'alternate' && lastKind !== 'motion');
    const p = motion
      ? services.createProject({ kind: 'motion', title: t.title, topic: t.topic, idea_id: t.idea_id, category: t.motion_category || s.motion_category, format: t.motion_format || s.motion_format }, false)
      : services.createProject({ title: t.title, topic: t.topic, idea_id: t.idea_id, duration_s: s.duration_s, aspect: s.aspect }, false);
    store.updateProject(p.id, { autopilot: { at: Date.now(), why, from: t.from, resumes: 0 } });
    log(p.id, `started this ${motion ? 'Motion Graphics film' : 'film'} (${why === 'manual' ? 'Run now' : `scheduled ${why}`}). Topic from ${t.from}.`);
    require('./agent').kickoff(p.id).catch((e) => store.addEvent(p.id, 'error', `Could not start: ${e.message}`, { fatal: true }));
    setState((st) => { st.runs = [{ pid: p.id, title: p.title, at: Date.now(), why, kind: motion ? 'motion' : 'documentary' }, ...(st.runs || [])].slice(0, 30); st.last_error = null; });
    return store.getProject(p.id);
  } catch (e) {
    setState((st) => { st.last_error = { at: Date.now(), message: e.message }; });
    throw e;
  } finally { busy = false; }
}

// ---------------------------------------------------------------- watching the films it made
const timers = new Map();
function onEvent(ev) {
  const p = store.getProject(ev.project_id);
  if (!p || !p.autopilot) return;
  const s = settings();
  if (ev.kind === 'approval') {
    const meta = ev.meta || {};
    if (meta.manual) { log(p.id, 'news film: waiting for YOU to approve it (news is never approved automatically).', { notify: true }); return; }
    const story = (p.stage || 'story') === 'story' && meta.kind !== 'pictures';
    if (s.approve === 'story' && story) {
      log(p.id, `waiting for you to approve the story (Telegram or the app). It approves it by itself after ${s.story_wait_h} h if you don't answer.`, { minor: true });
      return;
    }
    clearTimeout(timers.get(p.id));
    timers.set(p.id, setTimeout(() => approveNow(p.id, meta.title).catch(() => {}), 4000));
  } else if (ev.kind === 'done') {
    if (!s.upload || s.upload === 'off') return;
    setTimeout(() => uploadNow(p.id).catch((e) => log(p.id, `could not upload to YouTube: ${e.message}`, { fatal: true })), 5000);
  }
}
// Before approving, an AI quality check reads what is being approved (script, beats, pictures check …). If it finds a
// real problem it sends the agent the changes to make, like you would; after 2 rounds on the same step it approves.
const reviewing = new Set();
const MAX_ROUNDS = 2;
function readForReview(p, files) {
  const agent = require('./agent');
  const root = agent.projectRoot(p);
  const pick = [...new Set([...(files || []), 'script.md', 'beats.md'])].filter((f) => /\.(md|txt|json|srt)$/i.test(f));
  if ((p.pending || {}).kind === 'pictures') pick.push('visuals_review.json', 'shots.md');
  let left = 14000;
  const out = [];
  for (const rel of [...new Set(pick)]) {
    if (left <= 500) break;
    try {
      const f = agent.safePath(p, rel);
      if (!fs.existsSync(f) || !fs.statSync(f).isFile()) continue;
      const t = fs.readFileSync(f, 'utf8').slice(0, Math.min(left, 6000));
      out.push(`--- ${rel} ---\n${t}`); left -= t.length;
    } catch (_) { /* skip */ }
  }
  return out.join('\n\n') || '(no files)';
}
async function aiCheck(p) {
  const llm = require('./llm');
  const pend = p.pending;
  const lang = p.language || ((store.getSetting('channel', {}) || {}).language) || 'English';
  const prompt = `You check, for an AUTOMATIC documentary pipeline, whether this step can be approved without a human.
Film: "${p.title}" · topic: ${String(p.topic || '').slice(0, 600)} · language of the narration: ${lang} · length: ${p.duration_s || 480} s.
Step to approve: ${pend.title}${p.kind === 'motion' ? '\nThis is a short Motion Graphics explainer: motion/plan.json holds the scenes (template + on-screen data + narration). Hinglish narration is written in Roman letters, and each scene\'s "voice" field is the same words in Devanagari for the voice; both are correct. Numbers come from the app\'s calculator. Judge the facts, the clarity and the language only; the length is already checked.' : ''}
What the agent says:
${String(pend.summary || '').slice(0, 3000)}

Files:
${readForReview(p, pend.files)}

Approve when it is good enough for YouTube. Ask for changes ONLY for real problems:
- narration not in ${lang} (or ${lang} words written in another alphabet), English notes left in the script
- off-topic, a different film than the title/topic, made-up or clearly wrong facts, dates or names
- far too short for ${Math.round((p.duration_s || 480) / 60)} minutes, missing parts, placeholders like TODO / [insert], repeated paragraphs
- hateful, defamatory or one-sided political content; graphic or unsafe content
- for a pictures check: many lines without a fitting picture, or the same picture over and over
Do not ask for changes of taste or style.
Reply as JSON: {"approve": true|false, "problems": ["short problem", …], "changes": "clear instructions for the agent (empty when approving)"}`;
  const j = await llm.completeJson(prompt, 'You are a strict but practical documentary editor. Reply with JSON only.', null, null, p.id);
  return { approve: j && j.approve !== false, problems: (j && Array.isArray(j.problems) ? j.problems : []).map(String).slice(0, 6), changes: String((j && j.changes) || '').slice(0, 1500) };
}
async function approveNow(pid, title) {
  const p = store.getProject(pid);
  if (!p || p.status !== 'awaiting_approval' || !p.pending || reviewing.has(pid)) return;
  reviewing.add(pid);
  try {
    const step = p.pending.title || title || 'step';
    const rounds = ((p.autopilot || {}).ai_rounds || {})[step] || 0;
    let verdict = null;
    if (rounds < MAX_ROUNDS && p.pending.kind !== 'motion_preview') { // preview pictures: nothing for a text check to read
      try { verdict = await aiCheck(p); } catch (e) { log(pid, `the AI check could not run (${String(e.message).slice(0, 160)}): approving "${step}" so the film keeps going.`, { minor: true }); }
    }
    const now = store.getProject(pid);
    if (!now || now.status !== 'awaiting_approval' || !now.pending || now.pending.title !== p.pending.title) return; // answered meanwhile
    const agent = require('./agent');
    if (verdict && !verdict.approve && (verdict.changes || verdict.problems.length)) {
      const ap = { ...(now.autopilot || {}) }; ap.ai_rounds = { ...(ap.ai_rounds || {}), [step]: rounds + 1 }; store.updateProject(pid, { autopilot: ap });
      log(pid, `AI check of "${step}" (round ${rounds + 1}/${MAX_ROUNDS}): changes needed: ${verdict.problems.join('; ') || verdict.changes.slice(0, 200)}`, { minor: true });
      agent.respondApproval(pid, false, `Automatic quality check found problems: ${verdict.problems.join('; ')}. ${verdict.changes}`.trim(), true);
      return;
    }
    const why = verdict ? `AI check passed${verdict.problems.length ? ` (minor: ${verdict.problems.join('; ')})` : ''}` : rounds >= MAX_ROUNDS ? `approved after ${MAX_ROUNDS} rounds of changes` : 'approved without the AI check';
    log(pid, `approved "${step}": ${why}.`, { minor: true });
    agent.respondApproval(pid, true, `Approved by autopilot (${why}). Keep going on your own; do not ask for approvals you can decide yourself.`, true);
  } finally { reviewing.delete(pid); }
}
// "schedule": the next free evening at publish_time (today if there are 2+ hours left, else tomorrow), one film a day:
// a day that already has a scheduled autopilot film is skipped
function nextPublishSlot(s, pid, now = new Date()) {
  const tz = tzOf(s);
  const { zonedToUtc } = require('./telegram');
  const taken = new Set(store.allMeta().filter((m) => m.publish_at && m.project_id !== pid && Date.parse(m.publish_at) > now.getTime())
    .map((m) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(m.publish_at))));
  for (let i = 0; i < 60; i++) {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(now.getTime() + i * 86400e3));
    const at = zonedToUtc(day, s.publish_time || '18:30', tz);
    if (at.getTime() - now.getTime() < 2 * 3600e3 || taken.has(day)) continue;
    return { at, day };
  }
  return null;
}
async function uploadNow(pid) {
  const youtube = require('./youtube'), agent = require('./agent');
  const p = store.getProject(pid);
  const m = store.getMeta(pid) || {};
  if (m.youtube_id) return;
  await youtube.accessToken(); // throws when YouTube isn't connected
  const s = settings();
  if (['private', 'unlisted', 'public'].includes(s.upload)) youtube.saveMeta(pid, { privacy: s.upload, publish_at: null });
  let when = null;
  if (s.upload === 'schedule') {
    when = nextPublishSlot(s, pid);
    if (when) youtube.saveMeta(pid, { privacy: 'private', publish_at: when.at.toISOString().replace(/\.\d{3}Z$/, 'Z') });
    else youtube.saveMeta(pid, { privacy: 'private' });
  }
  const root = agent.projectRoot(p);
  // SEO before publishing: title, description, tags, chapters, hashtags, second-language title (the upload repeats this
  // check), and a custom thumbnail, which you would otherwise pick by hand
  try {
    const before = await youtube.seoReport(p, root).catch(() => ({ score: 0 }));
    await youtube.fixSeo(p, root);
    const t = (store.getMeta(pid) || {}).thumbnail_path;
    if (p.aspect !== '9:16' && (!t || !fs.existsSync(path.join(root, t)))) {
      log(pid, 'designing a thumbnail before the upload.', { minor: true });
      await youtube.designThumbnails(p, root).catch((e) => log(pid, `could not design a thumbnail (${String(e.message).slice(0, 140)}); YouTube will pick a frame.`, { minor: true }));
    }
    const after = await youtube.seoReport(p, root);
    const todo = after.checks.filter((c) => !c.ok).map((c) => c.msg).slice(0, 4);
    log(pid, `SEO checked before publishing: score ${after.score}/100 (was ${before.score} before the fixes)${todo.length ? `; still open: ${todo.join('; ')}` : ''}.`, { notify: true });
  } catch (e) { log(pid, `SEO check failed (${String(e.message).slice(0, 160)}); the upload fixes what it can.`, { minor: true }); }
  const how = s.upload === 'schedule' ? (when ? `scheduled: it goes public on ${when.at.toLocaleString('en-IN', { timeZone: tzOf(s), dateStyle: 'medium', timeStyle: 'short' })}` : 'private (no free evening found to schedule it)') : `as ${s.upload}`;
  if (youtube.startUpload(p, root)) log(pid, `uploading to YouTube ${how}.`, s.upload === 'schedule' ? { notify: true } : undefined);
}

// every minute: start a scheduled film, approve stories nobody answered, resume films that stopped
const lockFile = () => path.join(config.DATA_DIR, 'autopilot.lock');
function haveLock() { // one process only (cPanel can run several)
  try { const cur = JSON.parse(fs.readFileSync(lockFile(), 'utf8')); if (cur.pid !== process.pid && Date.now() - cur.t < 150000) return false; } catch (_) { /* free */ }
  try { fs.writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, t: Date.now() })); } catch (_) { /* */ }
  return true;
}
// Shorts from each finished autopilot film, once its own upload has a YouTube id (so the Short links to it); if the
// upload is off or failed, after 6 hours without the link. One film at a time. Each Short gets the next free evening.
let shortsBusy = false;
async function shortsTick(s) {
  if (shortsBusy || !(s.shorts > 0)) return;
  const youtube = require('./youtube');
  const now = Date.now();
  const p = store.projects().find((x) => x.autopilot && x.kind !== 'motion' && x.aspect !== '9:16' && x.status === 'done' && x.final_video && !x.shorts_made && !x.short_of
    && (s.upload === 'off' || (store.getMeta(x.id) || {}).youtube_id || now / 1000 - (x.updated || 0) > 6 * 3600));
  if (!p) return;
  shortsBusy = true;
  store.updateProject(p.id, { shorts_made: now }); // tried once, even if it fails
  try {
    log(p.id, `making ${s.shorts} Short${s.shorts > 1 ? 's' : ''} from this film.`);
    const made = await require('./shorts').makeShorts(p.id, s.shorts, (m) => log(p.id, m, { minor: true }));
    for (const sp of made) {
      if (s.upload === 'off') { log(sp.id, 'Short ready (upload is off in Settings → Autopilot).', { notify: true }); continue; }
      let how = `as ${s.upload}`;
      if (s.upload === 'schedule') {
        const when = nextPublishSlot(s, sp.id);
        youtube.saveMeta(sp.id, { privacy: 'private', publish_at: when ? when.at.toISOString().replace(/\.\d{3}Z$/, 'Z') : null });
        how = when ? `scheduled for ${when.at.toLocaleString('en-IN', { timeZone: tzOf(s), dateStyle: 'medium', timeStyle: 'short' })}` : 'private (no free evening found)';
      } else youtube.saveMeta(sp.id, { privacy: s.upload });
      const sp2 = store.getProject(sp.id);
      if (youtube.startUpload(sp2, require('./agent').projectRoot(sp2))) log(sp.id, `Short from film #${p.id} uploading to YouTube ${how}.`, { notify: true });
      // one upload at a time is gentler on the hosting
      for (let k = 0; k < 360 && /^(starting|uploading|processing)/.test((store.getMeta(sp.id) || {}).upload_status || ''); k++) await new Promise((r) => setTimeout(r, 5000));
    }
    if (!made.length) log(p.id, 'no Short could be made from this film (see its log).', { notify: true });
  } catch (e) {
    log(p.id, `Shorts failed: ${String(e.message).slice(0, 200)}`, { notify: true });
  } finally { shortsBusy = false; }
}

async function tick(now = new Date()) {
  if (!haveLock()) return;
  const s = settings();
  const agent = require('./agent');
  for (const p of active()) {
    const ap = p.autopilot || {};
    if (p.status === 'awaiting_approval' && p.pending) {
      if (p.pending.manual) continue; // news: only you approve
      const since = (store.getEvents(p.id).filter((e) => e.kind === 'approval').pop() || {}).created || 0;
      const story = (p.stage || 'story') === 'story' && p.pending.kind !== 'pictures';
      const waitS = s.approve === 'story' && story ? s.story_wait_h * 3600 : 60;
      if (since && now / 1000 - since > waitS) approveNow(p.id, p.pending.title).catch(() => {});
    } else if (p.status !== 'running' && !agent.isRunning(p.id)) {
      // stopped (error, step limit, server restart): resume after 10 minutes, a few times
      const last = (store.getEvents(p.id).slice(-1)[0] || {}).created || 0;
      if (now / 1000 - last < 600) continue;
      if ((ap.resumes || 0) >= s.resumes) {
        store.updateProject(p.id, { autopilot_gave_up: true });
        log(p.id, `stopped trying after ${s.resumes} automatic resumes. Look at the log, then press Resume.`, { fatal: true });
        continue;
      }
      store.updateProject(p.id, { autopilot: { ...ap, resumes: (ap.resumes || 0) + 1 } });
      log(p.id, `resuming the film by itself (${(ap.resumes || 0) + 1}/${s.resumes}).`);
      try { require('./services').startOrResume(p.id); } catch (e) { log(p.id, `could not resume: ${e.message}`, { minor: true }); }
    }
  }
  shortsTick(s).catch(() => {});
  if (!s.enabled) return;
  const slot = dueSlot(s, now);
  if (!slot || (state().slots || []).includes(slot)) return;
  setState((st) => { st.slots = [slot, ...(st.slots || [])].slice(0, 60); });
  const today = slot.slice(0, 10);
  const madeToday = (state().runs || []).filter((r) => r.why !== 'manual' && String(r.why).startsWith(today)).length;
  if (madeToday >= Math.max(1, s.per_day)) return;
  if (active().some((p) => p.status === 'running' || agent.isRunning(p.id) || p.status === 'awaiting_approval')) {
    setState((st) => { st.last_error = { at: Date.now(), message: `Skipped ${slot}: the previous autopilot film is still being made.` }; });
    return;
  }
  try { await runNow(slot); } catch (_) { /* recorded in state */ }
}

function status() {
  const s = settings(), st = state();
  return { settings: s, tz: tzOf(s), next: nextRun(s), runs: (st.runs || []).slice(0, 10).map((r) => ({ ...r, status: (store.getProject(r.pid) || {}).status || 'deleted', stage: (store.getProject(r.pid) || {}).stage })),
    last_error: st.last_error || null, queue: queue(), active: active().map((p) => ({ id: p.id, title: p.title, status: p.status, stage: p.stage })) };
}
function save(b) {
  const s = settings();
  const n = { ...s };
  if ('enabled' in b) n.enabled = !!b.enabled;
  if (Array.isArray(b.days)) n.days = b.days.map(Number).filter((d) => d >= 0 && d <= 6);
  if (b.times != null) n.times = (Array.isArray(b.times) ? b.times : String(b.times).split(/[ ,]+/)).map((t) => String(t).trim()).filter((t) => /^\d{1,2}:\d{2}$/.test(t)).map((t) => t.padStart(5, '0')).slice(0, 6);
  if (b.tz != null) n.tz = String(b.tz).trim().slice(0, 60);
  for (const k of ['per_day', 'duration_s', 'story_wait_h', 'resumes']) if (b[k] != null && !Number.isNaN(+b[k])) n[k] = Math.max(k === 'resumes' ? 0 : 1, +b[k]);
  if (b.shorts != null && !Number.isNaN(+b.shorts)) n.shorts = Math.max(0, Math.min(3, Math.round(+b.shorts)));
  for (const [k, ok] of [['film_type', ['documentary', 'motion', 'alternate']], ['motion_format', ['short', 'long']], ['motion_category', require('./motion/script').CATEGORIES], ['source', ['both', 'ideas', 'trends']], ['approve', ['auto', 'story']], ['upload', ['off', 'private', 'unlisted', 'public', 'schedule']], ['aspect', ['16:9', '9:16']]]) if (ok.includes(b[k])) n[k] = b[k];
  if (b.publish_time != null && /^\d{1,2}:\d{2}$/.test(String(b.publish_time).trim())) n.publish_time = String(b.publish_time).trim().padStart(5, '0');
  for (const k of ['theme', 'geo']) if (b[k] != null) n[k] = String(b[k]).slice(0, k === 'geo' ? 2 : 120);
  if (n.tz) { try { new Intl.DateTimeFormat('en', { timeZone: n.tz }); } catch (_) { throw new Error(`Unknown time zone "${n.tz}" (e.g. Asia/Kolkata)`); } }
  store.setSetting('autopilot', n);
  return status();
}

let started = false;
function start() {
  if (started) return;
  started = true;
  store.onEvent((ev) => { try { onEvent(ev); } catch (_) { /* never break the event flow */ } });
  setInterval(() => tick().catch(() => {}), 60000).unref();
}

// is an autopilot film due within `minutes` (or still being made, or are Shorts waiting)? For the keep-awake visits
function dueSoon(minutes = 30) {
  const s = settings();
  if (!s.enabled) return false;
  try {
    const n = nextRun(s);
    if (n && n.slot) { const [d, t] = n.slot.split(' '); const at = require('./telegram').zonedToUtc(d, t, n.tz).getTime(); if (at - Date.now() < minutes * 60000) return true; }
  } catch (_) { /* no schedule */ }
  if (dueSlot(s)) return true;
  return store.projects().some((p) => p.autopilot && ((p.status !== 'done' && p.status !== 'error' && !(p.autopilot || {}).gave_up) || (p.status === 'done' && s.shorts > 0 && !p.shorts_made && !p.short_of)));
}
module.exports = { queue, dueSoon, nextPublishSlot, start, tick, runNow, status, save, settings, dueSlot, nextRun, onEvent, _uploadNow: uploadNow };
