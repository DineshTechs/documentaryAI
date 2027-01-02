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
  approve: 'auto', story_wait_h: 3, upload: 'private', publish_time: '18:30', resumes: 3,
  film_type: 'documentary', motion_category: 'facts', // film_type: documentary | motion (long Motion Graphics) | alternate
};
// documentaries are always long 16:9 films; Shorts are their own line (below)
const settingsMain = () => ({ ...DEFAULTS, ...(store.getSetting('autopilot', {}) || {}), aspect: '16:9', _line: 'films', _ch: 'main' });
// Shorts autopilot: 9:16 Motion Graphics Shorts on their own schedule, topics and publish time
const SHORTS_DEFAULTS = {
  enabled: false, days: [0, 1, 2, 3, 4, 5, 6], times: ['09:00'], publish_times: ['12:30'], tz: '', per_day: 1, source: 'both', theme: '', geo: 'IN',
  category: 'facts', language: '', look: '',
  duration_s: 0, // 0: each Short as long as its topic needs
  approve: 'auto', wait_h: 3, upload: 'schedule', publish_time: '12:30', resumes: 3,
};
// Every channel (Settings → Channels) has its own two lines: films (documentaries / long Motion Graphics) and Shorts.
// The main channel keeps its settings where they always were ("autopilot", "shorts_autopilot"); other channels keep
// theirs inside the channel ("autopilot", "shorts" parts).
const channels = () => require('./channels');
const MAINCH = 'main';
const settings = (ch = MAINCH) => (ch === MAINCH ? settingsMain() : { ...DEFAULTS, ...(channels().part(ch, 'autopilot') || {}), aspect: '16:9', _line: 'films', _ch: ch });
const shortsSettings = (ch = MAINCH) => ({ ...SHORTS_DEFAULTS, ...((ch === MAINCH ? store.getSetting('shorts_autopilot', {}) : channels().part(ch, 'shorts')) || {}), _line: 'shorts', _ch: ch });
const sfx = (s) => (!s._ch || s._ch === MAINCH ? '' : `:${s._ch}`);
const slotsKey = (s) => (s._line === 'shorts' ? 'sslots' : 'slots') + sfx(s);
const runsKey = (s) => (s._line === 'shorts' ? 'sruns' : 'runs') + sfx(s);
const errKey = (s) => (s._line === 'shorts' ? 's_last_error' : 'last_error') + sfx(s);
const lineOf = (p) => (p && (p.autopilot || {}).line === 'shorts' ? 'shorts' : 'films');
const chOf = (p) => channels().idOf(p);
const settingsFor = (p) => (lineOf(p) === 'shorts' ? shortsSettings(chOf(p)) : settings(chOf(p)));
// every schedule: for each channel its films line (if it makes documentaries or long Motion Graphics) and Shorts line
function allLines() {
  const out = [];
  for (const c of channels().list()) {
    if (c.main || c.makes.documentary || c.makes.motion) out.push(settings(c.id));
    if (c.main || c.makes.shorts) out.push(shortsSettings(c.id));
  }
  return out;
}
const chName = (s) => { const c = channels().get(s._ch || MAINCH); return c && !c.main ? `[${c.name}] ` : ''; };
const isShortFilm = (p) => !!p && p.aspect === '9:16';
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
  // the earliest time today that has not run yet (a slot that had to wait is not lost when the next one comes)
  const done = state()[slotsKey(s)] || [];
  return past.map((t) => `${z.ymd} ${t}`).find((x) => !done.includes(x)) || null;
}
// the next scheduled run, for display
function nextRun(s, now = new Date()) {
  const tz = tzOf(s), times = cleanTimes(s), done = state()[slotsKey(s)] || [];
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
// an idea marked as a Motion Graphics Short goes to the Shorts queue; every other idea to the films queue
const isShortIdea = (i) => i.film_type === 'motion' && i.motion_format === 'short';
const queuedIdeas = (line = 'films', ch = MAINCH) => { const I = require('./ideas'); I.ensurePos(); return store.ideas().filter((i) => !i.project_id && I.QUEUED.includes(i.status || '') && !alreadyMade(i.title) && channels().idOf(i) === ch && (line === 'shorts' ? isShortIdea(i) : !isShortIdea(i))).sort(I.byPos); };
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
function queue(n = 6, s = settings()) {
  const ideas = s.source === 'trends' ? [] : queuedIdeas(s._line, s._ch);
  const slots = upcomingSlots(s, Math.max(n, ideas.length ? Math.min(ideas.length, 12) : n));
  const rows = (slots.length ? slots : ideas.map(() => null)).map((slot, i) => (ideas[i] ? { slot, idea: { id: ideas[i].id, title: ideas[i].title } } : { slot, trend: s.source !== 'ideas', empty: s.source === 'ideas' }));
  const ideasLeft = ideas.length, sh = s._line === 'shorts';
  if (sh && s.source === 'both') {
    const note = !ideasLeft ? 'The Short ideas queue is empty: for each Short the AI picks a new topic in your niche (category and theme below), never one already made.'
      : `${ideasLeft} Short idea${ideasLeft > 1 ? 's' : ''} in the queue. After they run out, the AI picks new topics in your niche by itself (Telegram tells you when 3 are left).`;
    return { rows, ideas_left: ideasLeft, source: s.source, note, enabled: !!s.enabled };
  }
  const note = s.source === 'trends' ? 'Topics come only from today\'s trends (Settings → Autopilot → Topics from).'
    : !ideasLeft ? (s.source === 'ideas' ? 'The queue is empty and autopilot uses only your ideas: the next run will NOT make a film until you add ideas.' : 'The queue is empty: each run finds a trending topic for your channel at that moment, the best one not made before.')
    : `${ideasLeft} ${s._line === 'shorts' ? 'Short ' : ''}idea${ideasLeft > 1 ? 's' : ''} in the queue.${s.source === 'both' ? ' After they run out, autopilot uses trending topics.' : ' After they run out, autopilot stops making films until you add more.'}`;
  return { rows, ideas_left: ideasLeft, source: s.source, note, enabled: !!s.enabled };
}
// Shorts with no Short ideas left: the AI writes a fresh evergreen Short in your niche (category + theme), never one
// already made; today's trends (documentary-minded) are only the fallback
const NICHE = {
  money: 'everyday money and the Indian economy explained with real calculations (inflation, prices, EMIs, interest, GST, taxes, the Budget, saving over time); concepts only, never advice on what to buy',
  history: 'Indian and world history in numbers (costs, distances, populations, dates) with sources',
  science: 'science explained with numbers and simple comparisons', facts: 'how everyday things work, explained with numbers', tech: 'technology explained simply with numbers',
  health: 'general health facts with official sources (no medical advice)', general: 'general knowledge explained with numbers',
};
async function aiShortIdea(s) {
  const llm = require('./llm');
  const chan = channels().get(s._ch || MAINCH);
  const made = store.projects().filter((p) => p.aspect === '9:16' && chOf(p) === chan.id).map((p) => p.title).slice(-60);
  const asked = store.ideas().filter((i) => isShortIdea(i) && channels().idOf(i) === chan.id).map((i) => i.title).slice(-60);
  const prompt = `Suggest ONE new YouTube Short (25-55 seconds, animated Motion Graphics explainer with big numbers, charts and a formula) for an Indian ${chan.language || 'Hinglish'} channel${chan.main ? '' : ` called "${chan.name}"`}.
Niche: ${chan.niche && !chan.main ? chan.niche : NICHE[s.category] || NICHE.facts}.${s.theme ? `\nTheme the owner wants: ${s.theme}.` : ''}
It must be evergreen, answerable with a calculation or an official figure, and have a surprising number in the first 2 seconds.
Already made or planned (do NOT repeat these or near-copies):\n${[...made, ...asked].map((t) => `- ${t}`).join('\n') || '- (none)'}
Answer only JSON: {"title":"short Hinglish title in Roman letters","notes":"what to explain, the calculation or official source to use, and the hook"}`;
  const r = await llm.chatChain(llm.chain(), 'You plan short explainer videos. Answer only with JSON.', [{ role: 'user', content: prompt }], null, 600);
  const j = llm.parseJson(r.text) || {};
  if (!j.title || alreadyMade(j.title)) throw new Error('The AI gave no new Short idea');
  return { title: String(j.title).slice(0, 120), topic: String(j.notes || j.title).slice(0, 1500), from: `a new idea in your niche (${r.provider})`, motion_category: s.category, motion_format: 'short' };
}
async function pickTopic(s) {
  if (s.source !== 'trends') {
    const idea = queuedIdeas(s._line, s._ch)[0];
    if (idea) return { title: idea.title, topic: idea.notes || idea.title, idea_id: idea.id, from: 'your saved ideas', film_type: idea.film_type || null, motion_category: idea.motion_category, motion_format: idea.motion_format };
    if (s.source === 'ideas') throw new Error(`No unused ${s._line === 'shorts' ? 'Short ' : ''}ideas left in Ideas & calendar. Add some, or let autopilot find topics by itself.`);
  }
  if (s._line === 'shorts') {
    try { return await aiShortIdea(s); } catch (_) { /* fall back to today's trends */ }
  }
  const trends = require('./trends');
  const res = await trends.find({ geo: s.geo || 'IN', lang: /hindi|hinglish/i.test(require('./channels').profile().language || '') ? 'hi' : 'en', theme: s.theme || (channels().get(s._ch || MAINCH).main ? '' : String(channels().get(s._ch).niche || '').slice(0, 120)), refresh: true });
  const pick = (res.ideas || []).filter((i) => !alreadyMade(i.title)).sort((a, b) => (b.score || 0) - (a.score || 0))[0];
  if (!pick) throw new Error('Trends gave no new documentary topic this time.');
  const notes = [pick.topic, pick.why_now && `Why now: ${pick.why_now}`, pick.hook && `Hook idea (write it in the film's language): ${pick.hook}`, pick.visuals && `Visuals: ${pick.visuals}`].filter(Boolean).join('\n');
  return { title: pick.title, topic: notes, from: `today's trends (${pick.source || 'trend'}, score ${pick.score}/10)` };
}

// ---------------------------------------------------------------- run
const active = () => store.projects().filter((p) => p.autopilot && !['done'].includes(p.status) && p.stage !== 'done' && !p.autopilot_gave_up);
let busy = false;
async function runNow(why = 'manual', line = 'films', ch = MAINCH) {
  if (!channels().exists(ch)) throw new Error('No such channel');
  return channels().run(ch, () => runLine(why, line, ch));
}
async function runLine(why, line, ch) {
  if (busy) throw new Error('Autopilot is already starting a film.');
  busy = true;
  const s = line === 'shorts' ? shortsSettings(ch) : settings(ch);
  try {
    if (line === 'shorts') return await runShort(s, why);
    const t = await pickTopic(s);
    const services = require('./services');
    // documentary or Motion Graphics: the idea's own type, else the setting ("alternate" takes turns)
    const lastKind = ((state()[runsKey(s)] || [])[0] || {}).kind || 'documentary';
    const mk = channels().get(ch).makes;
    let motion = t.film_type ? t.film_type === 'motion' : s.film_type === 'motion' || (s.film_type === 'alternate' && lastKind !== 'motion');
    if (!mk.documentary) motion = true; // the channel makes only one of the two
    if (!mk.motion) motion = false;
    const p = motion
      ? services.createProject({ kind: 'motion', channel_id: ch, title: t.title, topic: t.topic, idea_id: t.idea_id, category: t.motion_category || s.motion_category, format: 'long', duration_s: 'auto' }, false)
      : services.createProject({ channel_id: ch, title: t.title, topic: t.topic, idea_id: t.idea_id, duration_s: Math.max(120, s.duration_s), aspect: '16:9' }, false);
    store.updateProject(p.id, { autopilot: { at: Date.now(), why, from: t.from, resumes: 0 } });
    log(p.id, `started this ${motion ? 'Motion Graphics film' : 'film'} (${why === 'manual' ? 'Run now' : `scheduled ${why}`}). Topic from ${t.from}.`);
    require('./agent').kickoff(p.id).catch((e) => store.addEvent(p.id, 'error', `Could not start: ${e.message}`, { fatal: true }));
    setState((st) => { st[runsKey(s)] = [{ pid: p.id, title: p.title, at: Date.now(), why, kind: motion ? 'motion' : 'documentary' }, ...(st[runsKey(s)] || [])].slice(0, 30); st[errKey(s)] = null; });
    return store.getProject(p.id);
  } catch (e) {
    setState((st) => { st[errKey(s)] = { at: Date.now(), message: e.message }; });
    throw e;
  } finally { busy = false; }
}
async function runShort(s, why) {
  const t = await pickTopic(s);
  const p = require('./services').createProject({ kind: 'motion', format: 'short', channel_id: s._ch || MAINCH, title: t.title, topic: t.topic, idea_id: t.idea_id, category: t.motion_category || s.category,
    duration_s: s.duration_s || 'auto', language: s.language || undefined, theme: s.look || undefined }, false);
  store.updateProject(p.id, { autopilot: { at: Date.now(), why, from: t.from, resumes: 0, line: 'shorts' } });
  log(p.id, `started this Short (${why === 'manual' ? 'Make one now' : `scheduled ${why}`}). Topic from ${t.from}.`);
  require('./agent').kickoff(p.id).catch((e) => store.addEvent(p.id, 'error', `Could not start: ${e.message}`, { fatal: true }));
  setState((st) => { st[runsKey(s)] = [{ pid: p.id, title: p.title, at: Date.now(), why, kind: 'short' }, ...(st[runsKey(s)] || [])].slice(0, 30); st[errKey(s)] = null; });
  const left = s.source === 'trends' ? null : queuedIdeas('shorts', s._ch).length;
  if (left != null && left <= 3 && t.idea_id && channels().get(s._ch).alerts !== 'off') {
    require('./telegram').broadcast(chName(s) + (left ? `📱 Only ${left} Short idea${left > 1 ? 's' : ''} left in the queue. Add more in Ideas (type 📱 Short)${s.source === 'both' ? ', or the AI will pick new ones in your niche when they run out' : ''}.` : `📱 That was the last Short idea in the queue. ${s.source === 'both' ? 'From now on the AI picks a new topic in your niche for each Short, until you add more ideas.' : 'Shorts stop until you add ideas (type 📱 Short), because Topics is set to "Only my Short ideas".'}`)).catch(() => {});
  }
  return store.getProject(p.id);
}

// ---------------------------------------------------------------- watching the films it made
const timers = new Map();
function onEvent(ev) {
  const p = store.getProject(ev.project_id);
  if (!p || !p.autopilot) return;
  const s = settingsFor(p);
  if (ev.kind === 'approval') {
    const meta = ev.meta || {};
    if (meta.manual) { log(p.id, 'news film: waiting for YOU to approve it (news is never approved automatically).', { notify: true }); return; }
    if (lineOf(p) === 'shorts' && s.approve === 'script' && meta.kind === 'motion_plan') {
      log(p.id, `waiting for you to approve the Short's script (Telegram or the app). It approves it by itself after ${s.wait_h} h if you don't answer.`, { minor: true });
      return;
    }
    const story = lineOf(p) === 'films' && (p.stage || 'story') === 'story' && meta.kind !== 'pictures';
    if (s.approve === 'story' && story) {
      log(p.id, `waiting for you to approve the story (Telegram or the app). It approves it by itself after ${s.story_wait_h} h if you don't answer.`, { minor: true });
      return;
    }
    clearTimeout(timers.get(p.id));
    timers.set(p.id, setTimeout(() => channels().run(p.channel_id, () => approveNow(p.id, meta.title)).catch(() => {}), 4000));
  } else if (ev.kind === 'done') {
    if (!s.upload || s.upload === 'off') return;
    setTimeout(() => channels().run(p.channel_id, () => uploadNow(p.id)).catch((e) => log(p.id, `could not upload to YouTube: ${e.message}`, { fatal: true })), 5000);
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
  const lang = p.language || require('./channels').profile().language || 'English';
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
const publishTimes = (s) => [...new Set((Array.isArray(s.publish_times) && s.publish_times.length ? s.publish_times : [s.publish_time || '18:30']).filter((t) => /^\d{2}:\d{2}$/.test(t)))].sort();
function nextPublishSlot(s, pid, now = new Date()) {
  const tz = tzOf(s);
  const { zonedToUtc } = require('./telegram');
  const short = isShortFilm(store.getProject(pid)), ch = chOf(store.getProject(pid));
  // a slot is a day + one of the publish times; each slot holds one video (Shorts and films have separate slots)
  const dayOf = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
  const hmOf = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  const taken = new Set(store.allMeta().filter((m) => m.publish_at && m.project_id !== pid && Date.parse(m.publish_at) > now.getTime() && isShortFilm(store.getProject(m.project_id)) === short && chOf(store.getProject(m.project_id)) === ch)
    .map((m) => `${dayOf(new Date(m.publish_at))} ${hmOf(new Date(m.publish_at))}`));
  const times = publishTimes(s);
  for (let i = 0; i < 60; i++) {
    const day = dayOf(new Date(now.getTime() + i * 86400e3));
    for (const t of times) {
      const at = zonedToUtc(day, t, tz);
      if (at.getTime() - now.getTime() < 2 * 3600e3 || taken.has(`${day} ${t}`)) continue;
      return { at, day, time: t };
    }
  }
  return null;
}
async function uploadNow(pid) {
  const youtube = require('./youtube'), agent = require('./agent');
  const p = store.getProject(pid);
  const m = store.getMeta(pid) || {};
  if (m.youtube_id) return;
  await youtube.ACCOUNT.run({ account: youtube.accountFor(p) }, () => youtube.accessToken()); // throws when YouTube isn't connected
  const s = settingsFor(p);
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
    if (!isShortFilm(p) && (!t || !fs.existsSync(path.join(root, t)))) {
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
async function tick(now = new Date()) {
  if (!haveLock()) return;
  require('./ideafill').tick().catch(() => {}); // channels with auto-fill: top up their ideas queues from today's trends
  const agent = require('./agent');
  for (const p of active()) {
    const ap = p.autopilot || {};
    const ls = settingsFor(p);
    if (p.status === 'awaiting_approval' && p.pending) {
      if (p.pending.manual) continue; // news: only you approve
      const since = (store.getEvents(p.id).filter((e) => e.kind === 'approval').pop() || {}).created || 0;
      const story = lineOf(p) === 'films' ? (p.stage || 'story') === 'story' && p.pending.kind !== 'pictures' : p.pending.kind === 'motion_plan';
      const waitS = story && ls.approve === 'story' ? ls.story_wait_h * 3600 : story && ls.approve === 'script' ? ls.wait_h * 3600 : 60;
      if (since && now / 1000 - since > waitS) channels().run(p.channel_id, () => approveNow(p.id, p.pending.title)).catch(() => {});
    } else if (p.status !== 'running' && !agent.isRunning(p.id)) {
      // stopped (error, step limit, server restart): resume after 10 minutes, a few times
      const last = (store.getEvents(p.id).slice(-1)[0] || {}).created || 0;
      if (now / 1000 - last < 600) continue;
      if ((ap.resumes || 0) >= ls.resumes) {
        store.updateProject(p.id, { autopilot_gave_up: true });
        log(p.id, `stopped trying after ${ls.resumes} automatic resumes. Look at the log, then press Resume.`, { fatal: true });
        continue;
      }
      store.updateProject(p.id, { autopilot: { ...ap, resumes: (ap.resumes || 0) + 1 } });
      log(p.id, `resuming the film by itself (${(ap.resumes || 0) + 1}/${ls.resumes}).`);
      try { require('./services').startOrResume(p.id); } catch (e) { log(p.id, `could not resume: ${e.message}`, { minor: true }); }
    }
  }
  // each line on its own schedule: documentaries (and long Motion Graphics films), and Shorts
  for (const ls of allLines()) {
    if (!ls.enabled) continue;
    const slot = dueSlot(ls, now), key = slotsKey(ls);
    if (!slot || (state()[key] || []).includes(slot)) continue;
    const today = slot.slice(0, 10);
    const madeToday = (state()[runsKey(ls)] || []).filter((r) => r.why !== 'manual' && String(r.why).startsWith(today)).length;
    if (madeToday >= Math.max(1, ls.per_day)) { setState((st) => { st[key] = [slot, ...(st[key] || [])].slice(0, 60); }); continue; }
    // the previous one is still being made: wait (this slot stays due for a few hours and starts when it is free).
    // Shorts waiting for your approval don't block the next Short.
    const blocking = (p) => lineOf(p) === ls._line && chOf(p) === ls._ch && (p.status === 'running' || agent.isRunning(p.id) || (ls._line !== 'shorts' && p.status === 'awaiting_approval'));
    if (active().some(blocking)) {
      setState((st) => { st[errKey(ls)] = { at: Date.now(), message: `${slot}: waiting, the previous autopilot ${ls._line === 'shorts' ? 'Short' : 'film'} is still being made.` }; });
      continue;
    }
    setState((st) => { st[key] = [slot, ...(st[key] || [])].slice(0, 60); });
    try { await runNow(slot, ls._line, ls._ch); } catch (_) { /* recorded in state */ }
  }
}

function status(ch = MAINCH) {
  const s = settings(ch), st = state();
  return { channel: ch, settings: s, tz: tzOf(s), next: nextRun(s), runs: (st[runsKey(s)] || []).slice(0, 10).map((r) => ({ ...r, status: (store.getProject(r.pid) || {}).status || 'deleted', stage: (store.getProject(r.pid) || {}).stage })),
    last_error: st[errKey(s)] || null, queue: queue(6, s), active: active().filter((p) => lineOf(p) === 'films' && chOf(p) === ch).map((p) => ({ id: p.id, title: p.title, status: p.status, stage: p.stage })) };
}
function shortsStatus(ch = MAINCH) {
  const s = shortsSettings(ch), st = state();
  return { channel: ch, settings: s, tz: tzOf(s), next: nextRun(s), runs: (st[runsKey(s)] || []).slice(0, 10).map((r) => ({ ...r, status: (store.getProject(r.pid) || {}).status || 'deleted' })),
    last_error: st[errKey(s)] || null, queue: queue(6, s), publish_times: publishTimes(s),
    scheduled: store.allMeta().filter((m) => m.publish_at && Date.parse(m.publish_at) > Date.now() && isShortFilm(store.getProject(m.project_id)) && chOf(store.getProject(m.project_id)) === ch).sort((a, b) => Date.parse(a.publish_at) - Date.parse(b.publish_at)).slice(0, 12)
      .map((m) => ({ pid: m.project_id, title: (store.getProject(m.project_id) || {}).title, at: m.publish_at, uploaded: !!m.youtube_id })), active: active().filter((p) => lineOf(p) === 'shorts' && chOf(p) === ch).map((p) => ({ id: p.id, title: p.title, status: p.status, stage: p.stage })) };
}
function saveShorts(b, ch = MAINCH) {
  if (!channels().exists(ch)) throw new Error('No such channel');
  const n = { ...shortsSettings(ch) };
  delete n._line; delete n._ch;
  if ('enabled' in b) n.enabled = !!b.enabled;
  if (Array.isArray(b.days)) n.days = b.days.map(Number).filter((d) => d >= 0 && d <= 6);
  if (b.times != null) n.times = (Array.isArray(b.times) ? b.times : String(b.times).split(/[ ,]+/)).map((t) => String(t).trim()).filter((t) => /^\d{1,2}:\d{2}$/.test(t)).map((t) => t.padStart(5, '0')).slice(0, 6);
  if (b.tz != null) n.tz = String(b.tz).trim().slice(0, 60);
  for (const k of ['per_day', 'wait_h', 'resumes']) if (b[k] != null && !Number.isNaN(+b[k])) n[k] = Math.max(k === 'resumes' ? 0 : 1, Math.min(k === 'per_day' ? 6 : 99, +b[k]));
  if (b.duration_s != null && !Number.isNaN(+b.duration_s)) n.duration_s = +b.duration_s === 0 ? 0 : Math.max(20, Math.min(58, +b.duration_s));
  const S = require('./motion/script');
  for (const [k, ok] of [['source', ['both', 'ideas', 'trends']], ['approve', ['auto', 'script']], ['upload', ['off', 'private', 'unlisted', 'public', 'schedule']], ['category', S.CATEGORIES.filter((c) => c !== 'news')], ['language', ['', ...S.LANGUAGES]]]) if (ok.includes(b[k])) n[k] = b[k];
  if (b.look != null) n.look = channels().run(ch, () => require('./motion/film').themeNames()).includes(b.look) ? b.look : '';
  if (b.publish_time != null && /^\d{1,2}:\d{2}$/.test(String(b.publish_time).trim())) n.publish_time = String(b.publish_time).trim().padStart(5, '0');
  // several Shorts a day: one is made at each "make" time, and each goes out at the next free publish time
  if (b.publish_times != null) {
    const pt = (Array.isArray(b.publish_times) ? b.publish_times : String(b.publish_times).split(/[ ,]+/)).map((t) => String(t).trim()).filter((t) => /^\d{1,2}:\d{2}$/.test(t)).map((t) => t.padStart(5, '0'));
    if (pt.length) { n.publish_times = [...new Set(pt)].sort().slice(0, 8); n.publish_time = n.publish_times[0]; }
  }
  n.per_day = Math.max(1, (n.times || []).length);
  for (const k of ['theme', 'geo']) if (b[k] != null) n[k] = String(b[k]).slice(0, k === 'geo' ? 2 : 120);
  if (n.tz) { try { new Intl.DateTimeFormat('en', { timeZone: n.tz }); } catch (_) { throw new Error(`Unknown time zone "${n.tz}" (e.g. Asia/Kolkata)`); } }
  if (ch === MAINCH) store.setSetting('shorts_autopilot', n); else channels().setPart(ch, 'shorts', n);
  return shortsStatus(ch);
}
function save(b, ch = MAINCH) {
  if (!channels().exists(ch)) throw new Error('No such channel');
  const s = settings(ch);
  const n = { ...s };
  if ('enabled' in b) n.enabled = !!b.enabled;
  if (Array.isArray(b.days)) n.days = b.days.map(Number).filter((d) => d >= 0 && d <= 6);
  if (b.times != null) n.times = (Array.isArray(b.times) ? b.times : String(b.times).split(/[ ,]+/)).map((t) => String(t).trim()).filter((t) => /^\d{1,2}:\d{2}$/.test(t)).map((t) => t.padStart(5, '0')).slice(0, 6);
  if (b.tz != null) n.tz = String(b.tz).trim().slice(0, 60);
  for (const k of ['per_day', 'duration_s', 'story_wait_h', 'resumes']) if (b[k] != null && !Number.isNaN(+b[k])) n[k] = Math.max(k === 'resumes' ? 0 : 1, +b[k]);
  for (const [k, ok] of [['film_type', ['documentary', 'motion', 'alternate']], ['motion_category', require('./motion/script').CATEGORIES], ['source', ['both', 'ideas', 'trends']], ['approve', ['auto', 'story']], ['upload', ['off', 'private', 'unlisted', 'public', 'schedule']]]) if (ok.includes(b[k])) n[k] = b[k];
  if (b.publish_time != null && /^\d{1,2}:\d{2}$/.test(String(b.publish_time).trim())) n.publish_time = String(b.publish_time).trim().padStart(5, '0');
  for (const k of ['theme', 'geo']) if (b[k] != null) n[k] = String(b[k]).slice(0, k === 'geo' ? 2 : 120);
  if (n.tz) { try { new Intl.DateTimeFormat('en', { timeZone: n.tz }); } catch (_) { throw new Error(`Unknown time zone "${n.tz}" (e.g. Asia/Kolkata)`); } }
  delete n._line; delete n._ch; delete n.shorts; delete n.motion_format;
  if (ch === MAINCH) store.setSetting('autopilot', n); else channels().setPart(ch, 'autopilot', n);
  return status(ch);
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
  for (const s of allLines()) {
    if (!s.enabled) continue;
    try {
      const n = nextRun(s);
      if (n && n.slot) { const [d, t] = n.slot.split(' '); const at = require('./telegram').zonedToUtc(d, t, n.tz).getTime(); if (at - Date.now() < minutes * 60000) return true; }
    } catch (_) { /* no schedule */ }
    if (dueSlot(s)) return true;
  }
  return store.projects().some((p) => p.autopilot && p.status !== 'done' && p.status !== 'error' && !p.autopilot_gave_up);
}
module.exports = { queuedIdeas, publishTimes, shortsStatus, saveShorts, shortsSettings, queue, dueSoon, nextPublishSlot, start, tick, runNow, status, save, settings, dueSlot, nextRun, onEvent, _uploadNow: uploadNow };
