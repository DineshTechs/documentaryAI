'use strict';
// Topic → motion-graphics film plan (JSON): title, scenes [{template, data, narration, sources, calc}], YouTube metadata.
// The AI only chooses templates and fills their data; this file checks everything:
// - the schema (schema.js) and the text limits; numbers from arithmetic are calculated in code (calc.js)
// - a hook in the first 2 seconds, one idea per scene, on-screen text that does not repeat the narration
// - every real-world fact, date or statistic has a source URL (scenes without one are flagged); example figures are
//   labelled "Example" on screen; money videos explain concepts only (no buy/sell advice, no promised returns);
//   news needs at least two independent sources
// - variety between films: a different hook style, template order and theme each time
// On a failed check the same AI gets the errors and two more tries; then the next AI in the priority list.
const llm = require('../llm');
const store = require('../store');
const schema = require('./schema');
const calc = require('./calc');
const { THEMES } = require('./layout');

const CATEGORIES = ['money', 'facts', 'history', 'news'];
const LANGUAGES = ['Hinglish', 'Hindi', 'English'];
const HOOK_STYLES = {
  question: 'open with a direct question the viewer cannot answer yet',
  shocking_number: 'open with one surprising number',
  myth_buster: 'open with a common belief, then say it is wrong',
  story: 'open in the middle of a tiny story (a person, a moment)',
  what_if: 'open with "what if…" / "agar…"',
  comparison: 'open with a then-vs-now or this-vs-that contrast',
  warning: 'open with a friendly warning about a mistake people make',
  secret: 'open with "most people don\'t know…"',
};
const SPEECH_RATE = { Hinglish: 2.5, Hindi: 2.4, English: 2.6 }; // words per second, for timing estimates

// ---------------------------------------------------------------- the prompt
function templateGuide() {
  return `TEMPLATES (fields; "?" = optional; numbers in [] are max characters):
1 hook: headline[60], highlight?: [word positions, 0-based, max 4], sub?[50], bottom?[40], visual?: {type: "note"|"icon", icon?, value?[6] (₹ value on the note character), value_after?[6] (the note shrinks to this)}. The ₹ note is ONLY for money topics; for anything else use an "icon" that shows the subject (plane, flag, globe, book, calendar …)
2 quantity: title?[50], chip_before?[16], chip_after?[16], icon, from (0-20), to (0-20, different), unit?[12], left_label?[20]   (a grid of icons grows or shrinks)
3 line_chart: title[50], subtitle?[60], points: 2-8 × {x[10], y (number)}, prefix?[4] (e.g. "₹"), suffix?[14], highlight?: [point indexes], character?: true (the ₹ note rides the line: money topics only)
4 bar_compare: title[50], subtitle?[60], bars: 2-4 × {label[22], value (number), tone?: "bad"|"good"|"neutral"}, prefix?, suffix?
5 formula: title[50], terms: 2-5 × {text[10], sub?[16]} (numbers and operators ÷ × + − as separate terms), result[18], result_sub?[40]
6 timeline: title[50], events: 3-6 × {date[12], text[48]}
7 fact_card: kicker?[24], value (number or text[16]), prefix?, suffix?, short?: true (lakh/crore), label[70], source[60] (who says it, shown on screen), icon?
8 list: title[50], items: 3-5 × text[60] (or {text, icon}), numbered?: false for ticks
9 before_after: title[50], before: {label[28], value, icon?}, after: {label[28], value, icon?}, prefix?, suffix?, verdict?[50], cross_before?: true
10 closing: takeaway[80], sub?[60], cta?[24], icon?
Every template also takes: bg?: "y"|"paper"|"night"|"red" (vary it scene to scene), footnote?[70], example?: true or "Example: …" text[60] (REQUIRED whenever the scene shows example / assumed figures).
ICONS: ${schema.ICON_NAMES.join(', ')}.`;
}

