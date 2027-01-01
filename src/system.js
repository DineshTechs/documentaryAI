'use strict';
// Settings → System: what the app is using right now (memory, disk, background jobs) and what can be cleaned up.
// Disk is grouped by kind of file, so it is clear what is needed (finished films, pictures, voice) and what is only
// a leftover of the work (draft renders, preview and Telegram copies, render caches, temp files).
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./store');

// what a file in a film's folder is, by its path inside the folder
function kindOf(rel, p) {
  const b = path.basename(rel);
  if (/\.part(\.\w+)?$|\.tmp$|~$/.test(b)) return 'temp';
  if (/^out\/\.sound\/|^out\/\.motion\/|^out\/\.cache\/|^out\/frames?\//.test(rel) || /^\.cache\//.test(rel)) return 'cache';
  if (/\.preview\.mp4$/.test(b)) return 'preview_copy';
  if (/\.telegram\.mp4$/.test(b)) return 'telegram_copy';
  if (/^out\//.test(rel) && /\.(mp4|mov|webm)$/i.test(b)) return p && p.final_video && rel === p.final_video ? 'final' : /draft/i.test(b) ? 'draft' : /short|clip|segment|scene_/i.test(b) ? 'render_part' : 'other_video';
  if (/^out\//.test(rel) && /\.(png|jpe?g)$/i.test(b)) return 'thumbnails';
  if (/^audio\//.test(rel)) return 'voice';
  if (/^(images|uploads|video|clips)\//.test(rel)) return 'pictures';
  return 'other';
}
// which kinds can be deleted without losing anything you need (they are made again when needed)
const SAFE = {
  temp: 'unfinished temporary files',
  cache: 'render caches (sound, frames), made again when needed',
  preview_copy: '720p preview copies of big films, made again on the next preview',
  telegram_copy: 'light copies made for Telegram, made again if you send the film again',
  draft: 'draft renders of films that are finished',
  render_part: 'leftover render pieces of finished films',
};

function walk(dir, fn, rel = '') {
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const d of list) {
    const f = path.join(dir, d.name), r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) walk(f, fn, r);
    else if (d.isFile()) { let st; try { st = fs.statSync(f); } catch (_) { continue; } fn(f, r, st); }
  }
}

let diskCache = null;
function disk(force = false) {
  if (!force && diskCache && Date.now() - diskCache.at < 60000) return diskCache.data;
  const byKind = {}, perFilm = [], cleanable = [];
  const projects = new Map(store.projects().map((p) => [p.slug, p]));
  let other = 0;
  // the films
  let names = [];
  try { names = fs.readdirSync(config.PROJECTS_DIR); } catch (_) { /* none */ }
  for (const slug of names) {
    const root = path.join(config.PROJECTS_DIR, slug), p = projects.get(slug) || null;
    let total = 0;
    const finished = !!(p && p.status === 'done');
    walk(root, (f, rel, st) => {
      const k = kindOf(rel, p);
      byKind[k] = (byKind[k] || 0) + st.size; total += st.size;
      const safe = SAFE[k] && (finished || !['draft', 'render_part'].includes(k)) && (k !== 'temp' || Date.now() - st.mtimeMs > 6 * 3600e3);
      if (safe) cleanable.push({ file: f, kind: k, bytes: st.size, film: p ? p.id : null });
    });
    perFilm.push({ slug, id: p ? p.id : null, title: p ? p.title : '(film deleted: folder left over)', status: p ? p.status : 'orphan', bytes: total });
    if (!p) byKind.orphan_folders = (byKind.orphan_folders || 0) + total;
  }
  // everything else in data/ (fonts, test files, database files, logs)
  walk(config.DATA_DIR, (f, rel, st) => { if (!rel.startsWith('projects/')) { other += st.size; if (/^motion-test\//.test(rel)) { byKind.test_files = (byKind.test_files || 0) + st.size; cleanable.push({ file: f, kind: 'test_files', bytes: st.size }); } } });
  const data = {
    total: Object.values(byKind).reduce((a, b) => a + b, 0) - (byKind.orphan_folders || 0) + other,
    by_kind: byKind, outside_films: other,
    films: perFilm.sort((a, b) => b.bytes - a.bytes).slice(0, 15),
    cleanable: { bytes: cleanable.reduce((a, c) => a + c.bytes, 0), files: cleanable.length, by_kind: cleanable.reduce((o, c) => ((o[c.kind] = (o[c.kind] || 0) + c.bytes), o), {}), what: { ...SAFE, test_files: 'motion graphics test files (data/motion-test)' } },
  };
  diskCache = { at: Date.now(), data, files: cleanable };
  return data;
}

// delete the safe-to-delete files (only the kinds asked for)
function clean(kinds) {
  disk(true);
  const want = new Set(kinds && kinds.length ? kinds : [...Object.keys(SAFE), 'test_files']);
  let bytes = 0, files = 0;
  for (const c of diskCache.files) {
    if (!want.has(c.kind)) continue;
    try { fs.unlinkSync(c.file); bytes += c.bytes; files++; } catch (_) { /* gone */ }
  }
  diskCache = null;
  return { files, bytes };
}

function status() {
  const mu = process.memoryUsage();
  return {
    process: { pid: process.pid, node: process.version, uptime_min: Math.round(process.uptime() / 60), rss_mb: Math.round(mu.rss / 1048576), heap_mb: Math.round(mu.heapUsed / 1048576), external_mb: Math.round(mu.external / 1048576) },
    memory: store.memoryStats(),
    disk: disk(),
    background: [
      'Settings sync with the database: every 15 s (a few small documents)',
      'Telegram bot check: every 20 s (no network call unless its settings changed)',
      'Autopilot and daily summary clocks: every minute (no work unless something is due)',
      'Keep-awake visit: every minute only while a film is being made or uploaded, or an Autopilot film is due within 30 minutes',
    ],
  };
}
module.exports = { status, disk, clean, kindOf, SAFE };
