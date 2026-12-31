'use strict';
// Picture strategies
//   line   – the agent searches a picture for every narration line (precise, but a very specific line often finds nothing)
//   script – the whole script is read once: the AI lists the subjects of the film (people, places, events, objects,
//            ideas, the era), each with good search words and the lines it covers; a POOL of pictures is downloaded
//            per subject. Every line then takes its picture from the pool of its subjects, so no line is left empty.
//   both   – (default) the pool first, then line-by-line searches only where a line needs something more specific.
// The pool is saved in picture_plan.json and shown in the Pictures tab (Replace → Pool).
const fs = require('fs');
const path = require('path');
const store = require('./store');
const llm = require('./llm');
const research = require('./research');
const media = require('./media');

const STRATEGIES = { both: 'Both: whole-script pool + line by line', script: 'Whole script (picture pool)', line: 'Line by line' };
const strategyOf = (p) => (p && STRATEGIES[p.picture_strategy]) ? p.picture_strategy : (STRATEGIES[store.getSetting('picture_strategy', 'both')] ? store.getSetting('picture_strategy', 'both') : 'both');
const planPath = (root) => path.join(root, 'picture_plan.json');
function readPlan(root) { try { return JSON.parse(fs.readFileSync(planPath(root), 'utf8')); } catch (_) { return null; } }
const IMG = /\.(jpe?g|png|webp|gif|svg)$/i;