function buildPrompt(o, style, recent) {
  const lang = o.language;
  const langRule = lang === 'Hinglish'
    ? 'Hinglish = Hindi written in English (Roman) letters, the way people type on WhatsApp ("Aapka ₹100 chhota ho raha hai"). Never use Devanagari in title, narration or on-screen text. English words are fine where Indians use them (inflation, EMI, loan). For the voice, every scene ALSO has "voice": the same narration written in Devanagari (English words too: इन्फ्लेशन, ईएमआई), so the Hindi voice pronounces it right. Write it the way a friendly YouTuber actually talks: short spoken sentences, commas where you would pause, everyday words (not bookish Hindi), numbers as people say them (सौ रुपये, बारह साल).'
    : lang === 'Hindi' ? 'Hindi in Devanagari script for narration and on-screen text. English words only where Indians commonly use them.'
      : 'Simple English for an Indian audience.';
  const fmt = o.format === 'short'
    ? (o.auto ? `YouTube Short: 4-8 scenes, each scene 4-9 s (10-22 words). LENGTH: choose what THIS topic needs, between 25 and 55 seconds of narration (about ${Math.round(25 * SPEECH_RATE[lang])}-${Math.round(55 * SPEECH_RATE[lang])} words): one surprising fact or number ≈ 25-30 s, a comparison or a formula ≈ 35-45 s, a timeline or a story with several steps ≈ 45-55 s. Never pad to make it longer, never squeeze a story that needs more time. Put your choice in "length_s".`
      : `YouTube Short: 5-8 scenes, ${o.duration_s || 40} seconds of narration in total (about ${Math.round((o.duration_s || 40) * SPEECH_RATE[lang])} words), each scene 4-9 s (10-22 words).`)
    : o.auto ? `Long video: LENGTH: choose what THIS topic needs, between 3 and 10 minutes (about ${Math.round(180 * SPEECH_RATE[lang])}-${Math.round(600 * SPEECH_RATE[lang])} words), 10-30 scenes of 10-30 s each; a focused explainer ≈ 3-5 min, a history or a story with many steps ≈ 6-10 min. Never pad. Put your choice in "length_s".`
    : `Long video: ${Math.max(10, Math.round((o.duration_s || 480) / 20))}-${Math.max(14, Math.round((o.duration_s || 480) / 14))} scenes, about ${Math.round((o.duration_s || 480) / 60)} minutes of narration (${Math.round((o.duration_s || 480) * SPEECH_RATE[lang])} words), each scene 10-30 s.`;
  const cat = {
    money: 'MONEY: explain the concept only. No advice to buy, sell or invest in anything specific, no promised or guaranteed returns, no "best fund/stock". Use example figures (labelled example) for illustrations, and real figures only with a source.',
    facts: 'FACTS: every fact, date and statistic needs a source URL.',
    history: 'HISTORY: dates and events need a source URL; avoid myths unless you say they are myths.',
    news: 'NEWS: at least TWO independent sources (different websites) for the story, neutral tone, no opinions, no speculation presented as fact.',
  }[o.category];
  return `Make a motion-graphics explainer video plan.
Topic: ${o.topic}
Category: ${o.category} · Language: ${lang} · Format: ${o.format} · Tone: ${o.tone || 'friendly, clear, a little witty'}
${o.notes ? `Notes from the creator: ${o.notes}\n` : ''}
${fmt}
${langRule}
${cat}

HOW TO WRITE IT
- Scene 1 is the hook and must grab the viewer in the first 2 seconds: ${HOOK_STYLES[style]}. Scene 1 uses the hook, fact_card or quantity template and its narration is at most 16 words.
- One idea per scene. The on-screen text is short and SUPPORTS the narration: never the same sentence word for word.
- The narration of all scenes together must read as ONE flowing talk (it is voiced in one take): each scene continues from the last, with linking words ("ab", "lekin", "isliye", "aur socho").
- The last scene uses closing (takeaway + a call to action).
- Use at least 4 different templates. ${recent.length ? `Recent videos used these template orders, so use a clearly different order: ${recent.map((r) => r.templates.join('>')).join(' | ')}.` : ''}
- NUMBERS FROM ARITHMETIC ARE CALCULATED BY THE APP, NOT BY YOU. Put the inputs in the scene's "calc" and refer to results: in a number field write "=v" or "=v[1]" (or "=e.emi"), in text write "{v[1]}" or "{v[1]|lakh}". The SAME goes for the narration and voice: when the voice says a calculated number, write the reference ("sirf {b} chai", "सिर्फ़ {b} चाय"), never your own guess of the result. Calculators: ${calc.HELP}. Example: "calc": [{"id":"v","fn":"inflation_value","args":{"amount":100,"rate":6,"years":[0,12,24]}}] and points [{"x":"Aaj","y":"=v[0]"},{"x":"12 saal","y":"=v[1]"},{"x":"24 saal","y":"=v[2]"}].
- SOURCES: every scene that states a real-world fact, date or statistic lists "sources": [{"url": "https://…", "what": "what it supports"}], real pages you are confident exist (official sites, RBI, government, reputed news, Wikipedia). Example/assumed figures need no source but the scene must set example on screen.

${templateGuide()}

A GOOD EXAMPLE (the channel's reference Short, about money; copy its quality, NOT its topic, its ₹ note or its numbers):
{"scenes":[
 {"template":"hook","data":{"headline":"Aapka ₹100 chhota ho raha hai.","highlight":[1],"bottom":"Bina kharch kiye.","visual":{"type":"note","value":"100","value_after":"{v[1]}"},"bg":"y"},"narration":"Aapka sau ka note chhota ho raha hai. Bina kharch kiye.","calc":[{"id":"v","fn":"inflation_value","args":{"amount":100,"rate":6,"years":[0,12]}}]},
 {"template":"quantity","data":{"chip_before":"AAJ","chip_after":"12 SAAL BAAD","icon":"chai","from":"=a","to":"=b","unit":"chai","left_label":"₹100 =","example":"chai ₹10, mehngai 6%","bg":"paper"},"narration":"Aaj sau rupaye mein {a} chai. Baarah saal baad? Sirf {b}. Note wahi, chai aadhi.","voice":"आज सौ रुपये में {a} चाय। बारह साल बाद? सिर्फ़ {b}। नोट वही, चाय आधी।","calc":[{"id":"p","fn":"future_price","args":{"price":10,"rate":6,"years":[12]}},{"id":"a","fn":"how_many","args":{"budget":100,"price":10}},{"id":"b","fn":"how_many","args":{"budget":100,"price":"=p[0]"}}]},
 {"template":"line_chart","data":{"title":"₹100 ki asli taakat","subtitle":"agar mehngai 6% saalana ho","points":[{"x":"Aaj","y":"=v[0]"},{"x":"12 saal","y":"=v[1]"},{"x":"24 saal","y":"=v[2]"}],"prefix":"₹","character":true,"example":true,"bg":"night"},"narration":"Chhe pratishat mehngai par baarah saal mein ye pachaas jaisa, aur chaubees saal mein pachchees jaisa reh jaata hai.","calc":[{"id":"v","fn":"inflation_value","args":{"amount":100,"rate":6,"years":[0,12,24]}}]},
 {"template":"formula","data":{"title":"Yaad rakhne ka aasan formula","terms":[{"text":"72"},{"text":"÷"},{"text":"6","sub":"mehngai %"}],"result":"{y} saal","result_sub":"mein paisa aadha","bg":"red"},"narration":"Aasan formula: bahattar ko mehngai se bhaag do. Utne saal mein paisa aadha.","calc":[{"id":"y","fn":"rule_of_72","args":{"rate":6}}]},
 {"template":"closing","data":{"takeaway":"Sirf bachao mat. Mehngai se tez badhao.","cta":"Follow karo","bg":"y"},"narration":"Isliye sirf bachao mat. Samjho, aur mehngai se tez badhao."}]}
Note how: every figure comes from calc; the voice says numbers in words or the same figures the screen shows; the screen shows key words, not the sentence.

Reply with JSON only:
{"title": "video title in ${lang}",${o.auto ? ' "length_s": 40,' : ''}
 "scenes": [{"template": "hook", "data": {…}, "narration": "what the voice says in this scene (${lang})",${lang === 'Hinglish' ? ' "voice": "the same narration in Devanagari",' : ''} "calc": [], "sources": [{"url": "", "what": ""}]}],
 "youtube": {"title": "max 90 characters, ${lang}", "description": "2-4 short paragraphs in ${lang}, then the sources as a list", "tags": ["8-15 tags"], "hashtags": ["#3-5"]}}`;
}

