'use strict';
// Background render jobs for motion films: one at a time (sharing the render slot with documentary renders),
// progress saved in the database (setting "motion_jobs"), picked up again after a restart. Because every scene
// is its own finished file, a job that was cut off continues from the first scene not yet drawn.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');
const R = require('./render');

const KEY = 'motion_jobs';
const STALE = 90000; // a "running" job not updated for this long was cut off (restart, crash) and is taken again
const lockFile = () => path.join(config.DATA_DIR, 'motion-jobs.lock');
let current = null, timer = null, stopAsked = new Set();

const all = () => store.getSetting(KEY, []) || [];
const get = (id) => all().find((j) => j.id === id) || null;
function save(id, patch) {
  const list = all().map((j) => (j.id === id ? { ...j, ...patch, updated_at: Date.now() } : j));
  store.setSetting(KEY, list);
  return list.find((j) => j.id === id);
}

function haveLock() { // one process only (cPanel can run several)
  try { const cur = JSON.parse(fs.readFileSync(lockFile(), 'utf8')); if (cur.pid !== process.pid && Date.now() - cur.t < 150000) return false; } catch (_) { /* free */ }
  try { fs.writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, t: Date.now() })); } catch (_) { /* */ }
  return true;
}

// kind: 'render' (the film) or 'stills' (preview pictures of every scene). root: the film's folder.
// plan_file: the timed plan (scenes with durations). soundtrack: the mixed audio file.
function add({ kind = 'render', root, plan_file, soundtrack = null, out = 'out/final.mp4', label = '', pid = null }) {
  if (!root || !plan_file) throw new Error('root and plan_file are needed');
  const same = all().find((j) => j.root === root && j.kind === kind && /^(queued|running)$/.test(j.state));
  if (same) return same; // already waiting or running for this film
  const job = { id: `mj${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, kind, root, plan_file, soundtrack, out, label, pid, state: 'queued', progress: 0, step: 'waiting', created_at: Date.now(), updated_at: Date.now() };
  const list = [...all(), job].slice(-30); // keep the last 30
  store.setSetting(KEY, list);
  kick();
  return job;
}

function stop(id) {
  const j = get(id);
  if (!j) return null;
  if (j.state === 'queued') return save(id, { state: 'stopped', step: 'stopped before it started' });
  if (j.state === 'running') stopAsked.add(id);
  return j;
}

function next() {
  const now = Date.now();
  return all().find((j) => j.state === 'running' && now - (j.updated_at || 0) > STALE) || all().find((j) => j.state === 'queued') || null;
}

async function run(job) {
  const agent = require('../agent');
  current = job.id;
  const resumed = job.state === 'running';
  save(job.id, { state: 'running', step: resumed ? 'continuing after a restart' : 'starting', started_at: job.started_at || Date.now(), owner: process.pid });
  let last = 0;
  const beat = setInterval(() => save(job.id, {}), 30000); // keeps the job marked alive during long steps
  try {
    const result = await agent.withRenderSlot(async () => {
      const plan = JSON.parse(fs.readFileSync(job.plan_file, 'utf8'));
      if (job.kind === 'stills') {
        const st = await R.stills(job.root, plan);
        return { stills: st.files.map((f) => path.relative(job.root, f)), sheet: path.relative(job.root, st.sheet) };
      }
      return R.renderFilm(job.root, plan, {
        soundtrack: job.soundtrack, outRel: job.out,
        shouldStop: () => stopAsked.has(job.id),
        onProgress: (p, step) => { if (Date.now() - last > 2000 || p >= 1) { last = Date.now(); save(job.id, { progress: +p.toFixed(3), step }); } },
      });
    });
    save(job.id, { state: 'done', progress: 1, step: 'finished', finished_at: Date.now(), result: { ...result, file: undefined } });
  } catch (e) {
    const stopped = e && e.stopped;
    save(job.id, { state: stopped ? 'stopped' : 'error', step: stopped ? 'stopped' : 'failed', error: stopped ? null : String((e && e.message) || e).slice(0, 500), finished_at: Date.now() });
    try { R.cleanup(job.root, JSON.parse(fs.readFileSync(job.plan_file, 'utf8'))); } catch (_) { /* */ }
  } finally {
    clearInterval(beat);
    if (job.pid) { try { require('./film').onJobDone(get(job.id)); } catch (_) { /* the film is marked on the next look */ } }
    stopAsked.delete(job.id);
    current = null;
  }
}

function kick() {
  if (!haveLock() || current) return; // the lock is refreshed while a job runs, so no other process starts one
  const j = next();
  if (j) run(j).catch(() => {}).finally(() => setImmediate(kick));
}

function start() {
  if (timer) return;
  timer = setInterval(kick, 5000);
  timer.unref();
  setTimeout(kick, 3000).unref();
}

const busy = () => !!current || all().some((j) => /^(queued|running)$/.test(j.state));
const wait = (id, ms = 600000) => new Promise((res, rej) => {
  const t0 = Date.now();
  const iv = setInterval(() => { const j = get(id); if (j && /^(done|error|stopped)$/.test(j.state)) { clearInterval(iv); res(j); } else if (Date.now() - t0 > ms) { clearInterval(iv); rej(new Error('timeout')); } }, 200);
});

module.exports = { add, get, all, stop, start, kick, busy, wait, _next: next };