function scriptLines(root) {
  try {
    const film = JSON.parse(fs.readFileSync(path.join(root, 'film.json'), 'utf8'));
    const nar = (film.narration || []).filter((l) => l && l.id && l.text);
    if (nar.length) return nar.map((l) => ({ id: l.id, text: String(l.text) }));
  } catch (_) { /* no film.json yet */ }
  try {
    const txt = fs.readFileSync(path.join(root, 'script.md'), 'utf8');
    return txt.split(/\n\s*\n|\n/).map((s) => s.trim()).filter((s) => s && !/^(#|\||-{3,}|>)/.test(s) && s.split(/\s+/).length > 3)
      .map((text, i) => ({ id: `l${i + 1}`, text }));
  } catch (_) { return []; }
}

// files already on disk for this film (never download twice)
const listImages = (root) => { try { return fs.readdirSync(path.join(root, 'images')).filter((f) => IMG.test(f)).map((f) => `images/${f}`); } catch (_) { return []; } };

const jobs = new Map(); // pid -> { running, done, total, msg, error }
const jobOf = (pid) => jobs.get(pid) || null;

async function build(p, root, { onProgress = () => {}, perSubject } = {}) {
  const lines = scriptLines(root);
  if (!lines.length) throw new Error('No script yet: write the narration (script.md / film.json) first.');
  const film = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'film.json'), 'utf8')); } catch (_) { return {}; } })();
  const tall = (film.aspect || p.aspect) === '9:16';
  const secs = p.duration_s || 90;
  const target = Math.ceil(secs / (tall ? 4 : 8)); // the same picture count the Images stage asks for
  onProgress(`Reading the whole script (${lines.length} lines)…`);
  const j = await llm.completeJson(`Plan the PICTURES for a whole documentary from its full script.
Film: "${p.title}"${p.topic && p.topic !== p.title ? ` — ${p.topic}` : ''}

SCRIPT (every narration line):
${lines.map((l) => `${l.id}: ${l.text}`).join('\n')}

List the visual SUBJECTS of the film: the real people, places, events, objects, documents, ideas (as a map/diagram) and
the era/setting that the narration talks about. 8-25 subjects. Every line must belong to at least one subject (lines
that name nothing specific go to the era/setting or the main person/place, so they still get a fitting picture).
For each subject give search words that WORK on Wikimedia Commons (proper names, places, years, "map", "diagram",
"portrait", "photograph"; in English) - from specific to broader, so the last query always finds something.
"count" = how many different pictures this subject needs (more for subjects on many lines; about ${target} in total).
Reply as JSON: {"subjects": [{"key": "short_id", "name": "Wright Flyer", "kind": "person|place|event|object|document|idea|era",
"queries": ["Wright Flyer 1903 photograph", "Wright Flyer", "early aeroplane 1900s"], "lines": ["l3", "l7"], "count": 3}]}`,
  'You are a documentary picture researcher. Reply with JSON only.', null, null, p.id);
  let subjects = ((j && j.subjects) || []).filter((s) => s && s.name && Array.isArray(s.queries) && s.queries.length).slice(0, 25);
  if (!subjects.length) throw new Error('The AI returned no picture plan.');
  const ids = new Set(lines.map((l) => l.id));
  subjects = subjects.map((s, i) => ({
    key: String(s.key || `s${i + 1}`).replace(/[^\w-]/g, '_').slice(0, 40), name: String(s.name).slice(0, 80), kind: s.kind || '',
    queries: s.queries.map(String).filter(Boolean).slice(0, 4), lines: (s.lines || []).filter((id) => ids.has(id)),
    count: Math.max(1, Math.min(perSubject || 8, Math.round(+s.count || 2))), files: [],
  }));
  // aim for the whole film's picture count (a new picture every 6-10 s), so the agent doesn't hunt line by line later
  const want = subjects.reduce((a, s) => a + s.count, 0);
  if (want < target) {
    const f = target / want;
    for (const s of subjects) s.count = Math.max(s.count, Math.min(perSubject || 8, Math.round(s.count * f)));
  }

  // download the pool, subject by subject (queries from specific to broad until the subject has enough)
  const old = readPlan(root);
  const taken = new Set(listImages(root));
  const total = subjects.reduce((a, s) => a + s.count, 0);
  let got = 0;
  for (const s of subjects) {
    const prev = old && (old.subjects || []).find((x) => x.name.toLowerCase() === s.name.toLowerCase());
    if (prev) for (const f of prev.files || []) if (fs.existsSync(path.join(root, f.file)) && s.files.length < s.count) s.files.push(f); // reuse
    // the AI's queries, then shorter versions of them (long searches often find nothing on Commons)
    const qs = [...new Set(s.queries.flatMap((q) => { const w = q.split(/\s+/); return [q, ...(w.length > 3 ? [w.slice(0, 3).join(' ')] : []), ...(w.length > 2 ? [w.slice(0, 2).join(' ')] : [])]; }))].slice(0, 7);
    for (const q of qs) {
      if (s.files.length >= s.count) break;
      onProgress(`${s.name}: searching “${q}” (${got}/${total} pictures)`);
      let cands = [];
      try { cands = (await research.commonsSearch(q, 15)).filter((c) => c.free && c.width >= 500).map((c) => ({ src: 'commons', id: c.title, title: c.title, license: c.license })); } catch (_) { /* try Openverse */ }
      if (cands.length < s.count - s.files.length) {
        try { cands.push(...(await media.openverseSearch(q, 10, tall ? 'tall' : '')).map((c) => ({ src: 'openverse', id: c.id, title: c.title, license: c.license }))); } catch (_) { /* */ }
      }
      // still short: every other picture service that is set up, in turn (Unsplash, Pexels, Pixabay, NASA)
      for (const prov of media.photoSourcesReady()) {
        if (cands.length >= s.count - s.files.length) break;
        try { cands.push(...(await media.photoSearch(prov, q, { tall, limit: 6 })).map((c) => ({ src: prov, id: c.id, title: c.title, license: c.license, cand: c }))); } catch (_) { /* next service */ }
      }
      for (const c of cands) {
        if (s.files.length >= s.count) break;
        try {
          const have = c.src === 'commons' ? research.alreadyDownloaded(root, c.id) : null;
          const file = have && fs.existsSync(path.join(root, have)) ? have
            : c.src === 'commons' ? (await research.commonsDownload(root, c.id)).file : c.src === 'openverse' ? (await media.openverseDownload(root, c.id)).file : (await media.photoDownload(root, c.cand)).file;
          if (s.files.some((f) => f.file === file) || subjects.some((o) => o !== s && o.files.some((f) => f.file === file))) continue;
          s.files.push({ file, title: String(c.title || '').replace(/^File:/, ''), license: c.license || '', query: q });
          taken.add(file); got++;
        } catch (_) { /* a failed download: next candidate */ }
      }
    }
  }
  // lines and the pictures they can use
  const byLine = {};
  for (const l of lines) byLine[l.id] = subjects.filter((s) => s.lines.includes(l.id)).map((s) => s.key);
  const gaps = lines.filter((l) => !byLine[l.id].some((k) => subjects.find((s) => s.key === k).files.length)).map((l) => l.id);
  const plan = { at: Date.now(), strategy: strategyOf(p), subjects, lines: byLine, gaps, pictures: subjects.reduce((a, s) => a + s.files.length, 0) };
  fs.writeFileSync(planPath(root), JSON.stringify(plan, null, 1));
  writeShots(root, lines, plan);
  store.addEvent(p.id, 'system', `Picture pool from the whole script: ${plan.pictures} pictures for ${subjects.length} subjects${gaps.length ? `; ${gaps.length} line(s) still without a picture (${gaps.slice(0, 8).join(', ')})` : '; every line has pictures to use'}.`);
  return plan;
}