// ---------------------------------------------------------------- checks
const DEVANAGARI = /[\u0900-\u097F]/;
const ADVICE = /\b(buy now|must buy|should buy|sell now|guaranteed returns?|assured returns?|sure.?shot|double your money|pakka return|guarantee(d)? munafa|zaroor khareed|abhi khareed|abhi becho|turant khareed|best (stock|fund|share) to buy)\b|ज़रूर ख़रीद|पक्का रिटर्न|गारंटीड रिटर्न/i;
const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return null; } };
const domainOf = (h) => (h || '').split('.').slice(-2).join('.');
function textsOf(d) { const out = []; const walk = (x) => { if (typeof x === 'string') out.push(x); else if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') Object.values(x).forEach(walk); }; walk(d); return out; }

// numbers said as words. 1 and 2 are left out ("ek" is also "a", "do" also "give"); "X sau" is X×100; a number
// before hazaar/lakh/crore is left out (the screen writes those many ways)
const NUMERIC = new Set(['quantity', 'line_chart', 'bar_compare', 'before_after', 'formula', 'fact_card']);
const NUM_WORDS = {
  teen: 3, chaar: 4, char: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, saat: 7, aath: 8, nau: 9, das: 10, gyaarah: 11, gyarah: 11,
  baarah: 12, barah: 12, pandrah: 15, bees: 20, pachchees: 25, pachees: 25, chaubees: 24, tees: 30, chaalees: 40, chalis: 40, chaalis: 40,
  pachaas: 50, pachas: 50, sattar: 70, bahattar: 72, assi: 80, nabbe: 90, sau: 100,
  'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'छः': 6, 'सात': 7, 'आठ': 8, 'नौ': 9, 'दस': 10, 'ग्यारह': 11, 'बारह': 12, 'पंद्रह': 15, 'पन्द्रह': 15,
  'बीस': 20, 'चौबीस': 24, 'पच्चीस': 25, 'तीस': 30, 'चालीस': 40, 'पचास': 50, 'साठ': 60, 'सत्तर': 70, 'बहत्तर': 72, 'अस्सी': 80, 'नब्बे': 90, 'सौ': 100,
};
const BIG = /^(hazaar|hazar|hajaar|lakh|lac|crore|karod|करोड़|करोड|लाख|हज़ार|हजार)$/i;
function spokenNumbers(text) {
  const w = String(text || '').toLowerCase().replace(/[।,.?!;:"'()]/g, ' ').split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < w.length; i++) {
    const v = NUM_WORDS[w[i]];
    if (typeof v !== 'number') continue;
    if (w[i + 1] && BIG.test(w[i + 1])) { i++; continue; }
    if (v < 100 && (w[i + 1] === 'sau' || w[i + 1] === 'सौ')) { if (!(w[i + 2] && BIG.test(w[i + 2]))) out.push(v * 100); i += 1; continue; }
    if (v === 100 && i && typeof NUM_WORDS[w[i - 1]] === 'number') continue;
    out.push(v);
  }
  return out;
}

function check(raw, o) {
  const errors = [], warnings = [];
  if (!raw || typeof raw !== 'object') return { errors: ['the reply is not a JSON object'], warnings };
  if (typeof raw.title !== 'string' || !raw.title.trim()) errors.push('title: missing');
  const yt = raw.youtube || {};
  if (typeof yt.title !== 'string' || !yt.title.trim()) errors.push('youtube.title: missing'); else if ([...yt.title].length > 100) errors.push('youtube.title: longer than 100 characters');
  if (typeof yt.description !== 'string' || yt.description.length < 40) errors.push('youtube.description: missing or too short');
  if (!Array.isArray(yt.tags) || yt.tags.length < 3) errors.push('youtube.tags: give 8-15 tags');
  const sc = Array.isArray(raw.scenes) ? raw.scenes : [];
  const [minS, maxS] = o.format === 'short' ? [4, 9] : [8, 40];
  if (sc.length < minS || sc.length > maxS) errors.push(`scenes: ${o.format === 'short' ? 'a Short needs 5-8' : 'a long video needs 10-35'} scenes (got ${sc.length})`);
  const scenes = [];
  sc.forEach((s0, i) => {
    const where = `scene ${i + 1}${s0 && s0.template ? ` (${s0.template})` : ''}`;
    if (!s0 || typeof s0 !== 'object') { errors.push(`${where}: not an object`); return; }
    const { scene, errors: ce } = calc.apply(s0);
    ce.forEach((e) => errors.push(`${where}: ${e}`));
    schema.validateScene(scene, i).forEach((e) => errors.push(e));
    const nar = String(scene.narration || '').trim();
    if (!nar) errors.push(`${where}.narration: missing`);
    const nw = words(nar);
    if (o.format === 'short' && nw > 28) errors.push(`${where}.narration: ${nw} words is too long for one Short scene (max 28)`);
    if (o.format !== 'short' && nw > 85) errors.push(`${where}.narration: ${nw} words is too long for one scene (max 85, split it)`);
    // language / script
    const all = [nar, ...textsOf(scene.data)].join(' ');
    if (o.language === 'Hinglish' && DEVANAGARI.test(all)) errors.push(`${where}: Hinglish must be written in English letters, found Devanagari`);
    if (o.language === 'Hindi' && nar && !DEVANAGARI.test(nar)) errors.push(`${where}.narration: Hindi must be in Devanagari`);
    // the text the voice reads: Hinglish narration written in Devanagari (so a Hindi voice says it right)
    let voice = nar;
    if (o.language === 'Hinglish') {
      voice = String(scene.voice || '').trim();
      if (!voice) errors.push(`${where}.voice: missing (the narration in Devanagari, for the voice)`);
      else if (!DEVANAGARI.test(voice)) errors.push(`${where}.voice: must be written in Devanagari`);
      else { const r = words(voice) / Math.max(1, nw); if (r < 0.6 || r > 1.6) errors.push(`${where}.voice: must say the same as the narration (${words(voice)} words vs ${nw})`); }
      const latin = voice.split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w));
      if (latin.length > Math.max(2, words(voice) * 0.2)) errors.push(`${where}.voice: write the English words in Devanagari too (found: ${latin.slice(0, 5).join(' ')}), so the Hindi voice says them naturally`);
    }
    // on-screen text must not repeat the narration
    const nn = norm(nar);
    for (const tx of textsOf(scene.data)) { const tn = norm(tx); if (tn.split(' ').length >= 5 && (nn === tn || (nn.length > 20 && tn.includes(nn)))) errors.push(`${where}: on-screen text repeats the narration word for word ("${tx.slice(0, 50)}"); shorten it to the key words`); }
    // money: no advice, no promised returns
    if (ADVICE.test(all)) errors.push(`${where}: sounds like buy/sell advice or a promised return; money videos explain concepts only`);
    // sources
    const srcs = (Array.isArray(scene.sources) ? scene.sources : []).filter((x) => x && typeof x.url === 'string');
    srcs.forEach((x) => { if (!/^https?:\/\/[^\s/]+\.[^\s]+/.test(x.url)) errors.push(`${where}.sources: "${x.url}" is not a web address`); });
    const isExample = !!(scene.data && scene.data.example);
    const raw0 = s0.data || {};
    // the figures a chart or comparison shows must come from the app's calculator or from a source
    const figs = [];
    if (scene.template === 'line_chart') (raw0.points || []).forEach((p, k) => figs.push([`points[${k}].y`, p && p.y]));
    if (scene.template === 'bar_compare') (raw0.bars || []).forEach((b, k) => figs.push([`bars[${k}].value`, b && b.value]));
    if (scene.template === 'before_after') { figs.push(['before.value', raw0.before && raw0.before.value]); figs.push(['after.value', raw0.after && raw0.after.value]); }
    if (scene.template === 'quantity') { figs.push(['from', raw0.from]); figs.push(['to', raw0.to]); }
    const hard = figs.filter(([, v]) => typeof v === 'number');
    if (hard.length && !srcs.length && (o.category === 'money' || isExample)) errors.push(`${where}: ${hard.map(([k]) => k).join(', ')} are typed-in numbers. Put the inputs in "calc" and use "=v[0]"-style references, or give a source URL for real figures`);
    if (scene.template === 'line_chart' && Array.isArray(scene.data.points)) { const ys = scene.data.points.map((p) => +p.y); if (ys.length && ys.every((y) => y === ys[0])) errors.push(`${where}: all points have the same value (${ys[0]}); a chart must show a change`); }
    if (scene.template === 'bar_compare' && Array.isArray(scene.data.bars)) { const vs = scene.data.bars.map((b) => +b.value); if (vs.length && vs.every((v) => v === vs[0])) errors.push(`${where}: all bars have the same value`); }
    if (scene.template === 'formula' && Array.isArray(scene.data.terms) && scene.data.terms.filter((tm) => /\d/.test(tm.text || '')).length < 2) errors.push(`${where}: a formula needs at least two numbers as terms (e.g. 72 ÷ 6 = 12); for an idea without numbers use list or before_after`);
    for (const cdef of Array.isArray(s0.calc) ? s0.calc : []) for (const k of ['rate', 'annual_rate']) if (cdef && cdef.args && k in cdef.args && !(+cdef.args[k] > 0)) errors.push(`${where}: calc ${cdef.id}: ${k} must be more than 0`);
    // numbers the voice says (written as digits) must match what the screen shows
    const shown = new Set([...textsOf(scene.data).join(' ').matchAll(/\d[\d,.]*/g)].map((m) => m[0].replace(/,/g, '').replace(/\.$/, '')));
    JSON.stringify(scene.data).replace(/"[^"]*"/g, ' ').replace(/[\d.]+/g, (m) => { shown.add(String(+m)); shown.add(String(Math.round(+m))); return m; });
    const said = [...nar.matchAll(/\d[\d,.]*/g)].map((m) => m[0].replace(/,/g, '').replace(/\.$/, '')).filter((x) => x.length);
    const odd = said.filter((x) => !shown.has(x) && !shown.has(String(+x)) && !shown.has(String(Math.round(+x))));
    if (odd.length) errors.push(`${where}: the narration says ${odd.map((x) => `"${x}"`).join(', ')} but the screen does not show it; make the narration and the on-screen figures match`);
    // the same for numbers said as words ("sirf paanch", "सिर्फ़ पाँच") in scenes that show figures
    if ((Array.isArray(scene.calc) && scene.calc.length) || NUMERIC.has(scene.template)) {
      for (const [k, v] of Object.entries(scene.data || {})) if (Array.isArray(v)) shown.add(String(v.length)); // "teen baatein" with 3 items
      const wrong = [...new Set([...spokenNumbers(nar), ...spokenNumbers(voice)])].filter((n) => !shown.has(String(n)));
      if (wrong.length) errors.push(`${where}: the voice says ${wrong.join(', ')} (as a word) but the screen shows ${[...shown].filter((x) => /^\d+$/.test(x)).slice(0, 8).join(', ') || 'no such number'}. Do not work out results yourself: write the calc reference in the narration and voice ("{b}") so the app fills in the real number`);
    }
    const factual = /\d/.test(textsOf(scene.data).join(' ').replace(/\{[^}]*\}/g, '')) || /\b(1[5-9]\d\d|20\d\d)\b/.test(nar);
    const calcOnly = Array.isArray(scene.calc) && scene.calc.length && !/\b(1[5-9]\d\d|20\d\d)\b/.test(nar + textsOf(scene.data).join(' '));
    if (factual && !srcs.length && !isExample && !calcOnly && !['hook', 'closing'].includes(scene.template)) warnings.push(`${where}: shows figures or dates without a source URL; add a source or mark it as an example`);
    if (scene.template === 'fact_card' && !srcs.length && !isExample) warnings.push(`${where}: fact card without a source URL`);
    if (Array.isArray(scene.calc) && scene.calc.length && !isExample && o.category === 'money') warnings.push(`${where}: calculated figures, check the assumptions are labelled (example: true)`);
    // the ₹ note character only belongs to money: on any other scene it becomes an icon that fits the words
    const moneyish = o.category === 'money' || /₹|rupa?y|rupee|paisa|paise|\bprice|kharch|\bcost|keemat|kimat|salary|\bemi\b|\bloan|interest|byaaj|\btax|\bgst|budget|mehngai|inflation|mahangai/i.test(`${scene.narration} ${JSON.stringify(scene.data || {})}`);
    if (!moneyish && scene.data) {
      const guess = require('./icons').guessIcon(`${scene.narration} ${JSON.stringify(scene.data)}`);
      if (scene.data.visual && scene.data.visual.type === 'note') scene.data = { ...scene.data, visual: { type: 'icon', icon: scene.data.visual.icon || guess } };
      if (scene.data.character) { const { character, ...rest } = scene.data; scene.data = rest; }
      if (scene.template === 'closing' && scene.data.value != null) { const { value, ...rest } = scene.data; scene.data = { ...rest, icon: rest.icon || guess }; }
    }
    scenes.push({ ...scene, voice, sources: srcs, flags: [] });
  });
  if (scenes.length) {
    const s1 = scenes[0];
    if (!['hook', 'fact_card', 'quantity'].includes(s1.template)) errors.push('scene 1 must be the hook (hook, fact_card or quantity template)');
    if (words(s1.narration) > 16) errors.push(`scene 1 narration must be 16 words or fewer, for a hook in the first 2 seconds (got ${words(s1.narration)})`);
    if (scenes[scenes.length - 1].template !== 'closing') errors.push('the last scene must use the closing template');
    if (new Set(scenes.map((s) => s.template)).size < Math.min(4, scenes.length - 1)) errors.push('use at least 4 different templates');
    const secs = scenes.reduce((t, s) => t + words(s.narration) / SPEECH_RATE[o.language] + 0.5, 0);
    if (o.format === 'short' && secs > 58) errors.push(`the narration is about ${Math.round(secs)} s; a Short must stay under 58 s (cut words)`);
    const want = o.duration_s || (o.format === 'short' ? 40 : 480);
    if (o.auto) { // the AI chose the length for the topic: only the limits of the format
      if (o.format === 'short' && secs < 22) errors.push(`the narration is only about ${Math.round(secs)} s: a Short needs at least 25 s to tell something`);
      if (o.format !== 'short' && (secs < 150 || secs > 660)) errors.push(`the narration is about ${Math.round(secs)} s; a long video should be 3-10 minutes`);
    } else if (secs < want * 0.7) errors.push(`the narration is only about ${Math.round(secs)} s, the video should be about ${want} s: add scenes or words (about ${Math.round(want * SPEECH_RATE[o.language])} words in total)`);
    if (!o.auto && o.format !== 'short' && secs > want * 1.4) errors.push(`the narration is about ${Math.round(secs)} s, much longer than the ${want} s asked: cut it down`);
    if (o.category === 'news') {
      const doms = new Set(scenes.flatMap((s) => s.sources.map((x) => domainOf(host(x.url)))).filter(Boolean));
      if (doms.size < 2) errors.push(`news needs at least two independent sources (different websites); found ${doms.size}`);
    }
    // flag the scenes for the approval screen
    for (const w of warnings) { const m = /^scene (\d+)/.exec(w); if (m && scenes[+m[1] - 1]) scenes[+m[1] - 1].flags.push(w.replace(/^scene \d+ \([^)]*\): /, '')); }
  }
  return { errors, warnings, plan: { title: String(raw.title || '').trim(), scenes, youtube: { title: String(yt.title || '').trim(), description: String(yt.description || ''), tags: (yt.tags || []).map(String).slice(0, 20), hashtags: (yt.hashtags || []).map(String).slice(0, 6) } } };
}

