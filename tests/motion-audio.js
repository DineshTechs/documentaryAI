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
  // a fake voice: a voice-like tone, 0.42 s per word, with a 0.5 s pause between paragraphs (like a real voice
  // pauses between sentences)
  const msound = require('../src/motion/sound');
  tts.synthesize = async (text, out) => {
    said.push(text);
    const paras = String(text).split(/\n\n/);
    const segs = [];
    for (const [k, para] of paras.entries()) {
      const secs = Math.max(0.8, para.split(/\s+/).length * 0.42), n = Math.round(48000 * secs);
      const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin(2 * Math.PI * 180 * i / 48000) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 5 * i / 48000));
      segs.push(x); if (k < paras.length - 1) segs.push(new Float32Array(Math.round(48000 * 0.5)));
    }
    const all = new Float32Array(segs.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of segs) { all.set(x, o); o += x.length; }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const wav = out + '.wav'; msound.writeMono(wav, all);
    await ff.run(['-i', wav, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', out]); fs.unlinkSync(wav);
    return { ok: true, seconds: all.length / 48000 };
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
  assert(said.length === 1 && said[0].startsWith('आपका') && said[0].split('\n\n').length === 3, `all 3 scenes voiced in ONE take, Devanagari text (${said.length} request)`);
  assert(plan.voice_takes.single === 0, `the take was cut at the pauses into 3 scenes (${JSON.stringify(plan.voice_takes)})`);
  assert(/100 रुपये/.test(audio.speakable('₹100 ka note')) && /6 प्रतिशत/.test(audio.speakable('6% mehngai')), 'symbols said as words: ' + audio.speakable('₹100 aur 6%'));
  const v = plan.scenes.map((s) => s.voice_s), d = plan.scenes.map((s) => s.duration);
  assert(plan.scenes.every((s) => Math.abs(s.duration - Math.max(2.5, s.voice_s + 0.6)) < 0.01), `scene = voice + 0.6 s (${v.join(', ')} → ${d.join(', ')})`);
  const words = plan.scenes.map((s) => s.voice.split(/\s+/).length * 0.42);
  assert(plan.scenes.every((s, i) => Math.abs(s.voice_s - words[i]) < 0.45), `each cut part is as long as its scene's words (${v.join(', ')} vs ${words.map((x) => x.toFixed(2)).join(', ')})`);
  assert(plan.scenes[1].start === plan.scenes[0].duration, 'scenes follow each other');
  const snd = await audio.soundtrack(agent.projectRoot(p), plan, { seed: 3 });
  console.log('   ', snd);
  assert(Math.abs(snd.lufs + 14) <= 1, `loudness ${snd.lufs} LUFS ≈ -14`);
  assert(snd.true_peak < -1, `true peak ${snd.true_peak} dBTP < -1`);
  assert(Math.abs((await ff.duration(snd.file)) - plan.total) < 0.15, 'soundtrack as long as the film');
  const srt = audio.subtitles(plan);
  assert(/Aapka sau ka note/.test(srt) && !/आपका/.test(srt), 'subtitles in Hinglish (Roman)');
  fs.copyFileSync(snd.file, '/tmp/motion_audio_test.m4a');
  // a voice that doesn't pause between scenes: the take can't be cut, so those scenes are voiced one by one
  const orig = tts.synthesize; let n2 = 0;
  tts.synthesize = async (text, out) => { n2++; return orig(String(text).replace(/\n\n/g, ' '), out); };
  const plan2 = JSON.parse(JSON.stringify({ ...plan, scenes: plan.scenes.map((x) => ({ ...x, voice: x.voice + ' और' })) }));
  await audio.voiceScenes(p, plan2);
  assert(plan2.voice_takes.single === 3 && n2 === 4, `no pauses → one take + 3 single scenes (${JSON.stringify(plan2.voice_takes)}, ${n2} requests)`);
  console.log('MOTION AUDIO OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
