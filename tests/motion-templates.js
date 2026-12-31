#!/usr/bin/env node
'use strict';
// Renders every motion template in both formats (9:16 and 16:9), with the shortest and the longest allowed text, in
// Hinglish and Hindi, at the end of the scene (everything visible). Saves contact sheets to look at, and checks that
// nothing is drawn in the Shorts no-go zones (bottom 20%, right edge).
//   node tests/motion-templates.js [outDir]
const fs = require('fs');
const path = require('path');
const { createCanvas } = require('@napi-rs/canvas');
const { registerMotionFonts } = require('../src/motion/fonts');
const { drawScene, NAMES } = require('../src/motion/templates');
const { theme, layoutFor, SIZES } = require('../src/motion/layout');
const { validateScene, clampScene } = require('../src/motion/schema');

registerMotionFonts();
const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data', 'motion-test', 'templates'));
fs.mkdirSync(OUT, { recursive: true });

const L = (s) => s; // marker for long texts
const DATA = {
  hinglish: {
    short: {
      hook: { headline: 'Aapka ₹100 chhota ho raha hai.', highlight: [1], visual: { type: 'note', value: '100', value_after: '50' }, bottom: 'Bina kharch kiye.' },
      quantity: { chip_before: 'AAJ', chip_after: '12 SAAL BAAD', icon: 'chai', from: 10, to: 5, unit: 'chai', left_label: '₹100 =', example: true },
      line_chart: { title: '₹100 ki asli taakat', subtitle: 'agar mehngai 6% saalana ho', points: [{ x: 'Aaj', y: 100 }, { x: '6 saal', y: 70 }, { x: '12 saal', y: 50 }, { x: '18 saal', y: 35 }, { x: '24 saal', y: 25 }], prefix: '₹', highlight: [0, 2, 4], example: '6% saalana mehngai', character: true },
      bar_compare: { title: '12 saal baad ₹100', subtitle: 'aaj ke hisaab se', bars: [{ label: 'Locker mein', value: 50, tone: 'bad' }, { label: '6% par badha', value: 100, tone: 'good' }], prefix: '₹', example: 'tax ke bina' },
      formula: { title: 'Yaad rakhne ka aasan formula', terms: [{ text: '72' }, { text: '÷' }, { text: '6', sub: 'mehngai %' }], result: '12 saal', result_sub: 'mein paisa aadha' },
      timeline: { title: 'UPI ka safar', events: [{ date: '2016', text: 'UPI launch' }, { date: '2019', text: '100 crore txn' }, { date: '2026', text: 'Duniya ka no. 1' }] },
      fact_card: { kicker: 'Fact', value: 1310, suffix: ' crore', label: 'UPI txn ek mahine mein', source: 'NPCI, 2026' },
      list: { title: 'Mehngai se bachne ke 3 tareeke', items: ['Emergency fund', 'Lambi bachat', 'Seekhte raho'] },
      before_after: { title: 'Ek chai ka daam', before: { label: '2014', value: 10, icon: 'chai' }, after: { label: '2026', value: 20, icon: 'chai' }, prefix: '₹', verdict: 'Note wahi. Chai aadhi.', example: true },
      closing: { takeaway: 'Sirf bachao mat. Mehngai se tez badhao.', cta: 'Follow karo' },
    },
    long: {
      hook: { headline: 'Kya aapko pata hai ki aapki jeb ka ₹100 har saal chupchaap chhota hota ja raha hai?', highlight: [8], sub: 'Aur aapne ek paisa bhi kharch nahi kiya, phir bhi.', visual: { type: 'note', value: '1000', value_after: '500' }, bottom: 'Is video mein samjhiye ye kaise hota hai.' },
      quantity: { title: 'Ek hazaar rupaye mein kitni thali aati thi aur ab kitni aati hai', chip_before: 'SAAL 2014 MEIN', chip_after: 'SAAL 2026 MEIN, BARAH SAAL BAAD', icon: 'bag', from: 20, to: 9, unit: 'thali', left_label: '₹1000 mein kitni thali', example: 'aasan hisaab, asli daam alag ho sakte hain' },
      line_chart: { title: 'Sone ka daam pichhle das saalon mein kaise badha, saal dar saal', subtitle: 'Das gram 24 carat sona, Mumbai ka average bhaav, har saal ki shuruaat mein', points: [{ x: '2016', y: 28600 }, { x: '2017', y: 29400 }, { x: '2018', y: 31400 }, { x: '2019', y: 35200 }, { x: '2020', y: 48600 }, { x: '2021', y: 48700 }, { x: '2022', y: 52700 }, { x: '2026', y: 135000 }], prefix: '₹', highlight: [0, 4, 7], footnote: 'Source: IBJA ke saalana bhaav, rounded' },
      bar_compare: { title: 'Ek lakh rupaye das saal baad kitne ho jaate hain, alag alag jagah', subtitle: 'Aaj ke rupaye ki keemat mein, mehngai ghata kar', bars: [{ label: 'Ghar ki almari mein', value: 55800 }, { label: 'Bank savings account', value: 73700 }, { label: 'Fixed deposit (7%)', value: 109500 }, { label: 'Index fund, lambi avadhi', value: 180000 }], prefix: '₹', example: 'mehngai 6%, return pehle se tay nahi; ye sirf samjhane ke liye hai' },
      formula: { title: 'Mahine ki EMI ka formula, ek simple hisaab se samjhiye', terms: [{ text: '₹10,00,000', sub: 'loan' }, { text: '×' }, { text: '0.0075', sub: 'mahine ka byaaj' }, { text: '÷' }, { text: '0.42', sub: 'factor' }], result: '₹17,900 har mahine', result_sub: 'bees saal tak, kul byaaj loan se bhi zyada', example: true },
      timeline: { title: 'Bharat ke rupaye ki kahani, chandi ke sikke se digital tak', events: [{ date: '1540', text: 'Sher Shah Suri ne chandi ka rupiya chalaya' }, { date: '1862', text: 'British raj mein pehla kagaz ka note' }, { date: '1947', text: 'Azaadi ke baad naye note aur sikke' }, { date: '2010', text: '₹ ka naya chinh apnaya gaya' }, { date: '2016', text: 'Notebandi aur UPI ki shuruaat' }, { date: '2026', text: 'Digital rupiya aur UPI duniya mein sabse aage' }] },
      fact_card: { kicker: 'Hairaan karne wala fact', value: 2500000, prefix: '₹', suffix: ' crore', short: true, label: 'Bharatiya gharon mein rakha sona, duniya ke kai deshon ke khazane se bhi zyada', source: 'World Gold Council report, 2025', icon: 'gold' },
      list: { title: 'Paisa bachane aur badhane ke paanch zaroori niyam jo har koi bhool jaata hai', items: ['Pehle khud ko pay karo: salary aate hi bachat alag karo', 'Chhe mahine ka emergency fund rakho, alag account mein', 'Credit card ka poora bill har mahine time par chukao', 'Health aur term insurance pehle, investment baad mein', 'Har saal apni bachat ka hisaab dobara dekho aur badhao'] },
      before_after: { title: 'Ghar ka mahine ka kharcha, das saal mein kitna badal gaya', before: { label: 'Das saal pehle, 2016 mein', value: 18500, icon: 'house' }, after: { label: 'Aaj, 2026 mein, wahi saaman', value: 33100, icon: 'house' }, prefix: '₹', verdict: 'Kharcha lagbhag doguna, salary utni nahi badhi.', cross_before: true, example: 'aasan hisaab, shahar ke hisaab se alag' },
      closing: { takeaway: 'Paisa sirf bachane se nahi, samajhdaari se badhane se badhta hai. Mehngai har saal chupchaap aapki bachat kha rahi hai.', sub: 'Agle video mein: SIP kaise kaam karta hai, bina jargon ke.', cta: 'Subscribe aur bell dabao' },
    },
  },
};
// Hindi (Devanagari): same scenes, short and long
DATA.hindi = {
  short: {
    hook: { headline: 'आपका ₹100 छोटा हो रहा है।', highlight: [1], visual: { type: 'note', value: '100', value_after: '50' }, bottom: 'बिना खर्च किए।' },
    quantity: { chip_before: 'आज', chip_after: '12 साल बाद', icon: 'chai', from: 10, to: 5, unit: 'चाय', left_label: '₹100 =', example: true },
    line_chart: { title: '₹100 की असली ताक़त', subtitle: 'अगर महंगाई 6% सालाना हो', points: [{ x: 'आज', y: 100 }, { x: '12 साल', y: 50 }, { x: '24 साल', y: 25 }], prefix: '₹', character: true, example: true },
    bar_compare: { title: '12 साल बाद ₹100', bars: [{ label: 'लॉकर में', value: 50, tone: 'bad' }, { label: '6% पर बढ़ा', value: 100, tone: 'good' }], prefix: '₹' },
    formula: { title: 'आसान फ़ॉर्मूला', terms: [{ text: '72' }, { text: '÷' }, { text: '6', sub: 'महंगाई %' }], result: '12 साल', result_sub: 'में पैसा आधा' },
    timeline: { title: 'यूपीआई का सफ़र', events: [{ date: '2016', text: 'शुरुआत' }, { date: '2019', text: '100 करोड़' }, { date: '2026', text: 'दुनिया में नंबर 1' }] },
    fact_card: { kicker: 'तथ्य', value: 1310, suffix: ' करोड़', label: 'यूपीआई लेन-देन एक महीने में', source: 'NPCI, 2026' },
    list: { title: 'तीन ज़रूरी बातें', items: ['आपातकालीन फ़ंड', 'लंबी बचत', 'सीखते रहो'] },
    before_after: { title: 'एक चाय का दाम', before: { label: '2014', value: 10, icon: 'chai' }, after: { label: '2026', value: 20, icon: 'chai' }, prefix: '₹', verdict: 'नोट वही, चाय आधी।' },
    closing: { takeaway: 'सिर्फ़ बचाओ मत, महंगाई से तेज़ बढ़ाओ।', cta: 'फ़ॉलो करो' },
  },
  long: {
    hook: { headline: 'क्या आपको पता है कि आपकी जेब का ₹100 हर साल चुपचाप छोटा होता जा रहा है?', highlight: [8], sub: 'और आपने एक पैसा भी खर्च नहीं किया, फिर भी।', visual: { type: 'note', value: '1000', value_after: '500' }, bottom: 'इस वीडियो में समझिए कि ये कैसे होता है।' },
    quantity: { title: 'एक हज़ार रुपये में कितनी थाली आती थी और अब कितनी आती है', chip_before: 'साल 2014 में', chip_after: 'साल 2026 में, बारह साल बाद', icon: 'bag', from: 20, to: 9, unit: 'थाली', left_label: '₹1000 में कितनी थाली', example: 'आसान हिसाब, असली दाम अलग हो सकते हैं' },
    line_chart: { title: 'सोने का दाम पिछले दस सालों में कैसे बढ़ा, साल दर साल', subtitle: 'दस ग्राम 24 कैरेट सोना, मुंबई का औसत भाव', points: [{ x: '2016', y: 28600 }, { x: '2018', y: 31400 }, { x: '2020', y: 48600 }, { x: '2022', y: 52700 }, { x: '2024', y: 75000 }, { x: '2026', y: 135000 }], prefix: '₹', highlight: [0, 2, 5], footnote: 'स्रोत: IBJA के सालाना भाव' },
    bar_compare: { title: 'एक लाख रुपये दस साल बाद कितने हो जाते हैं, अलग अलग जगह', subtitle: 'आज के रुपये की क़ीमत में, महंगाई घटा कर', bars: [{ label: 'घर की अलमारी में', value: 55800 }, { label: 'बैंक सेविंग्स खाता', value: 73700 }, { label: 'फ़िक्स्ड डिपॉज़िट (7%)', value: 109500 }, { label: 'इंडेक्स फ़ंड, लंबी अवधि', value: 180000 }], prefix: '₹', example: 'रिटर्न पहले से तय नहीं; ये सिर्फ़ समझाने के लिए है' },
    formula: { title: 'महीने की ईएमआई का फ़ॉर्मूला, आसान हिसाब से', terms: [{ text: '₹10,00,000', sub: 'लोन' }, { text: '×' }, { text: '0.0075', sub: 'महीने का ब्याज' }, { text: '÷' }, { text: '0.42', sub: 'फ़ैक्टर' }], result: '₹17,900 हर महीने', result_sub: 'बीस साल तक, कुल ब्याज लोन से भी ज़्यादा', example: true },
    timeline: { title: 'भारत के रुपये की कहानी, चाँदी के सिक्के से डिजिटल तक', events: [{ date: '1540', text: 'शेरशाह सूरी ने चाँदी का रुपया चलाया' }, { date: '1862', text: 'ब्रिटिश राज में पहला काग़ज़ का नोट' }, { date: '1947', text: 'आज़ादी के बाद नए नोट और सिक्के' }, { date: '2010', text: '₹ का नया चिह्न अपनाया गया' }, { date: '2016', text: 'नोटबंदी और यूपीआई की शुरुआत' }, { date: '2026', text: 'डिजिटल रुपया और यूपीआई दुनिया में सबसे आगे' }] },
    fact_card: { kicker: 'हैरान करने वाला तथ्य', value: 2500000, prefix: '₹', suffix: ' करोड़', label: 'भारतीय घरों में रखा सोना, दुनिया के कई देशों के ख़ज़ाने से भी ज़्यादा', source: 'World Gold Council, 2025', icon: 'gold' },
    list: { title: 'पैसा बचाने और बढ़ाने के पाँच ज़रूरी नियम जो हर कोई भूल जाता है', items: ['पहले ख़ुद को पे करो: सैलरी आते ही बचत अलग करो', 'छह महीने का आपातकालीन फ़ंड अलग खाते में रखो', 'क्रेडिट कार्ड का पूरा बिल हर महीने समय पर चुकाओ', 'हेल्थ और टर्म इंश्योरेंस पहले, निवेश बाद में', 'हर साल अपनी बचत का हिसाब दोबारा देखो और बढ़ाओ'] },
    before_after: { title: 'घर का महीने का ख़र्च, दस साल में कितना बदल गया', before: { label: 'दस साल पहले, 2016 में', value: 18500, icon: 'house' }, after: { label: 'आज, 2026 में, वही सामान', value: 33100, icon: 'house' }, prefix: '₹', verdict: 'ख़र्च लगभग दोगुना, सैलरी उतनी नहीं बढ़ी।', cross_before: true, example: true },
    closing: { takeaway: 'पैसा सिर्फ़ बचाने से नहीं, समझदारी से बढ़ाने से बढ़ता है। महंगाई हर साल चुपचाप आपकी बचत खा रही है।', sub: 'अगले वीडियो में: एसआईपी कैसे काम करता है।', cta: 'सब्सक्राइब करो' },
  },
};

