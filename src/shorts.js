'use strict';
// YouTube Shorts cut from a finished film: an AI picks the 1-2 most gripping 25-58 s stretches of narration, and each
// becomes its own vertical (9:16) film that reuses the film's voice and pictures: a hook on screen at the start, big
// captions, one picture per line with camera motion, and "full story on the channel" at the end. No new script, voice
// or picture search, so it costs one AI call and one short render. The Short is a film of its own (Films list,
// YouTube upload, schedule), with short_of = the film it came from.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const llm = require('./llm');
const ff = require('./renderer/ffmpeg');

const PICTURE_TYPES = new Set(['photo', 'clipping', 'document', 'video']);
const MIN_S = 25, MAX_S = 58;
const busy = new Set();

function filmLang(p) { return p.language || ((store.getSetting('channel', {}) || {}).language) || 'English'; }
const isHindi = (lang) => /hindi|हिन्दी|हिंदी/i.test(lang);

// every narration line with its spoken length and the pictures shown while it is spoken
async function linesOf(root) {
  const film = JSON.parse(fs.readFileSync(path.join(root, 'film.json'), 'utf8'));
  const lines = [];
  for (const l of film.narration || []) {
    if (!l || !l.id || !String(l.text || '').trim()) continue;
    const rel = l.audio || `audio/${l.id}.mp3`;
    if (!fs.existsSync(path.join(root, rel))) continue;
    const secs = await ff.duration(path.join(root, rel)).catch(() => 0);
    if (secs > 0) lines.push({ id: l.id, text: String(l.text), audio: rel, secs, hook: !!l.hook, pics: [] });
  }
  const byId = new Map(lines.map((l) => [l.id, l]));
  for (const sc of film.scenes || []) {
    const ids = (sc.lines || []).filter((x) => byId.has(x));
    if (!ids.length) continue;
    const els = (sc.elements || []).filter((e) => PICTURE_TYPES.has(e.type) && e.src && !/^https?:/i.test(e.src));
    // a picture that enters on a line belongs to that line; the others are spread over the scene's lines
    const loose = [];
    for (const e of els) {
      const at = e.enter && typeof e.enter.at === 'string' ? e.enter.at : null;
      if (at && byId.has(at)) byId.get(at).pics.push(e); else loose.push(e);
    }
    loose.forEach((e, k) => byId.get(ids[Math.min(ids.length - 1, Math.floor((k * ids.length) / Math.max(1, loose.length)))]).pics.push(e));
  }
  return { film, lines };
}

// stretches of consecutive lines that fit a Short
function windows(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let t = 0;
    for (let j = i; j < lines.length; j++) {
      t += lines[j].secs + 0.3;
      if (t > MAX_S) break;
      if (t >= MIN_S) out.push({ i, j, secs: +t.toFixed(1) });
    }
  }
  return out;
}