// shots.md: for every line, the subjects and the pool pictures it can show (the agent builds scenes from this)
function writeShots(root, lines, plan) {
  const sub = Object.fromEntries(plan.subjects.map((s) => [s.key, s]));
  const rows = lines.map((l) => {
    const ss = (plan.lines[l.id] || []).map((k) => sub[k]).filter(Boolean);
    return `| ${l.id} | ${l.text.replace(/\|/g, '/').slice(0, 110)} | ${ss.map((s) => s.name).join(', ') || '—'} | ${ss.flatMap((s) => s.files.map((f) => f.file)).slice(0, 4).join(', ') || '**none: search for this line**'} |`;
  });
  const md = `# Shot list (picture pool from the whole script)\n\n| Line | Says | Subjects | Pictures to use |\n|---|---|---|---|\n${rows.join('\n')}\n\n## Pool by subject\n${plan.subjects.map((s) => `- **${s.name}** (${s.kind}; lines ${s.lines.join(', ') || '—'}): ${s.files.map((f) => f.file).join(', ') || 'nothing found'}`).join('\n')}\n`;
  fs.writeFileSync(path.join(root, 'shots.md'), md);
}

function summary(plan) {
  if (!plan) return 'No picture pool yet.';
  return `Picture pool: ${plan.pictures} pictures for ${plan.subjects.length} subjects (picture_plan.json, shots.md updated).
${plan.subjects.map((s) => `- ${s.name} [${s.lines.join(',')}]: ${s.files.map((f) => f.file).join(', ') || 'NOTHING FOUND'}`).join('\n')}
${plan.gaps.length ? `Lines with no pool picture: ${plan.gaps.join(', ')}.` : 'Every line has pool pictures.'}`;
}

// run in the background for the Pictures tab (a plan can take a few minutes)
function startJob(p, root) {
  const cur = jobs.get(p.id);
  if (cur && cur.running) return cur;
  const job = { running: true, msg: 'Starting…', started: Date.now() };
  jobs.set(p.id, job);
  build(p, root, { onProgress: (m) => { job.msg = m; } })
    .then((plan) => Object.assign(job, { running: false, done: Date.now(), msg: `${plan.pictures} pictures for ${plan.subjects.length} subjects` }))
    .catch((e) => Object.assign(job, { running: false, error: e.message, msg: e.message }));
  return job;
}

// pool pictures a line can use, best first: its own subjects, then everything else
function poolFor(root, lineId) {
  const plan = readPlan(root);
  if (!plan) return { mine: [], other: [] };
  const keys = new Set((plan.lines || {})[lineId] || []);
  const mine = [], other = [];
  for (const s of plan.subjects || []) for (const f of s.files || []) {
    if (!fs.existsSync(path.join(root, f.file))) continue;
    (keys.has(s.key) ? mine : other).push({ ...f, subject: s.name });
  }
  return { mine, other };
}

module.exports = { STRATEGIES, strategyOf, build, summary, readPlan, startJob, jobOf, poolFor, scriptLines };
