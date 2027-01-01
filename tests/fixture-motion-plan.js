'use strict';
// A valid Hinglish money Short, used by the motion tests (as the AI would answer)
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
const VO = ['आपका सौ रुपया हर साल थोड़ा छोटा होता जा रहा है।', 'आज सौ रुपये में दस चाय आती है, बारह साल बाद सिर्फ़ चार।', 'अगर महंगाई छह प्रतिशत रहे, तो बारह साल में आपका सौ रुपया पचास जैसा हो जाता है।', 'एक आसान फ़ॉर्मूला: बहत्तर को महंगाई से भाग दो।', 'भारत में पिछले साल महंगाई लगभग छह प्रतिशत रही।', 'इसलिए सिर्फ़ बचाओ मत, समझदारी से बढ़ाओ। फ़ॉलो करो।'];
good.scenes.forEach((sc, i) => { sc.voice = VO[i]; });
module.exports = { good, VO };