async function choose(p, lines, count) {
  const lang = filmLang(p);
  const list = lines.map((l, k) => `${k + 1}. [${l.secs.toFixed(1)} s] ${l.text}`).join('\n');
  let picks = [];
  try {
    const j = await llm.completeJson(`Pick the ${count} best moments of this documentary to cut out as YouTube Shorts (vertical, ${MIN_S}-${MAX_S} seconds).
Film: "${p.title}". Narration language: ${lang}.
Narration lines (number, spoken length, text):
${list}

A good Short is a run of CONSECUTIVE lines that makes sense on its own: it starts with a surprising fact or question,
builds up, and ends on a payoff or open question that makes people want the full story. ${MIN_S}-${MAX_S} s in total
(add 0.3 s per line). Different moments for different Shorts, no overlap. Stay with what the lines say; never add facts.
For each Short give:
- "from" and "to": the first and last line numbers
- "title": the YouTube title in ${lang}, max 70 characters, curiosity first (no clickbait lies), no hashtags
- "hook": the text shown on screen in the first seconds, in ${lang}, max 7 words
- "description": 1-2 sentences in ${lang} about the Short
JSON: {"shorts": [{"from": 3, "to": 9, "title": "…", "hook": "…", "description": "…"}]}`, 'You are a YouTube Shorts editor. Reply with JSON only.', null, null, p.id);
    picks = (j && Array.isArray(j.shorts) ? j.shorts : []);
  } catch (e) { store.addEvent(p.id, 'system', `Shorts: the AI could not pick moments (${String(e.message).slice(0, 120)}); using the opening.`, { minor: true }); }
  const ok = [];
  const used = new Set();
  for (const s of picks) {
    let i = Math.max(0, (parseInt(s.from, 10) || 1) - 1), jj = Math.min(lines.length - 1, (parseInt(s.to, 10) || i + 1) - 1);
    if (jj < i) [i, jj] = [jj, i];
    // fit the length: trim the end while too long, extend while too short
    const len = (a, b) => lines.slice(a, b + 1).reduce((t, l) => t + l.secs + 0.3, 0);
    while (jj > i && len(i, jj) > MAX_S) jj--;
    while (jj < lines.length - 1 && len(i, jj) < MIN_S && len(i, jj + 1) <= MAX_S) jj++;
    if (len(i, jj) < MIN_S - 8 || len(i, jj) > MAX_S) continue;
    if ([...Array(jj - i + 1).keys()].some((k) => used.has(i + k))) continue;
    for (let k = i; k <= jj; k++) used.add(k);
    ok.push({ i, j: jj, title: String(s.title || '').trim(), hook: String(s.hook || '').trim(), description: String(s.description || '').trim() });
    if (ok.length >= count) break;
  }
  if (!ok.length) {
    const w = windows(lines)[0];
    if (w) ok.push({ i: w.i, j: w.j, title: '', hook: '', description: '' });
  }
  return ok;
}

// the vertical film.json: one scene per line, its picture big in the upper part (captions sit lower), a hook on screen
// at the start and the call to the full video at the end
function shortFilm(parentFilm, part, pick, lang) {
  const narration = part.map((l, k) => ({ id: l.id, text: l.text, ...(k === 0 ? { hook: true } : {}) }));
  let lastPic = null;
  const motions = ['in', 'left', 'out', 'right', 'up', 'in'];
  const scenes = part.map((l, k) => {
    const pic = l.pics[0] || lastPic;
    if (pic) lastPic = pic;
    const els = [];
    if (pic) {
      const base = { id: `p${k + 1}`, src: pic.src, x: 0.5, y: 0.36, w: 0.9 };
      if (pic.type === 'video') els.push({ ...base, type: 'video', ...(pic.start != null ? { start: pic.start } : {}), ...(pic.tone ? { tone: pic.tone } : {}) });
      else if (pic.type === 'photo') els.push({ ...base, type: 'photo', style: 'plain', motion: motions[k % motions.length], ...(pic.tone ? { tone: pic.tone } : {}), ...(pic.focusX != null ? { focusX: pic.focusX } : {}), ...(pic.focusY != null ? { focusY: pic.focusY } : {}) });
      else els.push({ ...base, type: pic.type, src: pic.src, w: 0.78 });
    }
    if (k === 0 && pick.hook) els.push({ id: 'hook', type: 'text', text: pick.hook, x: 0.5, y: 0.11, w: 0.88, size: 0.046, font: 'headline', bold: true, color: '#FFD43B', enter: { at: l.id, fx: 'pop' } });
    if (k === part.length - 1) els.push({ id: 'cta', type: 'cta', text: isHindi(lang) ? 'पूरी कहानी देखें' : 'Watch the full story', sub: isHindi(lang) ? '▶ पूरा वीडियो चैनल पर' : '▶ Full video on the channel', x: 0.5, y: 0.87, size: 0.034, enter: { at: l.id, fx: 'pop' } });
    return { id: `s${k + 1}`, lines: [l.id], background: 'black', transition: k ? 'cut' : 'fade', elements: els };
  });
  const keep = {};
  for (const k of ['look', 'videoTone', 'parallax', 'drift']) if (parentFilm[k] != null) keep[k] = parentFilm[k];
  return { title: pick.title || parentFilm.title || '', ...keep, aspect: '9:16', captions: true, lineGap: 0.3, narration, scenes };
}

