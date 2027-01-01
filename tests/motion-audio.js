#!/usr/bin/env node
'use strict';
// Step 4 with a fake voice: scenes are timed from the measured voice (+0.5 s), the soundtrack has music and effects,
// and lands at -14 LUFS with the true peak below -1 dBTP.
const fs = require('fs'), path = require('path'), os = require('os');
Object.assign(process.env, { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ma-')), APP_PASSWORD: 'pw', TELEGRAM_DISABLED: '1' });
const store = require('../src/store'), tts = require('../src/tts'), agent = require('../src/agent'), ff = require('../src/renderer/ffmpeg');
const audio = require('../src/motion/audio');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };
(async () => {
  await store.init();
  store.setSetting('tts', { provider: 'aiawaaz', aiawaaz_key: 'k', aiawaaz_voice: 'v' });
  const said = [];
  // a fake voice: a voice-like tone, 0.42 s per word
  tts.synthesize = async (text, out) => {
    said.push(text);
    const secs = Math.max(0.8, String(text).split(/\s+/).length * 0.42);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await ff.run(['-f', 'lavfi', '-i', `sine=frequency=180:duration=${secs}`, '-af', 'volume=0.6,tremolo=f=5:d=0.8', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', out]);
    return { ok: true, seconds: secs };
  };
  const plan = {
    language: 'Hinglish', format: 'short',
    scenes: [
      { template: 'hook', data: { headline: 'Aapka ₹100 chhota ho raha hai.', visual: { type: 'note', value: '100', value_after: '50' } }, narration: 'Aapka sau ka note chhota ho raha hai.', voice: 'आपका सौ का नोट छोटा हो रहा है।' },
      { template: 'quantity', data: { icon: 'chai', from: 10, to: 5, unit: 'chai' }, narration: 'Aaj das chai, baarah saal baad sirf paanch.', voice: 'आज दस चाय, बारह साल बाद सिर्फ़ पाँच।' },
      { template: 'closing', data: { takeaway: 'Mehngai se tez badhao.', cta: 'Follow karo' }, narration: 'Isliye mehngai se tez badhao.', voice: 'इसलिए महंगाई से तेज़ बढ़ाओ।' },
    ],
  };
  const p = store.addProject({ title: 'Audio test', slug: 'audio-test', language: 'Hinglish', aspect: '9:16' });
  await audio.voiceScenes(p, plan);
  assert(said[0].startsWith('आपका'), 'the voice reads the Devanagari text');
  const v = plan.scenes.map((s) => s.voice_s), d = plan.scenes.map((s) => s.duration);
  assert(plan.scenes.every((s) => Math.abs(s.duration - Math.max(2.5, s.voice_s + 0.6)) < 0.01), `scene = voice + 0.6 s (${v.join(', ')} → ${d.join(', ')})`);
  assert(plan.scenes[1].start === plan.scenes[0].duration, 'scenes follow each other');
  const snd = await audio.soundtrack(agent.projectRoot(p), plan, { seed: 3 });
  console.log('   ', snd);
  assert(Math.abs(snd.lufs + 14) <= 1, `loudness ${snd.lufs} LUFS ≈ -14`);
  assert(snd.true_peak < -1, `true peak ${snd.true_peak} dBTP < -1`);
  assert(Math.abs((await ff.duration(snd.file)) - plan.total) < 0.15, 'soundtrack as long as the film');
  const srt = audio.subtitles(plan);
  assert(/Aapka sau ka note/.test(srt) && !/आपका/.test(srt), 'subtitles in Hinglish (Roman)');
  fs.copyFileSync(snd.file, '/tmp/motion_audio_test.m4a');
  console.log('MOTION AUDIO OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
