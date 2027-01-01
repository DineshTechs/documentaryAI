#!/usr/bin/env node
'use strict';
// Motion graphics, step 4 on the server: voice the plan from tools/motion-plan.js with your real narration voice
// (AI Awaaz first, then your backups), time the scenes from the voice, and build the soundtrack (music, effects,
// -14 LUFS). Writes data/motion-test/voice-test.m4a and .srt. A temporary film is used and removed afterwards.
//   node tools/motion-voice.js [data/motion-test/plan.json]
const fs = require('fs');
const path = require('path');
require('../src/config');
const store = require('../src/store');

(async () => {
  const planFile = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data', 'motion-test', 'plan.json'));
  if (!fs.existsSync(planFile)) throw new Error(`${planFile} not found: run tools/motion-plan.js first`);
  await store.init();
  const agent = require('../src/agent');
  const audio = require('../src/motion/audio');
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  const p = store.addProject({ title: `[motion voice test] ${plan.title}`.slice(0, 120), slug: `motion-voice-test-${Date.now()}`, language: plan.language || 'Hinglish', aspect: plan.format === 'long' ? '16:9' : '9:16', status: 'idle', stage: 'voice' });
  const root = agent.projectRoot(p);
  const outDir = path.dirname(planFile);
  try {
    const t0 = Date.now();
    await audio.voiceScenes(p, plan);
    const tv = (Date.now() - t0) / 1000;
    const events = store.getEvents(p.id).filter((e) => /voice|Switched|failed/i.test(e.text)).map((e) => e.text);
    const t1 = Date.now();
    const snd = await audio.soundtrack(root, plan, { seed: Math.floor(Math.random() * 1000), outFile: path.join(outDir, 'voice-test.m4a') });
    fs.writeFileSync(path.join(outDir, 'voice-test.srt'), audio.subtitles(plan));
    fs.writeFileSync(path.join(outDir, 'plan-timed.json'), JSON.stringify(plan, null, 2));
    console.log(`\nVoice: ${tv.toFixed(0)} s · soundtrack: ${((Date.now() - t1) / 1000).toFixed(1)} s`);
    plan.scenes.forEach((s, i) => console.log(`${String(i + 1).padStart(2)}. ${s.template.padEnd(12)} voice ${s.voice_s.toFixed(2)} s → scene ${s.duration.toFixed(2)} s   ${String(s.voice || s.narration).slice(0, 70)}`));
    console.log(`\nVoice takes: ${plan.voice_takes.takes} recording(s); scenes cut from them: ${plan.scenes.length - plan.voice_takes.single}; voiced one by one: ${plan.voice_takes.single}`);
    console.log(`\nTotal: ${snd.seconds.toFixed(1)} s · loudness ${snd.lufs} LUFS (target -14) · true peak ${snd.true_peak} dBTP (must be below -1) · ${snd.cues} sound cues`);
    if (events.length) console.log(`Voice log:\n  - ${events.slice(-6).join('\n  - ')}`);
    console.log(`\nListen: ${path.join(outDir, 'voice-test.m4a')}\nSubtitles: ${path.join(outDir, 'voice-test.srt')}`);
  } finally {
    try { store.deleteProject(p.id); } catch (_) {}
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  }
  process.exit(0);
})().catch((e) => { console.error(`\nFailed: ${e.message}`); process.exit(1); });