function copyRel(fromRoot, toRoot, rel) {
  const a = path.join(fromRoot, rel), b = path.join(toRoot, rel);
  if (!fs.existsSync(a)) return false;
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.copyFileSync(a, b);
  return true;
}

// make up to `count` Shorts from film `pid`; returns the new Short films (rendered, not uploaded)
async function makeShorts(pid, count = 1, log = () => {}) {
  const agent = require('./agent');
  const { runJob } = require('./renderer');
  const services = require('./services');
  const p = store.getProject(pid);
  if (!p) throw new Error('Film not found');
  if (p.aspect === '9:16') throw new Error('This film is already a Short');
  if (busy.has(pid)) throw new Error('Shorts are already being made from this film');
  busy.add(pid);
  try {
    const root = agent.projectRoot(p);
    const { film, lines } = await linesOf(root);
    if (lines.length < 3) throw new Error('the film has no voiced narration to cut from');
    const lang = filmLang(p);
    const picks = await choose(p, lines, Math.max(1, Math.min(3, count)));
    const made = [];
    for (const [n, pick] of picks.entries()) {
      const part = lines.slice(pick.i, pick.j + 1);
      const title = (pick.title || `${p.title}`).slice(0, 90);
      const sp = services.createProject({ title, topic: `Short from film #${p.id} "${p.title}": ${part.map((l) => l.text).join(' ').slice(0, 400)}`, aspect: '9:16', duration_s: Math.round(part.reduce((t, l) => t + l.secs + 0.3, 0)), language: p.language || '', look: p.look || 'auto' }, false);
      store.updateProject(sp.id, { short_of: p.id, stage: 'render', status: 'running' });
      const sroot = agent.projectRoot(sp);
      for (const l of part) { copyRel(root, sroot, l.audio); for (const e of l.pics) copyRel(root, sroot, e.src); }
      copyRel(root, sroot, 'credits.md');
      if (film.music && film.music.file) copyRel(root, sroot, film.music.file);
      const sf = shortFilm(film, part, pick, lang);
      if (film.music && film.music.file) sf.music = film.music;
      fs.writeFileSync(path.join(sroot, 'film.json'), JSON.stringify(sf, null, 1));
      store.addEvent(sp.id, 'system', `Short ${n + 1} of ${picks.length} cut from film #${p.id}: lines ${part[0].id}–${part[part.length - 1].id} (${part.length} lines). Rendering…`);
      log(`rendering Short ${n + 1}/${picks.length}: "${title}"`);
      let res;
      try {
        res = await agent.withRenderSlot(() => runJob('film', sroot, { quality: 'final' }).promise);
      } catch (e) { res = { ok: false, errors: [e.message] }; }
      if (!res || !res.ok) {
        store.updateProject(sp.id, { status: 'error' });
        store.addEvent(sp.id, 'error', `Short render failed:\n- ${((res && res.errors) || ['unknown']).join('\n- ')}`);
        continue;
      }
      store.updateProject(sp.id, { status: 'done', stage: 'done', final_video: res.video, final_srt: res.srt });
      const pm = store.getMeta(p.id) || {};
      const link = pm.youtube_id ? `https://youtu.be/${pm.youtube_id}` : '';
      const full = isHindi(lang) ? 'पूरी कहानी देखें' : 'Watch the full story';
      const tags = [...new Set([...(pm.tags || []).slice(0, 12), 'shorts'])];
      store.saveMeta(sp.id, {
        title: `${title.slice(0, 88)} #Shorts`,
        description: [pick.description || part[0].text, link ? `${full}: ${link}` : '', '#Shorts'].filter(Boolean).join('\n'),
        tags, language: pm.language || '', category_id: pm.category_id || '27',
      });
      store.addEvent(sp.id, 'system', `Short ready: ${res.video} (${res.seconds} s).`);
      made.push(store.getProject(sp.id));
    }
    const prev = store.getProject(p.id);
    store.updateProject(p.id, { shorts: [...((prev && prev.shorts) || []), ...made.map((x) => x.id)], shorts_made: Date.now() });
    return made;
  } finally { busy.delete(pid); }
}

module.exports = { makeShorts, linesOf, windows, shortFilm, choose, MIN_S, MAX_S };
