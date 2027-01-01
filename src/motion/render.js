'use strict';
// Rendering a motion film: one MP4 per scene (same encoder settings for all, written to a temporary name and
// renamed when complete), joined with ffmpeg's concat demuxer without re-encoding (-c copy), then the soundtrack is
// added. Each scene file is named by a hash of everything that shapes its pictures (template, data, duration,
// theme, size, and the previous scene for the wipe), so after an edit only the changed scenes are drawn again.
// Frames are drawn with @napi-rs/canvas and piped to ffmpeg as raw RGBA, waiting when ffmpeg's input is full;
// no image is stored per frame.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createCanvas } = require('@napi-rs/canvas');
const ff = require('../renderer/ffmpeg');
const { registerMotionFonts } = require('./fonts');
const { drawScene } = require('./templates');
const { theme: themeOf, SIZES } = require('./layout');

const VERSION = 'm1'; // bump when templates change in a way that should redraw old scenes
const FPS = 30;
// the setting that tested fastest on the hosting (tools/motion-servertest.js): ultrafast, 2 threads
const ENC = () => ({ preset: process.env.MOTION_PRESET || 'ultrafast', crf: String(process.env.MOTION_CRF || 20), threads: String(process.env.MOTION_THREADS || 2) });

const dirOf = (root) => path.join(root, 'out', '.motion');
const sizeOf = (plan) => SIZES[plan.format === 'long' ? '16:9' : '9:16'];
const themeFor = (plan) => themeOf(plan.theme_custom || plan.theme || 'classic');
function sceneHash(plan, i) {
  const s = plan.scenes[i], prev = i ? plan.scenes[i - 1] : null;
  const pick = (x) => x && { template: x.template, data: x.data, duration: x.duration };
  const enc = ENC();
  return crypto.createHash('sha1').update(JSON.stringify([VERSION, sizeOf(plan), themeFor(plan), pick(s), pick(prev), enc.preset, enc.crf])).digest('hex').slice(0, 12);
}
const sceneFile = (root, plan, i) => path.join(dirOf(root), 'scenes', `s${i + 1}_${sceneHash(plan, i)}.mp4`);

// one scene → its MP4 (skipped if a file for exactly this scene exists)
async function renderScene(root, plan, i, { onProgress } = {}) {
  registerMotionFonts();
  const out = sceneFile(root, plan, i);
  if (fs.existsSync(out)) return { file: out, cached: true };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const { W, H } = sizeOf(plan), th = themeFor(plan), enc = ENC();
  const scene = plan.scenes[i], prev = i ? plan.scenes[i - 1] : null;
  const frames = Math.max(1, Math.round(scene.duration * FPS));
  const tmp = `${out}.part.mp4`;
  const args = ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', enc.preset, '-crf', enc.crf, '-pix_fmt', 'yuv420p', '-g', String(FPS * 2), '-bf', '0',
    '-threads', enc.threads, '-video_track_timescale', '15360', '-movflags', '+faststart', '-an', tmp];
  const p = ff.spawnSafe(ff.ffmpegPath(), args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = ''; p.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-10000); });
  let closed = false, wake = null;
  const done = new Promise((res) => p.on('close', (code) => { closed = true; if (wake) wake(); res(code); }));
  let broken = null; p.stdin.on('error', (e) => { broken = e; });
  const canvas = createCanvas(W, H), c = canvas.getContext('2d');
  for (let f = 0; f < frames && !broken; f++) {
    drawScene(c, scene, f / FPS, th, prev);
    const buf = Buffer.from(canvas.data()); // a copy: the canvas is drawn again while ffmpeg reads this one
    if (!p.stdin.write(buf) && !closed) await new Promise((r) => { wake = r; p.stdin.once('drain', r); }).then(() => { wake = null; p.stdin.removeAllListeners('drain'); });
    if (onProgress && f % 15 === 0) onProgress(f / frames);
  }
  p.stdin.end();
  const code = await done;
  if (code !== 0 || broken) { try { fs.unlinkSync(tmp); } catch (_) {} throw new Error(`Scene ${i + 1} render failed: ${(broken && broken.message) || err.slice(-600)}`); }
  fs.renameSync(tmp, out);
  return { file: out, cached: false };
}

