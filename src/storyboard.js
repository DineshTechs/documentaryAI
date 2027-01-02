'use strict';
// Pictures storyboard: every narration line with the pictures on screen while it is spoken, so you can confirm
// them before the film is rendered, replace any of them by hand (upload, or pick from a Commons/Openverse search)
// or let the app pick a better one automatically.
// Approval is tied to a signature of the pictures in film.json: when a picture changes after you confirmed,
// rendering waits for a new confirmation; timing tweaks don't count.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const llm = require('./llm');
const research = require('./research');
const media = require('./media');
const visuals = require('./visuals');
const pictureplan = require('./pictureplan');

const IMG = /\.(jpe?g|png|webp|gif|svg)$/i, VID = /\.(mp4|webm|mov|m4v)$/i;
const readFilm = (root) => JSON.parse(fs.readFileSync(path.join(root, 'film.json'), 'utf8'));
const writeFilm = (root, film) => fs.writeFileSync(path.join(root, 'film.json'), JSON.stringify(film, null, 2));

function signature(root) {
  let film;
  try { film = readFilm(root); } catch (_) { return null; }
  const parts = (film.scenes || []).map((sc) => {
    const bg = sc.background && typeof sc.background === 'object' ? [sc.background.image, sc.background.video] : [];
    return [...bg, ...(sc.elements || []).map((el) => el.src || (el.type === 'map' ? `map:${[].concat(el.highlight || []).join(',')}` : ''))].filter(Boolean).join('|');
  });
  return crypto.createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 16);
}
const confirmOn = () => store.getSetting('pictures_confirm', true) !== false;
const approved = (p, root) => !!p.pictures_approved_sig && p.pictures_approved_sig === signature(root);

function readReview(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'visuals_review.json'), 'utf8')); } catch (_) { return { lines: {} }; }
}
function markLine(root, id, info) {
  const r = readReview(root);
  r.lines = r.lines || {};
  r.lines[id] = { ...(r.lines[id] || {}), ...info };
  try { fs.writeFileSync(path.join(root, 'visuals_review.json'), JSON.stringify(r, null, 1)); } catch (_) { /* */ }
}

async function build(p, root) {
  if (!fs.existsSync(path.join(root, 'film.json'))) return { lines: [], ready: false, confirm: confirmOn() };
  const lines = await visuals.linesWithVisuals(root);
  const rv = readReview(root);
  const usedBy = new Map(); // how many lines show each file
  for (const l of lines) for (const x of l.pics) if (x.src) usedBy.set(x.src, (usedBy.get(x.src) || 0) + 1);
  const out = lines.map((l) => {
    const r = (rv.lines || {})[l.id] || {};
    return { id: l.id, scene: l.scene, sceneIdx: l.sceneIdx, at: l.at, dur: l.dur, text: l.text,
      pics: l.pics.map((x) => ({ ...x, exists: !x.src || fs.existsSync(path.join(root, x.src)), lines: x.src ? usedBy.get(x.src) : 1, video: VID.test(x.src || '') })),
      score: r.manual ? 2 : r.score, why: r.why || '', search: r.search || '', manual: !!r.manual };
  });
  const plan = pictureplan.readPlan(root);
  if (plan) {
    const names = Object.fromEntries((plan.subjects || []).map((s) => [s.key, s.name]));
    for (const l of out) l.subjects = ((plan.lines || {})[l.id] || []).map((k) => names[k]).filter(Boolean);
  }
  const sig = signature(root);
  let film = {}; try { film = readFilm(root); } catch (_) { /* */ }
  const gaps = Object.fromEntries(gapLines(out, film).map((g) => [g.id, g.why]));
  for (const l of out) if (gaps[l.id]) l.gap = gaps[l.id];
  return { lines: out, strategy: pictureplan.strategyOf(p), strategies: pictureplan.STRATEGIES,
    plan: plan ? { at: plan.at, pictures: plan.pictures, subjects: (plan.subjects || []).length, gaps: (plan.gaps || []).length } : null,
    job: pictureplan.jobOf(p.id), ready: true, sig, approved: !!p.pictures_approved_sig && p.pictures_approved_sig === sig,
    approved_at: p.pictures_approved_at || null, confirm: confirmOn(), reviewed_at: rv.at || null,
    waiting: !!(p.pending && p.pending.kind === 'pictures') };
}

