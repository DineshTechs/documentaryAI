'use strict';
// The hosting (LiteSpeed) refuses to send any file over 500 MB, even in small pieces: it sees the full size in the
// reply. So big films get a lighter copy for the Preview tab (out/preview.mp4, 720p), and downloads go through
// /part, which sends plain slices without telling the hosting how big the whole file is.
const fs = require('fs');
const path = require('path');
const ff = require('./renderer/ffmpeg');

const LIMIT = (+process.env.PREVIEW_LIMIT_MB || 450) * 1024 * 1024; // stay clear of the hosting's 500 MB
const jobs = new Map(); // "root|src" -> { running, pct, error, out }

const previewName = (src) => src.replace(/\.mp4$/i, '') + '.preview.mp4';
function needs(root, src) {
  try { return fs.statSync(path.join(root, src)).size > LIMIT; } catch (_) { return false; }
}
function ready(root, src) {
  const a = path.join(root, src), b = path.join(root, previewName(src));
  try { return fs.statSync(b).mtimeMs >= fs.statSync(a).mtimeMs && fs.statSync(b).size > 1000; } catch (_) { return false; }
}
function status(root, src) {
  return { big: needs(root, src), ready: ready(root, src), preview: previewName(src), job: jobs.get(`${root}|${src}`) || null };
}
function start(root, src) {
  const key = `${root}|${src}`;
  const cur = jobs.get(key);
  if (cur && cur.running) return cur;
  if (ready(root, src)) return { running: false, done: true, out: previewName(src) };
  const job = { running: true, pct: 0, out: previewName(src) };
  jobs.set(key, job);
  (async () => {
    const inp = path.join(root, src), tmp = path.join(root, previewName(src) + '.part.mp4');
    let total = 0;
    try { total = await ff.duration(inp); } catch (_) { /* no progress then */ }
    await ff.run(['-i', inp, '-vf', 'scale=-2:720', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-maxrate', '2500k', '-bufsize', '5000k',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp], {
      onProgress: (s) => { const m = s.match(/time=(\d+):(\d+):([\d.]+)/); if (m && total) job.pct = Math.min(99, Math.round(((+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3])) / total * 100)); },
    });
    fs.renameSync(tmp, path.join(root, previewName(src)));
    Object.assign(job, { running: false, done: true, pct: 100 });
  })().catch((e) => Object.assign(job, { running: false, error: String(e.message).slice(-300) }));
  return job;
}
module.exports = { status, start, needs, previewName, LIMIT };
