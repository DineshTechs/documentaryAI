'use strict';
// Background motion render jobs: queued, run one at a time, progress kept in the database, a job cut off by a
// restart is taken again and continues from the scenes already drawn, stopping works.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mjobs-'));
Object.assign(process.env, { DATA_DIR: tmp, TELEGRAM_DISABLED: '1', MONGODB_URI: '' });
const store = require('../src/store');
const jobs = require('../src/motion/jobs');
const R = require('../src/motion/render');

let bad = 0;
const assert = (ok, msg) => { console.log(`${ok ? '✓' : '✗'} ${msg}`); if (!ok) bad++; };
const plan = (txt) => ({ format: 'short', theme: 'ocean', scenes: [
  { template: 'fact_card', duration: 1.5, data: { fact: txt, bg: 'paper' } },
  { template: 'closing', duration: 1.5, data: { takeaway: 'Follow karo.', bg: 'y' } },
  { template: 'list', duration: 1.5, data: { title: 'Teen baatein', items: ['Ek', 'Do', 'Teen'], bg: 'paper' } },
] });

(async () => {
  await store.init();
  const root = path.join(tmp, 'film');
  fs.mkdirSync(root, { recursive: true });
  const pf = path.join(root, 'plan.json');
  fs.writeFileSync(pf, JSON.stringify(plan('Mehngai har saal badhti hai.')));

  const a = jobs.add({ root, plan_file: pf });
  const dup = jobs.add({ root, plan_file: pf });
  assert(dup.id === a.id, 'the same film is not queued twice');
  const b = jobs.add({ root, plan_file: pf, kind: 'stills' });
  const seen = new Set();
  const iv = setInterval(() => { const run = jobs.all().filter((j) => j.state === 'running').length; seen.add(run); }, 50);
  const ra = await jobs.wait(a.id), rb = await jobs.wait(b.id);
  clearInterval(iv);
  assert(ra.state === 'done' && fs.existsSync(path.join(root, 'out', 'final.mp4')), `render job done (${ra.result.scenes_drawn} scenes drawn, ${ra.result.render_s} s)`);
  assert(rb.state === 'done' && rb.result.stills.length === 3, 'stills job done (3 pictures + sheet)');
  assert(!seen.has(2), 'never two jobs running at once');
  assert(ra.progress === 1 && ra.step === 'finished', 'progress saved');
  assert(!JSON.stringify(store.getSetting('motion_jobs')).includes('"file"'), 'no absolute file paths stored in the result');

  // a restart in the middle: the job is "running" in the database but nothing updates it
  const p2 = plan('Ek nayi baat.');
  fs.writeFileSync(pf, JSON.stringify(p2));
  await R.renderScene(root, p2, 0); // scene 1 was finished before the restart
  const list = store.getSetting('motion_jobs');
  const cut = { id: 'mjcut', kind: 'render', root, plan_file: pf, out: 'out/final.mp4', state: 'running', progress: 0.33, step: 'scene 1/3', updated_at: Date.now() - 120000 };
  store.setSetting('motion_jobs', [...list, cut]);
  jobs.kick();
  const rc = await jobs.wait('mjcut');
  assert(rc.state === 'done' && rc.result.scenes_reused === 2 && rc.result.scenes_drawn === 1, `cut-off job (scene 1 drawn before the restart, scene 3 unchanged) taken again and continued (${rc.result.scenes_reused} reused, ${rc.result.scenes_drawn} drawn)`);

  // stopping
  fs.writeFileSync(pf, JSON.stringify(plan('Teesri baar.')));
  const d = jobs.add({ root, plan_file: pf });
  await new Promise((r) => setTimeout(r, 300));
  jobs.stop(d.id);
  const rd = await jobs.wait(d.id);
  assert(rd.state === 'stopped' || rd.state === 'done', `stop asked: ${rd.state}`);
  const parts = fs.readdirSync(path.join(root, 'out', '.motion', 'scenes')).filter((f) => /\.part/.test(f));
  assert(!parts.length, 'no temporary files left after stopping');

  await store.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(bad ? `\n${bad} FAILED` : '\nMOTION JOBS OK');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
