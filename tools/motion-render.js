'use strict';
// Step 5 check on the server: renders the film from the last voice test (plan-timed.json + voice-test.m4a) and
// makes preview stills.   node tools/motion-render.js [plan-timed.json] [soundtrack.m4a]
const fs = require('fs');
const path = require('path');
const R = require('../src/motion/render');
const ff = require('../src/renderer/ffmpeg');

const DIR = path.join(__dirname, '..', 'data', 'motion-test');
const planFile = path.resolve(process.argv[2] || path.join(DIR, 'plan-timed.json'));
const snd = path.resolve(process.argv[3] || path.join(DIR, 'voice-test.m4a'));

(async () => {
  if (!fs.existsSync(planFile)) throw new Error(`No timed plan at ${planFile}: run tools/motion-voice.js first`);
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  const root = path.join(DIR, 'render');
  fs.mkdirSync(root, { recursive: true });
  let peak = 0;
  const iv = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 200);
  const t0 = Date.now();
  const st = await R.stills(root, plan);
  console.log(`\nStills: ${st.files.length} pictures in ${((Date.now() - t0) / 1000).toFixed(1)} s → ${st.sheet}`);
  let lastStep = '';
  const r = await R.renderFilm(root, plan, { soundtrack: fs.existsSync(snd) ? snd : null, outRel: 'motion-test.mp4',
    onProgress: (p, s) => { if (s !== lastStep) { lastStep = s; process.stdout.write(`\r  ${Math.round(p * 100)}% ${s}      `); } } });
  clearInterval(iv);
  const out = path.join(DIR, 'motion-test.mp4');
  fs.renameSync(r.file, out);
  const mb = fs.statSync(out).size / 1048576;
  console.log(`\n\nFilm: ${r.seconds.toFixed(1)} s, drawn in ${r.render_s} s (${(r.render_s / r.seconds).toFixed(2)}× real time) · ${r.scenes_drawn} scenes drawn, ${r.scenes_reused} reused · ${mb.toFixed(1)} MB · app memory peak ${Math.round(peak / 1048576)} MB`);
  const info = await ff.run(['-i', out, '-f', 'null', '-']).catch((e) => String(e));
  const v = (info.match(/Video: [^\n]*/) || [''])[0].slice(0, 90), a = (info.match(/Audio: [^\n]*/) || ['no audio'])[0].slice(0, 60);
  console.log(`${v}\n${a}\n\nWatch: ${out}\nRun it again: unchanged scenes are reused (edit a scene in plan-timed.json to see only it redrawn).`);
})().catch((e) => { console.error('\n✗', e.message || e); process.exit(1); });