// put src on a line: replace a picture (ref = "bg" or element index) or, with no ref, add a photo shown during the line
function place(p, root, { line, sceneIdx, ref, src }) {
  if (!src || !fs.existsSync(path.join(root, src))) throw new Error(`File not found: ${src}`);
  const film = readFilm(root);
  let si = Number.isInteger(+sceneIdx) && sceneIdx !== null && sceneIdx !== '' ? +sceneIdx : (film.scenes || []).findIndex((sc) => (sc.lines || []).includes(line));
  const sc = (film.scenes || [])[si];
  if (!sc) throw new Error(`Line ${line} is not in any scene of film.json.`);
  const video = VID.test(src);
  let what;
  if (ref === 'bg') {
    const bg = sc.background && typeof sc.background === 'object' ? sc.background : {};
    sc.background = video ? { ...bg, video: src, image: undefined } : { ...bg, image: src, video: undefined, start: undefined, speed: undefined };
    sc.background = JSON.parse(JSON.stringify(sc.background));
    what = 'background';
  } else if (ref !== undefined && ref !== null && ref !== '' && sc.elements && sc.elements[+ref]) {
    const el = sc.elements[+ref];
    if (el.type === 'map') throw new Error('That is a map; use Add instead to put a picture on this line.');
    el.src = src;
    if (video && el.type !== 'clip') { el.type = 'clip'; delete el.style; delete el.caption; }
    if (!video && el.type === 'clip') { el.type = 'photo'; delete el.start; delete el.speed; delete el.frame; delete el.aspect; }
    delete el.crop; delete el.focusX; delete el.focusY; // framing was for the old picture
    what = `${el.type} ${el.id || ''}`.trim();
  } else {
    if (!line || !(sc.lines || []).includes(line)) throw new Error('Which line should the picture be on?');
    const vertical = film.aspect === '9:16' || (film.width && film.height && film.height > film.width);
    const el = video
      ? { type: 'clip', src, x: 0.5, y: 0.46, w: vertical ? 0.86 : 0.62, frame: 'white' }
      : { type: 'photo', src, x: 0.5, y: 0.46, w: vertical ? 0.84 : 0.56, style: 'print', motion: 'auto' };
    el.id = `${sc.id || `s${si + 1}`}_${line}_pic${Date.now() % 10000}`;
    el.enter = { at: line, fx: 'fade', dur: 0.5 };
    el.exit = { at: `${line}.end+0.2`, fx: 'fade' };
    (sc.elements = sc.elements || []).push(el);
    what = 'new photo';
  }
  writeFilm(root, film);
  if (line) markLine(root, line, { manual: true });
  store.addEvent(p.id, 'system', `Picture for ${line || `scene ${sc.id || si + 1}`}: ${src} (${what})`);
  return { ok: true, scene: sc.id || `s${si + 1}`, what };
}

// ---------------------------------------------------------------- search + download
async function search(q, { aspect = '' } = {}) {
  const tall = aspect === 'tall';
  const [c, o, ...more] = await Promise.all([
    research.commonsSearch(q, 18).catch(() => []),
    media.openverseSearch(q, 16, aspect).catch(() => []),
    // and every other picture service that is set up (Unsplash, Pexels, Pixabay, NASA)
    ...media.photoSourcesReady().map((prov) => media.photoSearch(prov, q, { tall, limit: 8 }).catch(() => [])),
  ]);
  return [
    ...c.filter((x) => x.free).map((x) => ({ source: 'commons', id: x.title, title: x.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''), thumb: x.thumb, w: x.width, h: x.height, license: x.license, author: x.author, desc: x.description, page: x.page })),
    ...o.map((x) => ({ source: 'openverse', id: x.id, title: x.title, thumb: x.thumb, w: x.width, h: x.height, license: x.license, author: x.creator, desc: x.source, page: x.page })),
    ...more.flat().map((x) => ({ source: x.provider, id: x.id, title: x.title, thumb: x.thumb, w: x.width, h: x.height, license: x.license, author: x.author, desc: x.source, page: x.page })),
  ].filter((x) => x.thumb);
}

async function fetchPick(root, source, id) {
  if (source === 'commons') {
    const have = research.alreadyDownloaded(root, id);
    if (have && fs.existsSync(path.join(root, have))) return have;
    return (await research.commonsDownload(root, id)).file;
  }
  if (source === 'openverse') return (await media.openverseDownload(root, id)).file;
  if (media.PHOTO_ORDER.includes(source)) return (await media.photoDownload(root, await media.photoById(source, id))).file;
  throw new Error('Unknown source');
}

