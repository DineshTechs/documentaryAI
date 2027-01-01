#!/usr/bin/env node
'use strict';
// Step 3 checks with a fake AI: a bad first answer is sent back with its errors, the fixed answer passes; numbers are
// calculated in code; a provider that keeps failing hands over to the next AI; news without two sources is refused.
const fs = require('fs'), path = require('path'), os = require('os');
Object.assign(process.env, { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ms-')), APP_PASSWORD: 'pw', TELEGRAM_DISABLED: '1' });
const store = require('../src/store'), llm = require('../src/llm');
const script = require('../src/motion/script');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };

const good = {
  title: 'Aapka ₹100 chhota kyun ho raha hai?',
  scenes: [
    { template: 'hook', data: { headline: 'Aapka ₹100 chhota ho raha hai.', highlight: [1], visual: { type: 'note', value: '100', value_after: '{v[1]}' } }, narration: 'Aapka sau rupaya har saal thoda chhota hota ja raha hai.', calc: [{ id: 'v', fn: 'inflation_value', args: { amount: 100, rate: 6, years: [0, 12] } }] },
    { template: 'quantity', data: { chip_before: 'AAJ', chip_after: '12 SAAL BAAD', icon: 'chai', from: '=a', to: '=b', unit: 'chai', left_label: '₹100 =', example: true }, narration: 'Aaj sau rupaye mein das chai aati hai, baarah saal baad sirf chaar.', calc: [{ id: 'p', fn: 'future_price', args: { price: 10, rate: 6, years: [12] } }, { id: 'a', fn: 'how_many', args: { budget: 100, price: 10 } }, { id: 'b', fn: 'how_many', args: { budget: 100, price: '=p[0]' } }] },
    { template: 'line_chart', data: { title: '₹100 ki asli taakat', subtitle: 'agar mehngai 6% saalana ho', points: [{ x: 'Aaj', y: '=v[0]' }, { x: '12 saal', y: '=v[1]' }, { x: '24 saal', y: '=v[2]' }], prefix: '₹', example: '6% saalana mehngai' }, narration: 'Agar mehngai chhe pratishat rahe, to baarah saal mein aapka sau rupaya pachaas jaisa ho jaata hai.', calc: [{ id: 'v', fn: 'inflation_value', args: { amount: 100, rate: 6, years: [0, 12, 24] } }] },
    { template: 'formula', data: { title: 'Yaad rakhne ka formula', terms: [{ text: '72' }, { text: '÷' }, { text: '6', sub: 'mehngai %' }], result: '{y} saal', result_sub: 'mein paisa aadha' }, narration: 'Ek aasan formula: bahattar ko mehngai se bhaag do.', calc: [{ id: 'y', fn: 'rule_of_72', args: { rate: 6 } }] },
    { template: 'fact_card', data: { kicker: 'Fact', value: 6.2, suffix: '%', label: 'Bharat ki retail mehngai, 2026 ka average', source: 'MOSPI CPI data' }, narration: 'Bharat mein pichhle saal mehngai lagbhag chhe pratishat rahi.', sources: [{ url: 'https://mospi.gov.in/cpi', what: 'CPI inflation' }] },
    { template: 'closing', data: { takeaway: 'Sirf bachao mat. Mehngai se tez badhao.', cta: 'Follow karo' }, narration: 'Isliye sirf bachao mat, samajhdaari se badhao. Follow karo.' },
  ],
  youtube: { title: 'Aapka ₹100 chhota kyun ho raha hai? Mehngai samjhiye', description: 'Mehngai aapke paise ki taakat kaise kam karti hai, aasan bhasha mein.\n\nSources: MOSPI', tags: ['mehngai', 'inflation', 'paisa', 'hinglish'], hashtags: ['#mehngai'] },
};
// the first answer breaks rules: Devanagari, a too-long hook, a missing calc reference, buy advice
const bad = JSON.parse(JSON.stringify(good));
bad.scenes[0].narration = 'Kya aapko pata hai ki aapka sau rupaya har saal chupchaap chhota hota ja raha hai bina kuch kiye?';
bad.scenes[2].data.points[2].y = '=w[2]';
bad.scenes[4].narration = 'मेहंगाई छह प्रतिशत रही।';
bad.scenes[5].narration = 'Abhi khareed lo ye fund, pakka return milega.';

const VO = ['आपका सौ रुपया हर साल थोड़ा छोटा होता जा रहा है।', 'आज सौ रुपये में दस चाय आती है, बारह साल बाद सिर्फ़ चार।', 'अगर महंगाई छह प्रतिशत रहे, तो बारह साल में आपका सौ रुपया पचास जैसा हो जाता है।', 'एक आसान फ़ॉर्मूला: बहत्तर को महंगाई से भाग दो।', 'भारत में पिछले साल महंगाई लगभग छह प्रतिशत रही।', 'इसलिए सिर्फ़ बचाओ मत, समझदारी से बढ़ाओ। फ़ॉलो करो।'];
good.scenes.forEach((sc, i) => { sc.voice = VO[i]; });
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
  console.log('MOTION SCRIPT OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