// ---------------------------------------------------------------- variety
function recentFilms(n = 4) { return (store.getSetting('motion_history', []) || []).slice(-n); }
function pickStyle(recent) {
  const used = new Set(recent.slice(-3).map((r) => r.hook_style));
  const free = Object.keys(HOOK_STYLES).filter((k) => !used.has(k));
  return free[Math.floor(Math.random() * free.length)] || 'question';
}
function pickTheme(recent, fixed) {
  if (fixed) return fixed;
  const last = recent.length ? recent[recent.length - 1].theme : null;
  const names = Object.keys(THEMES).filter((k) => k !== last);
  return names[Math.floor(Math.random() * names.length)];
}
function remember(plan) {
  const h = store.getSetting('motion_history', []) || [];
  h.push({ at: Date.now(), hook_style: plan.hook_style, theme: plan.theme, templates: plan.scenes.map((s) => s.template) });
  store.setSetting('motion_history', h.slice(-20));
}

// ---------------------------------------------------------------- main
async function makePlan(input, { pid = null, onLog = () => {}, themeFixed = null } = {}) {
  const o = {
    topic: String(input.topic || '').trim(),
    category: CATEGORIES.includes(input.category) ? input.category : 'facts',
    language: LANGUAGES.includes(input.language) ? input.language : 'Hinglish',
    format: input.format === 'long' ? 'long' : 'short',
    tone: input.tone || '', notes: input.notes || '',
    duration_s: +input.duration_s || (input.format === 'long' ? 480 : 40),
    auto: !!input.auto_length, // the AI picks the length that fits the topic
  };
  if (!o.topic) throw new Error('Topic is required');
  const recent = recentFilms();
  const style = input.hook_style && HOOK_STYLES[input.hook_style] ? input.hook_style : pickStyle(recent);
  const prompt = buildPrompt(o, style, recent);
  const system = 'You plan short, accurate motion-graphics explainer videos for an Indian YouTube channel. You only fill JSON templates; you never write code. Reply with JSON only.';
  const list = llm.chain();
  if (!list.length) throw new Error('No AI provider set. Add one in Settings → AI models.');
  const tried = [];
  for (const prov of list) {
    const messages = [{ role: 'user', text: prompt }];
    for (let attempt = 1; attempt <= 3; attempt++) {
      let res;
      try { res = await llm.chatChain([prov], system, messages, null, o.format === 'short' ? 6000 : 14000); }
      catch (e) { tried.push(`${prov.provider}: ${String(e.message).slice(0, 160)}`); onLog(`${prov.provider} failed: ${String(e.message).slice(0, 120)}`); break; }
      try { llm.recordUsage(res, pid); } catch (_) {}
      let raw = null, perr = null;
      try { raw = llm.parseJson(res.text); } catch (e) { perr = e.message; }
      const r = perr ? { errors: [`not valid JSON: ${perr.slice(0, 200)}`], warnings: [] } : check(raw, o);
      if (!r.errors.length) {
        const plan = { ...r.plan, ...o, hook_style: style, theme: pickTheme(recent, themeFixed), warnings: r.warnings, made_by: `${res.provider || prov.provider}:${res.model || prov.model}`, made_at: new Date().toISOString() };
        remember(plan);
        onLog(`plan ready: ${plan.scenes.length} scenes by ${plan.made_by}${r.warnings.length ? `, ${r.warnings.length} flag(s)` : ''}`);
        return plan;
      }
      onLog(`${prov.provider} attempt ${attempt}: ${r.errors.length} problem(s): ${r.errors.slice(0, 3).join('; ')}`);
      tried.push(`${prov.provider} try ${attempt}: ${r.errors.slice(0, 4).join('; ')}`);
      if (attempt < 3) {
        messages.push({ role: 'assistant', text: String(res.text || '').slice(0, 12000) });
        messages.push({ role: 'user', text: `Your JSON has these problems. Fix ALL of them and reply with the complete corrected JSON only:\n- ${r.errors.slice(0, 25).join('\n- ')}` });
      }
    }
  }
  throw new Error(`No AI could make a valid plan:\n- ${tried.slice(-8).join('\n- ')}`);
}

// after the plan: check that the source pages exist (dead links are flagged, not removed)
async function checkSources(plan, { timeoutMs = 8000 } = {}) {
  const { fetchSmart } = require('../relay');
  const urls = [...new Set(plan.scenes.flatMap((s) => s.sources.map((x) => x.url)))];
  const bad = new Set();
  await Promise.all(urls.map(async (u) => {
    try {
      const r = await fetchSmart(u, { method: 'GET', headers: { 'user-agent': 'Mozilla/5.0 DocumentaryStudio' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
      if (r.status >= 400 && ![401, 403, 429].includes(r.status)) bad.add(u); // 403/429: the site blocks robots, the page may exist
    } catch (_) { bad.add(u); }
  }));
  for (const s of plan.scenes) for (const x of s.sources) if (bad.has(x.url)) { x.dead = true; s.flags.push(`source not reachable: ${x.url}`); plan.warnings.push(`scene ${plan.scenes.indexOf(s) + 1}: source not reachable: ${x.url}`); }
  return { checked: urls.length, dead: [...bad] };
}

module.exports = { spokenNumbers, makePlan, check, checkSources, buildPrompt, HOOK_STYLES, CATEGORIES, LANGUAGES, SPEECH_RATE };