// ---------------------------------------------------------------- automatic pick
// query from the review (or the AI) → search → the AI picks the candidate that best shows the line → place it
async function autoPick(p, root, lineId) {
  const sb = await build(p, root);
  const l = sb.lines.find((x) => x.id === lineId);
  if (!l) throw new Error(`Line ${lineId} not found.`);
  const used = new Set(sb.lines.flatMap((x) => x.pics.map((y) => y.src)).filter(Boolean));
  const strat = pictureplan.strategyOf(p);
  const film = (() => { try { return readFilm(root); } catch (_) { return {}; } })();
  // 1) the whole-script pool: pictures of this line's subjects (already downloaded)
  const pool = pictureplan.poolFor(root, l.id);
  const fromPool = (list) => list.filter((f) => !used.has(f.file)).map((f) => ({ source: 'pool', id: f.file, title: f.title, desc: `${f.subject} (from the whole-script pool)` }));
  let cands = strat === 'line' ? [] : fromPool(pool.mine);
  // 2) a search for this line (line-by-line and both; for whole-script only when its pool has nothing)
  let queries = [];
  if (strat !== 'script' || !cands.length) {
    queries = l.search ? [l.search] : [];
    if (!queries.length) {
      const j = await llm.completeJson(`A documentary titled "${p.title}" needs a picture for this narration line:
"${l.text}"
Give 2 short image search queries in English for Wikimedia Commons (names, places, objects, years; a map or diagram for ideas).
Reply as JSON: {"queries": ["...", "..."]}`, 'You are a picture researcher. Reply with JSON only.', null, null, p.id).catch(() => null);
      queries = ((j && j.queries) || []).filter(Boolean).slice(0, 2);
    }
    if (!queries.length) queries = [String(l.text).split(/\s+/).slice(0, 6).join(' ')];
    const aspect = film.aspect === '9:16' ? 'tall' : '';
    for (const q of queries) {
      const found = (await search(q, { aspect })).filter((c) => { const have = c.source === 'commons' && research.alreadyDownloaded(root, c.id); return !(have && used.has(have)); });
      if (found.length) { cands.push(...found.slice(0, 8)); break; }
    }
  }
  // 3) nothing at all: any unused picture from the rest of the pool (same film, so at least on topic)
  if (!cands.length) cands = fromPool(pool.other);
  if (!cands.length) throw new Error(`No free pictures found${queries.length ? ` for "${queries.join('" / "')}"` : ''}. Try Replace with your own search words, the Pool, or upload one.`);
  cands = cands.slice(0, 12);
  let pick = 0;
  if (cands.length > 1) {
    const j = await llm.completeJson(`Pick the picture that best SHOWS this documentary narration line (the specific person, place, object, event or idea).
Line: "${l.text}"
Film: "${p.title}"
Candidates:
${cands.map((c, i) => `${i}. ${c.title}${c.desc ? ` — ${String(c.desc).slice(0, 160)}` : ''}${c.w ? ` [${c.w}x${c.h}]` : ''}`).join('\n')}
Prefer landscape, large, real photos/maps over logos or text. Reply as JSON: {"pick": 0, "why": "short"}`, 'You are a documentary picture editor. Reply with JSON only.', null, null, p.id).catch(() => null);
    if (j && Number.isInteger(+j.pick) && cands[+j.pick]) pick = +j.pick;
  }
  const c = cands[pick];
  const file = c.source === 'pool' ? c.id : await fetchPick(root, c.source, c.id);
  // replace the picture that belongs to this line (entered on it), else add one for the line
  const own = l.pics.find((x) => x.own && x.ref !== 'bg' && x.type !== 'map');
  const res = place(p, root, { line: l.id, sceneIdx: l.sceneIdx, ref: own ? own.ref : null, src: file });
  return { ...res, file, title: c.title, license: c.license, query: queries[0] || '', from: c.source === 'pool' ? 'pool' : 'search' };
}

// ---------------------------------------------------------------- filling the gaps (automatic, before rendering)
// Lines the viewer would watch without a picture: nothing but text/notes/documents on screen, or the same picture
// for too long (over ~12 s in a long film, ~6 s in a Short). Each gets a picture of its own (autoPick: the whole-
// script pool first, then a search of every picture service, the AI choosing the best match).
function gapLines(lines, film) {
  const stale = film && film.aspect === '9:16' ? 6 : 12;
  const out = [];
  let lastChange = 0, prev = '';
  for (const l of lines) {
    const vis = l.pics.filter((x) => (x.src && x.exists !== false) || x.type === 'map');
    const key = vis.map((x) => x.src || `map${x.ref}`).sort().join('|');
    if (vis.some((x) => x.own) || key !== prev) lastChange = l.at;
    prev = key;
    const why = !vis.length ? 'no picture' : l.at + l.dur - lastChange > stale + 0.5 ? `same picture for ${Math.round(l.at + l.dur - lastChange)} s` : null;
    if (why) { out.push({ id: l.id, why }); lastChange = l.at; } // it gets its own picture, so the clock restarts here
  }
  return out;
}
async function fillGaps(p, root, { max = 40, onProgress = () => {} } = {}) {
  const sb = await build(p, root);
  if (!sb.ready) return { gaps: 0, filled: 0, failed: 0 };
  let film = {}; try { film = readFilm(root); } catch (_) { /* */ }
  const gaps = gapLines(sb.lines, film).slice(0, max);
  let filled = 0, failed = 0;
  for (const [k, g] of gaps.entries()) {
    onProgress(k, gaps.length, g);
    try { await autoPick(p, root, g.id); filled++; } catch (_) { failed++; }
  }
  if (gaps.length) store.addEvent(p.id, 'system', `Pictures: ${gaps.length} line${gaps.length > 1 ? 's' : ''} had no picture or the same one for too long; ${filled} got a picture of their own${failed ? `, ${failed} found nothing (a broader picture stays)` : ''}.`);
  return { gaps: gaps.length, filled, failed };
}

module.exports = { build, place, search, fetchPick, autoPick, signature, approved, confirmOn, gapLines, fillGaps };
