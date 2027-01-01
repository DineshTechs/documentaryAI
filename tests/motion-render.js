'use strict';
// Step 5: scene files, joining without re-encoding, the soundtrack added, only changed scenes drawn again,
// preview stills, temporary files cleaned.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ff = require('../src/renderer/ffmpeg');
const R = require('../src/motion/render');

let bad = 0;
const assert = (ok, msg) => { console.log(`${ok ? '✓' : '✗'} ${msg}`); if (!ok) bad++; };

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mrender-'));
  const plan = {
    format: 'short', theme: 'classic',
    scenes: [
      { template: 'hook', duration: 2.0, data: { headline: 'Aapka ₹100 chhota ho raha hai.', visual: { type: 'note', value: '100', value_after: '50' }, bg: 'y' } },
      { template: 'quantity', duration: 2.5, data: { icon: 'chai', from: 10, to: 4, unit: 'chai', chip_before: 'AAJ', chip_after: '12 SAAL BAAD', bg: 'paper' } },
      { template: 'closing', duration: 2.0, data: { takeaway: 'Mehngai se tez badhao.', cta: 'Follow karo', bg: 'y' } },
    ],
  };
  // a 6.5 s soundtrack (a tone) in place of the real mix
  const snd = path.join(root, 'snd.m4a');
  await ff.run(['-f', 'lavfi', '-i', 'sine=f=440:d=6.5', '-c:a', 'aac', '-b:a', '128k', snd]);

  const t0 = Date.now();
  const steps = [];
  const r1 = await R.renderFilm(root, plan, { soundtrack: snd, onProgress: (p, s) => steps.push(s) });
  const secs = (Date.now() - t0) / 1000;
  assert(fs.existsSync(r1.file) && r1.scenes_drawn === 3, `film rendered: 3 scenes drawn in ${secs.toFixed(1)} s for 6.5 s of film`);
  assert(Math.abs(r1.seconds - 6.5) < 0.15, `film length matches the scenes (${r1.seconds.toFixed(2)} s)`);
  const info = await ff.run(['-i', r1.file, '-f', 'null', '-']).catch((e) => String(e));
  assert(/Video: h264/.test(info) && /Audio: aac/.test(info) && /1080x1920/.test(info), 'H.264 1080×1920 with AAC audio');
  assert(steps.some((s) => /scene 3\/3/.test(s)), 'progress reported per scene');

  // change one scene: only that scene (and the next, whose wipe shows it) is drawn again
  plan.scenes[2].data.takeaway = 'Sirf bachana kaafi nahi.';
  const r2 = await R.renderFilm(root, plan, { soundtrack: snd });
  assert(r2.scenes_drawn === 1 && r2.scenes_reused === 2, `after editing the last scene: ${r2.scenes_drawn} drawn, ${r2.scenes_reused} reused`);
  plan.scenes[0].data.headline = 'Note wahi, chai aadhi.';
  const r3 = await R.renderFilm(root, plan, { soundtrack: snd });
  assert(r3.scenes_drawn === 2, `after editing the first scene: ${r3.scenes_drawn} drawn (it and the scene whose wipe starts from it)`);

  const scenesDir = path.join(root, 'out', '.motion', 'scenes');
  const left = fs.readdirSync(scenesDir);
  assert(left.length === 3 && !left.some((f) => /\.part/.test(f)), `old scene files and temporary files removed (${left.length} left)`);

  // a scene that fails leaves no half-written file behind
  const broken = { ...plan, scenes: [{ template: 'hook', duration: 1, data: null }] };
  let failed = false;
  try { await R.renderFilm(root, broken, {}); } catch (_) { failed = true; }
  const after = fs.readdirSync(scenesDir);
  assert(!after.some((f) => /\.part/.test(f)), `a failed scene leaves no temporary file (${failed ? 'failed as expected' : 'rendered anyway'})`);

  const st = await R.stills(root, plan);
  assert(st.files.length === 3 && fs.statSync(st.sheet).size > 10000, 'preview stills and a contact sheet made');
  fs.copyFileSync(st.sheet, path.join(__dirname, '..', 'data', 'motion-test', 'render-sheet.jpg'));
  fs.copyFileSync(r3.file, path.join(__dirname, '..', 'data', 'motion-test', 'render-test.mp4'));

  fs.rmSync(root, { recursive: true, force: true });
  console.log(bad ? `\n${bad} FAILED` : '\nMOTION RENDER OK');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
