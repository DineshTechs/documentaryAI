#!/usr/bin/env node
'use strict';
// Motion graphics, step 3 on the server: ask the AI (your priority list in Settings) for a film plan and check it.
//   node tools/motion-plan.js "Mehngai aapke ₹100 ko kaise chhota karti hai" --category money --format short
//   options: --category money|facts|history|news  --language Hinglish|Hindi|English  --format short|long  --tone "…"
// Prints the scenes, the flags and the AI log; saves the plan to data/motion-test/plan.json.
const fs = require('fs');
const path = require('path');
require('../src/config');
const store = require('../src/store');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const topic = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));

(async () => {
  if (!topic) { console.log('Usage: node tools/motion-plan.js "topic" [--category money] [--format short] [--language Hinglish]'); process.exit(1); }
  await store.init();
  const { makePlan, checkSources } = require('../src/motion/script');
  const t0 = Date.now();
  const plan = await makePlan({ topic, category: opt('category', 'money'), format: opt('format', 'short'), language: opt('language', 'Hinglish'), tone: opt('tone', '') }, { onLog: (m) => console.log(`  · ${m}`) });
  const src = await checkSources(plan).catch((e) => ({ checked: 0, dead: [], error: e.message }));
  const out = path.resolve(__dirname, '..', 'data', 'motion-test', 'plan.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(plan, null, 2));
  console.log(`\n${plan.title}  (${plan.language}, ${plan.format}, ${plan.category}, hook: ${plan.hook_style}, theme: ${plan.theme}, by ${plan.made_by}, ${((Date.now() - t0) / 1000).toFixed(0)} s)\n`);
  plan.scenes.forEach((s, i) => {
    console.log(`${String(i + 1).padStart(2)}. ${s.template.padEnd(12)} ${s.narration}`);
    const d = JSON.stringify(s.data); console.log(`    data: ${d.length > 220 ? `${d.slice(0, 220)}…` : d}`);
    if (s.calc && s.calc.length) console.log(`    calc: ${JSON.stringify(s.calc)}`);
    s.sources.forEach((x) => console.log(`    source: ${x.url}${x.dead ? '  (NOT REACHABLE)' : ''}`));
    s.flags.forEach((f) => console.log(`    ⚑ ${f}`));
  });
  console.log(`\nYouTube: ${plan.youtube.title}\nTags: ${plan.youtube.tags.join(', ')}\nSources checked: ${src.checked}, not reachable: ${src.dead.length}\nSaved: ${out}`);
  process.exit(0);
})().catch((e) => { console.error(`\nFailed: ${e.message}`); process.exit(1); });
