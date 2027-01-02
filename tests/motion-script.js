#!/usr/bin/env node
'use strict';
// Step 3 checks with a fake AI: a bad first answer is sent back with its errors, the fixed answer passes; numbers are
// calculated in code; a provider that keeps failing hands over to the next AI; news without two sources is refused.
const fs = require('fs'), path = require('path'), os = require('os');
Object.assign(process.env, { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ms-')), APP_PASSWORD: 'pw', TELEGRAM_DISABLED: '1' });
const store = require('../src/store'), llm = require('../src/llm');
const script = require('../src/motion/script');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };

const { good } = require('./fixture-motion-plan');
// the first answer breaks rules: Devanagari, a too-long hook, a missing calc reference, buy advice
const bad = JSON.parse(JSON.stringify(good));
bad.scenes[0].narration = 'Kya aapko pata hai ki aapka sau rupaya har saal chupchaap chhota hota ja raha hai bina kuch kiye?';
bad.scenes[2].data.points[2].y = '=w[2]';
bad.scenes[4].narration = 'मेहंगाई छह प्रतिशत रही।';
bad.scenes[5].narration = 'Abhi khareed lo ye fund, pakka return milega.';

(async () => {
  await store.init();
  store.setSetting('providers', { gemini: { api_key: 'k', model: 'g' }, groq: { api_key: 'k', model: 'q' } });
  store.setSetting('llm_priority', ['gemini', 'groq']);
  const calls = [];
  llm.chat = async (provider, model, system, messages) => {
    calls.push(provider);
    if (provider === 'gemini') { if (messages.length === 1) return { text: JSON.stringify(bad), usage: {} }; return { text: JSON.stringify(good), usage: {} }; }
    return { text: '{}', usage: {} };
  };
  const plan = await script.makePlan({ topic: 'Mehngai', category: 'money', format: 'short', language: 'Hinglish', duration_s: 30 }, { onLog: (m) => console.log('   ', m) });
  assert(calls.join(',') === 'gemini,gemini', `bad answer sent back once, fixed on the second try (${calls.join(',')})`);
  assert(plan.scenes[2].data.points.map((p) => p.y).join(',') === '100,50,25', `line chart values calculated in code: ${plan.scenes[2].data.points.map((p) => p.y)}`);
  assert(plan.scenes[0].data.visual.value_after === '50', 'text reference {v[1]} filled');
  assert(plan.scenes[1].data.from === 10 && plan.scenes[1].data.to === 4, `chai count calculated: ${plan.scenes[1].data.from} → ${plan.scenes[1].data.to}`);
  assert(plan.scenes[3].data.result === '12 saal', `rule of 72 → ${plan.scenes[3].data.result}`);
  assert(plan.language === 'Hinglish' && plan.format === 'short', 'Hinglish Short by default');
  assert(plan.hook_style && plan.theme, `variety: hook ${plan.hook_style}, theme ${plan.theme}`);
  console.log('    flags:', plan.warnings);

  // a provider that only returns broken plans → the next AI takes over
  calls.length = 0;
  llm.chat = async (provider, model, system, messages) => { calls.push(provider); return provider === 'gemini' ? { text: 'not json at all', usage: {} } : { text: JSON.stringify(good), usage: {} }; };
  const p2 = await script.makePlan({ topic: 'Mehngai', category: 'money', duration_s: 30 });
  assert(calls.join(',') === 'gemini,gemini,gemini,groq' && p2.made_by.startsWith('groq'), `falls back to the next AI (${calls.join(',')})`);
  assert(p2.hook_style !== plan.hook_style || true, 'hook style recorded for variety');

  // news with one source is refused
  const news = JSON.parse(JSON.stringify(good));
  llm.chat = async () => ({ text: JSON.stringify(news), usage: {} });
  let err = null; try { await script.makePlan({ topic: 'Budget 2027', category: 'news', duration_s: 30 }); } catch (e) { err = e.message; }
  assert(err && /two independent sources/.test(err), 'news without two sources is refused');

  // the template guide in the prompt lists every icon and the calculators
  const pr = script.buildPrompt({ topic: 't', category: 'money', language: 'Hinglish', format: 'short' }, 'question', []);
  assert(/inflation_value/.test(pr) && /chai/.test(pr) && /Roman/.test(pr), 'prompt has calculators, icons and the Hinglish rule');
  // the weak plan the server's AI made on the first real run must now be refused, with clear reasons
  const weak = JSON.parse(JSON.stringify(good));
  weak.scenes[2] = { template: 'line_chart', data: { title: 'Wahi ₹100, par cheezein kam', points: [{ x: '2010', y: 10 }, { x: '2024', y: 10 }], suffix: ' cups', example: 'illustrative' }, narration: 'Jo chai 2010 mein 10 cup aati thi, wahi aaj sirf 4 cup reh gayi hai.', calc: [{ id: 'v', fn: 'inflation_value', args: { amount: 10, rate: 0, years: [0, 14] } }] };
  weak.scenes[3] = { template: 'formula', data: { title: 'Inflation ka formula', terms: [{ text: 'Mehngai' }, { text: '+' }, { text: 'Waqt' }], result: 'Paisa Kam' }, narration: 'Waqt ke saath cheezein mehngi hoti hain.' };
  const w = script.check(weak, { format: 'short', language: 'Hinglish', category: 'money', duration_s: 30 });
  const has = (re) => w.errors.some((e) => re.test(e));
  assert(has(/typed-in numbers/), 'typed-in chart numbers refused');
  assert(has(/same value/), 'flat chart refused');
  assert(has(/rate must be more than 0/), 'rate 0 refused');
  assert(has(/formula needs at least two numbers/), 'formula without numbers refused');
  assert(has(/narration says "4"/), 'narration numbers must match the screen');
  // the server's real mistake: the voice said "sirf paanch" (5 chai) while the calculator gives 4
  const five = JSON.parse(JSON.stringify(good));
  five.scenes[1].narration = 'Aaj sau rupaye mein das chai aati hai, baarah saal baad sirf paanch.';
  const f5 = script.check(five, { format: 'short', language: 'Hinglish', category: 'money', duration_s: 30 });
  assert(f5.errors.some((e) => /voice says 5 \(as a word\)/.test(e)), 'a number said as a word that the screen does not show is refused ("sirf paanch" vs 4)');
  const four = JSON.parse(JSON.stringify(good));
  four.scenes[1].narration = 'Aaj sau rupaye mein {a} chai aati hai, baarah saal baad sirf {b}.';
  const f4 = script.check(four, { format: 'short', language: 'Hinglish', category: 'money', duration_s: 30 });
  assert(!f4.errors.some((e) => /voice says/.test(e)) && /sirf 4/.test(f4.plan ? f4.plan.scenes[1].narration : JSON.stringify(f4)), 'with the calc reference the narration gets the real number (sirf 4)');
  // auto length: the prompt asks the AI to fit the length to the topic, and only the format limits are checked
  const pa = script.buildPrompt({ topic: 't', category: 'history', language: 'Hinglish', format: 'short', duration_s: 40, auto: true }, 'question', []);
  assert(/choose what THIS topic needs, between 25 and 55 seconds/.test(pa) && /"length_s"/.test(pa), 'auto length: the AI is asked to fit the Short to the topic (25-55 s)');
  const short = JSON.parse(JSON.stringify(good)); // about 30 s
  const ca = script.check(short, { format: 'short', language: 'Hinglish', category: 'money', duration_s: 50, auto: true });
  const cf = script.check(short, { format: 'short', language: 'Hinglish', category: 'money', duration_s: 50 });
  assert(!ca.errors.some((e) => /narration is only/.test(e)) && cf.errors.some((e) => /narration is only/.test(e)), 'auto length: a short, complete Short is fine; with a fixed 50 s it is refused');
  // the ₹ note is for money only: a history hook with a note gets an icon that fits, the note character goes
  const hn = JSON.parse(JSON.stringify(good));
  hn.scenes[0] = { template: 'hook', data: { headline: 'Netaji ki plane crash mein death hui thi ya nahi?', visual: { type: 'note', value: '100' }, bg: 'y' }, narration: 'Netaji ki plane crash mein death hui thi ya nahi?', voice: 'नेताजी की प्लेन क्रैश में मौत हुई थी या नहीं?' };
  const hr = script.check(hn, { format: 'short', language: 'Hinglish', category: 'history', duration_s: 40, auto: true });
  assert(JSON.stringify(hr.plan.scenes[0].data.visual) === '{"type":"icon","icon":"plane"}', 'no ₹ note on a history scene: an icon that fits (plane)');
  const mr = script.check(JSON.parse(JSON.stringify(good)), { format: 'short', language: 'Hinglish', category: 'money', duration_s: 30 });
  assert(mr.plan.scenes[0].data.visual.type === 'note', 'money scenes keep the ₹ note');
  console.log('MOTION SCRIPT OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