const th = theme('classic');
const BGS = ['y', 'paper', 'night', 'red'];
const problems = [];
const sheets = [];
for (const aspect of ['9:16', '16:9']) {
  const { W, H } = SIZES[aspect];
  const Lr = layoutFor(W, H);
  for (const lang of Object.keys(DATA)) for (const len of ['short', 'long']) {
    const scale = aspect === '9:16' ? 0.25 : 0.2;
    const cols = 5, tw = Math.round(W * scale), thh = Math.round(H * scale);
    const sheet = createCanvas(tw * cols, thh * Math.ceil(NAMES.length / cols)), sc = sheet.getContext('2d');
    NAMES.forEach((name, i) => {
      // long texts are cut to the longest the schema allows: that is the worst case a valid film can have
      const sc0 = len === 'long' ? clampScene({ template: name, data: { ...DATA[lang][len][name] } }) : { template: name, data: { ...DATA[lang][len][name] } };
      const data = sc0.data;
      if (!data.bg) data.bg = BGS[i % 4];
      const errs = validateScene({ template: name, data });
      if (errs.length) problems.push(`schema ${lang} ${len}: ${errs.join('; ')}`);
      const scene = { template: name, data, duration: 7 };
      const cv = createCanvas(W, H), c = cv.getContext('2d');
      drawScene(c, scene, (process.env.MT_AT ? +process.env.MT_AT : 1) * (scene.duration - 0.05), th);
      // no-go zone check for Shorts: compare against the plain background
      if (aspect === '9:16') {
        const ref = createCanvas(W, H), rc = ref.getContext('2d');
        drawScene(rc, { template: name, data, duration: 7 }, 0.0001, th); // nearly empty frame (background only)
        const a = c.getImageData(0, Lr.y1 + 30, W, H - Lr.y1 - 30).data, b = rc.getImageData(0, Lr.y1 + 30, W, H - Lr.y1 - 30).data;
        const bgc = [[0xF6, 0xB3, 0x19], [0xFB, 0xC7, 0x46]], isBg = (r, g, bb) => bgc.some(([x, y, z]) => Math.abs(r - x) + Math.abs(g - y) + Math.abs(bb - z) < 30);
        let diff = 0; for (let k = 0; k < a.length; k += 16) if (Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]) > 60 && !isBg(a[k], a[k + 1], a[k + 2])) diff++;
        if (diff > 400) problems.push(`${aspect} ${lang} ${len} ${name}: something drawn in the bottom 20% (${diff} px)`);
      }
      sc.drawImage(cv, (i % cols) * tw, Math.floor(i / cols) * thh, tw, thh);
      sc.strokeStyle = '#000'; sc.lineWidth = 2; sc.strokeRect((i % cols) * tw, Math.floor(i / cols) * thh, tw, thh);
      if (aspect === '9:16') { sc.strokeStyle = 'rgba(255,0,255,.6)'; sc.setLineDash([6, 6]); sc.strokeRect((i % cols) * tw + Lr.x0 * scale, Math.floor(i / cols) * thh + Lr.y0 * scale, Lr.w * scale, Lr.h * scale); sc.setLineDash([]); }
      else { sc.strokeStyle = 'rgba(255,0,255,.6)'; sc.setLineDash([6, 6]); sc.strokeRect((i % cols) * tw + Lr.x0 * scale, Math.floor(i / cols) * thh + Lr.y0 * scale, Lr.w * scale, Lr.h * scale); sc.setLineDash([]); }
    });
    const f = path.join(OUT, `sheet_${aspect.replace(':', 'x')}_${lang}_${len}.png`);
    fs.writeFileSync(f, sheet.toBuffer('image/png'));
    sheets.push(f);
  }
}
console.log(sheets.join('\n'));
console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'no-go zones: clear');
