'use strict';
// Does each narration line show something that matches what it says?
// For every line: the pictures on screen while it is spoken (photos, image/video backgrounds, clips, maps) and
// what each picture is (its Commons/Openverse/stock description from credits.json, title, file name). The AI then
// marks lines whose pictures don't match ("the supercontinent" while a photo of a mountain is shown) and suggests
// exactly what to search for.
const fs = require('fs');
const path = require('path');
const llm = require('./llm');

function describeFiles(root) {
  const map = new Map();
  let credits = [];
  try { credits = JSON.parse(fs.readFileSync(path.join(root, 'credits.json'), 'utf8')); } catch (_) { /* none */ }
  for (const c of Array.isArray(credits) ? credits : []) map.set(c.file, [c.title, c.description].filter(Boolean).join(' — ').replace(/^File:/, '').slice(0, 220));
  return (f) => map.get(f) || path.basename(String(f || '')).replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ');
}

function visualDesc(el, describe) {
  if (el.type === 'map') return `map${(el.highlight || []).length ? ` highlighting ${[].concat(el.highlight).join(', ')}` : ''}${(el.places || []).length ? ` with ${(el.places || []).map((p) => p.name).join(', ')}` : ''}`;
  if (el.type === 'clip') return `video clip: ${describe(el.src)}`;
  if (el.src) return `${el.type}: ${describe(el.src)}${el.caption ? ` (caption "${el.caption}")` : ''}`;
  if (['title', 'text', 'counter', 'stamp', 'cta'].includes(el.type)) return null; // text, not a picture
  return null;
}

// Per line: what is on screen while it is spoken
async function linesWithVisuals(root) {
  const { buildTimeline } = require('./renderer/timeline');
  const tl = await buildTimeline(root);
  const describe = describeFiles(root);
  const out = [];
  for (const sc of tl.scenes) {
    const bg = sc.background && typeof sc.background === 'object' ? sc.background : {};
    for (const l of sc.lines || []) {
      const seen = [], pics = [];
      // pics: the same pictures as references into film.json (scene index + "bg" or element index), for the storyboard
      if (bg.image) { seen.push(`background: ${describe(bg.image)}`); pics.push({ ref: 'bg', type: 'background', src: bg.image, desc: describe(bg.image), enter: 0 }); }
      if (bg.video) { seen.push(`background video: ${describe(bg.video)}`); pics.push({ ref: 'bg', type: 'background video', src: bg.video, desc: describe(bg.video), enter: 0 }); }
      (sc.elements || []).forEach((el, k) => {
        let at = 0, out_ = Infinity;
        try { at = sc.resolveAt(el.enter && el.enter.at != null ? el.enter.at : 0); } catch (_) { /* */ }
        try { if (el.exit && el.exit.at != null) out_ = sc.resolveAt(el.exit.at); } catch (_) { /* */ }
        // on screen for at least part of the line
        if (at < l.start + l.dur - 0.3 && out_ > l.start + 0.3) {
          const d = visualDesc(el, describe);
          if (d) { seen.push(d); pics.push({ ref: k, type: el.type, src: el.src || null, desc: el.type === 'map' ? d : describe(el.src), enter: +at.toFixed(2), own: Math.abs(at - l.start) < 0.6 }); }
        }
      });
      out.push({ id: l.id, scene: sc.id, sceneIdx: sc.index, at: +(sc.start + l.start).toFixed(1), dur: +l.dur.toFixed(1), text: l.text, visuals: seen, pics });
    }
  }
  return out;
}

async function review(root, pid) {
  const lines = await linesWithVisuals(root);
  if (!lines.length) return { report: 'No narration lines in film.json yet.', weak: [] };
  const results = [];
  for (let i = 0; i < lines.length; i += 40) {
    const part = lines.slice(i, i + 40);
    const j = await llm.completeJson(`You check a documentary edit. For each narration line you get the pictures on screen while it is spoken.
Rate how well the pictures SHOW what the line says: 2 = shows the specific thing (the person, place, object, event, map or diagram named
or explained), 1 = related but generic, 0 = unrelated or nothing to see. Lines that explain an idea (e.g. "all continents were once one
supercontinent") need a picture of that idea (a map or diagram of Pangaea), not just a related photo.
For every line rated 0 or 1, give one concrete image search query (in English) for Wikimedia Commons / Openverse that would show it.
Reply as JSON: {"lines": [{"id": "l1", "score": 0, "why": "short reason", "search": "query"}]}

${part.map((l) => `${l.id} (${l.at}s): "${l.text}"\n   on screen: ${l.visuals.length ? l.visuals.join(' | ') : '(no picture, only text or the board)'}`).join('\n')}`,
    'You are a careful documentary editor. Reply with JSON only.', null, null, pid);
    for (const r of (j && j.lines) || []) results.push(r);
  }
  const byId = new Map(results.map((r) => [r.id, r]));
  try { fs.writeFileSync(path.join(root, 'visuals_review.json'), JSON.stringify({ at: Date.now(), lines: Object.fromEntries(results.map((r) => [r.id, { score: r.score, why: r.why, search: r.search }])) }, null, 1)); } catch (_) { /* optional */ }
  const weak = lines.map((l) => ({ ...l, ...(byId.get(l.id) || {}) })).filter((l) => (l.score ?? 2) < 2);
  const good = lines.length - weak.length;
  const report = [`Visual match: ${good} of ${lines.length} lines show what they talk about.`,
    ...weak.map((l) => `- ${l.id} (${l.at}s, scene ${l.scene}) ${l.score === 0 ? 'NO MATCH' : 'generic'}: "${String(l.text).slice(0, 90)}" → ${l.why || ''}. Search: "${l.search || ''}"`)].join('\n');
  return { report, weak, total: lines.length };
}

module.exports = { review, linesWithVisuals };