// preview stills of every scene (at 80% of the scene, when nearly everything is on screen), plus a contact sheet
async function stills(root, plan, { width = 540 } = {}) {
  registerMotionFonts();
  const { W, H } = sizeOf(plan), th = themeFor(plan);
  const dir = path.join(dirOf(root), 'stills');
  fs.mkdirSync(dir, { recursive: true });
  const k = width / W, tw = Math.round(W * k), thh = Math.round(H * k);
  const big = createCanvas(W, H), bc = big.getContext('2d');
  const files = [];
  const cols = Math.min(plan.scenes.length, plan.format === 'long' ? 3 : 5), rows = Math.ceil(plan.scenes.length / cols);
  const sheet = createCanvas(tw * cols, thh * rows), sc = sheet.getContext('2d');
  sc.fillStyle = '#111'; sc.fillRect(0, 0, sheet.width, sheet.height);
  for (const [i, s] of plan.scenes.entries()) {
    drawScene(bc, s, Math.max(0.6, (s.duration || 5) - 0.25), th, null); // the last moment: everything on screen
    const small = createCanvas(tw, thh), smc = small.getContext('2d');
    smc.drawImage(big, 0, 0, tw, thh);
    const f = path.join(dir, `s${i + 1}.jpg`);
    fs.writeFileSync(f, small.toBuffer('image/jpeg', 86));
    files.push(f);
    sc.drawImage(big, (i % cols) * tw, Math.floor(i / cols) * thh, tw, thh);
    sc.fillStyle = 'rgba(0,0,0,.6)'; sc.fillRect((i % cols) * tw, Math.floor(i / cols) * thh, 44, 30);
    sc.fillStyle = '#fff'; sc.font = '700 20px Poppins'; sc.fillText(String(i + 1), (i % cols) * tw + 12, Math.floor(i / cols) * thh + 22);
  }
  const sheetF = path.join(dir, 'sheet.jpg');
  fs.writeFileSync(sheetF, sheet.toBuffer('image/jpeg', 86));
  return { files, sheet: sheetF };
}

// all scenes → the film: scene MP4s joined without re-encoding, then the soundtrack (and subtitles next to it)
async function renderFilm(root, plan, { soundtrack, outRel = 'out/final.mp4', onProgress = () => {}, shouldStop = () => false } = {}) {
  const t0 = Date.now();
  const files = [];
  let drawn = 0;
  for (let i = 0; i < plan.scenes.length; i++) {
    if (shouldStop()) throw Object.assign(new Error('Stopped'), { stopped: true });
    const r = await renderScene(root, plan, i, { onProgress: (p) => onProgress((i + p) / plan.scenes.length, `scene ${i + 1}/${plan.scenes.length}`) });
    if (!r.cached) drawn++;
    files.push(r.file);
    onProgress((i + 1) / plan.scenes.length, `scene ${i + 1}/${plan.scenes.length}${r.cached ? ' (unchanged)' : ''}`);
  }
  const dir = dirOf(root);
  const list = path.join(dir, 'concat.txt');
  fs.writeFileSync(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
  const joined = path.join(dir, 'video.part.mp4');
  await ff.run(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', joined]);
  const out = path.join(root, outRel), tmp = `${out}.part.mp4`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (soundtrack && fs.existsSync(soundtrack)) await ff.run(['-i', joined, '-i', soundtrack, '-map', '0:v', '-map', '1:a', '-c', 'copy', '-shortest', '-movflags', '+faststart', tmp]);
  else fs.copyFileSync(joined, tmp);
  fs.renameSync(tmp, out);
  try { fs.unlinkSync(joined); } catch (_) {}
  cleanup(root, plan);
  return { file: out, rel: outRel, seconds: await ff.duration(out).catch(() => 0), scenes_drawn: drawn, scenes_reused: plan.scenes.length - drawn, render_s: +((Date.now() - t0) / 1000).toFixed(1) };
}

// remove scene files that no longer belong to the film, and unfinished temporary files
function cleanup(root, plan) {
  const keep = new Set(plan.scenes.map((_, i) => path.basename(sceneFile(root, plan, i))));
  const dir = path.join(dirOf(root), 'scenes');
  let n = 0;
  for (const f of (fs.existsSync(dir) ? fs.readdirSync(dir) : [])) if (!keep.has(f)) { try { fs.unlinkSync(path.join(dir, f)); n++; } catch (_) {} }
  for (const d of [dirOf(root), path.join(root, 'out')]) for (const f of (fs.existsSync(d) ? fs.readdirSync(d) : [])) if (/\.part(\.\w+)?$/.test(f)) { try { fs.unlinkSync(path.join(d, f)); n++; } catch (_) {} }
  return n;
}

module.exports = { renderScene, renderFilm, stills, cleanup, sceneHash, sceneFile, FPS, VERSION };
