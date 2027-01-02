'use strict';
// Reusable vector icons in the reference style (thick ink outline, flat fills). Each draws centred at (0,0) inside a
// box of height 200, so callers translate and scale: icon(c, name, x, y, size, theme, t).
const { rr } = require('./helpers');

const R = (c) => { c.lineJoin = 'round'; c.lineCap = 'round'; };
const st = (c, col, w = 9) => { c.strokeStyle = col; c.lineWidth = w; c.stroke(); };
const fl = (c, col) => { c.fillStyle = col; c.fill(); };

const ICONS = {
  chai(c, th, t) {
    const g = (a, b, f) => { c.beginPath(); c.moveTo(-a, b); c.lineTo(a, b); c.lineTo(46, 86); c.lineTo(-46, 86); c.closePath(); fl(c, f); };
    g(64, -80, th.paper); g(59, -42, '#B8642B'); c.fillStyle = '#E9A766'; c.fillRect(-58, -46, 116, 14);
    c.beginPath(); c.moveTo(-64, -80); c.lineTo(-46, 86); c.lineTo(46, 86); c.lineTo(64, -80); c.closePath(); st(c, th.ink);
    c.lineWidth = 7; c.globalAlpha = 0.55;
    for (const d of [-22, 22]) { c.beginPath(); for (let i = 0; i <= 10; i++) c[i ? 'lineTo' : 'moveTo'](d + Math.sin(i * 0.7 + t * 4 + d) * 8, -98 - i * 5); c.stroke(); }
    c.globalAlpha = 1;
  },
  coin(c, th) {
    c.beginPath(); c.ellipse(8, 8, 86, 86, 0, 0, 7); fl(c, th.ink);
    c.beginPath(); c.ellipse(0, 0, 86, 86, 0, 0, 7); fl(c, th.y); st(c, th.ink);
    c.beginPath(); c.ellipse(0, 0, 62, 62, 0, 0, 7); st(c, th.ink, 5);
    c.font = '700 84px Poppins, Hind'; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.fillStyle = th.ink; c.fillText('₹', 0, 30);
  },
  house(c, th) {
    c.beginPath(); c.moveTo(-90, -10); c.lineTo(0, -90); c.lineTo(90, -10); c.closePath(); fl(c, th.red); st(c, th.ink);
    rr(c, -70, -12, 140, 104, 6, th.paper, th.ink, 9); rr(c, -20, 30, 40, 62, 4, th.y, th.ink, 7);
  },
  person(c, th) {
    c.beginPath(); c.arc(0, -52, 38, 0, 7); fl(c, th.paper); st(c, th.ink);
    c.beginPath(); c.moveTo(-66, 92); c.quadraticCurveTo(-66, 0, 0, 0); c.quadraticCurveTo(66, 0, 66, 92); c.closePath(); fl(c, th.good); st(c, th.ink);
  },
  phone(c, th) { rr(c, -52, -92, 104, 184, 18, th.ink); rr(c, -40, -74, 80, 136, 8, th.mint); c.beginPath(); c.arc(0, 76, 7, 0, 7); fl(c, th.paper); },
  car(c, th) {
    c.beginPath(); c.moveTo(-90, 30); c.lineTo(-80, -10); c.lineTo(-40, -50); c.lineTo(40, -50); c.lineTo(76, -10); c.lineTo(92, 30); c.closePath(); fl(c, th.red); st(c, th.ink);
    rr(c, -34, -40, 30, 28, 4, th.mint); rr(c, 6, -40, 34, 28, 4, th.mint);
    for (const x of [-50, 50]) { c.beginPath(); c.arc(x, 34, 22, 0, 7); fl(c, th.ink); c.beginPath(); c.arc(x, 34, 9, 0, 7); fl(c, th.paper); }
  },
  wheat(c, th) {
    c.beginPath(); c.moveTo(0, 90); c.lineTo(0, -60); st(c, th.ink, 8);
    for (let i = 0; i < 5; i++) for (const d of [-1, 1]) { c.beginPath(); c.ellipse(d * 18, -70 + i * 26, 12, 22, d * 0.5, 0, 7); fl(c, th.y); st(c, th.ink, 5); }
  },
  fuel(c, th) {
    rr(c, -60, -80, 92, 170, 10, th.red, th.ink, 9); rr(c, -44, -62, 60, 44, 6, th.paper);
    c.beginPath(); c.moveTo(32, -50); c.lineTo(62, -30); c.lineTo(62, 50); c.quadraticCurveTo(62, 70, 46, 60); st(c, th.ink, 9);
  },
  gold(c, th) {
    const bar = (x, y) => { c.beginPath(); c.moveTo(x - 56, y + 28); c.lineTo(x - 38, y - 28); c.lineTo(x + 38, y - 28); c.lineTo(x + 56, y + 28); c.closePath(); fl(c, th.y); st(c, th.ink, 8); };
    bar(-46, 50); bar(46, 50); bar(0, -8);
  },
  chart(c, th) {
    rr(c, -86, -86, 172, 172, 18, th.paper, th.ink, 9);
    c.beginPath(); c.moveTo(-60, 46); c.lineTo(-20, 6); c.lineTo(10, 26); c.lineTo(58, -40); st(c, th.good, 12);
    c.beginPath(); c.moveTo(36, -42); c.lineTo(60, -42); c.lineTo(60, -18); st(c, th.good, 10);
  },
  calendar(c, th) {
    rr(c, -80, -70, 160, 156, 14, th.paper, th.ink, 9); rr(c, -80, -70, 160, 42, 14, th.red);
    c.beginPath(); c.roundRect(-80, -70, 160, 156, 14); st(c, th.ink);
    for (const x of [-40, 40]) { c.beginPath(); c.moveTo(x, -90); c.lineTo(x, -54); st(c, th.ink, 10); }
    for (let r = 0; r < 2; r++) for (let k = 0; k < 3; k++) rr(c, -54 + k * 40, -6 + r * 40, 24, 24, 4, th.ink);
  },
  globe(c, th) {
    c.beginPath(); c.arc(0, 0, 84, 0, 7); fl(c, th.mint); st(c, th.ink);
    c.beginPath(); c.ellipse(0, 0, 36, 84, 0, 0, 7); st(c, th.ink, 6);
    for (const y of [-40, 0, 40]) { c.beginPath(); c.moveTo(-Math.sqrt(84 * 84 - y * y), y); c.lineTo(Math.sqrt(84 * 84 - y * y), y); st(c, th.ink, 6); }
  },
  book(c, th) {
    c.beginPath(); c.moveTo(0, -60); c.quadraticCurveTo(-50, -80, -90, -66); c.lineTo(-90, 72); c.quadraticCurveTo(-50, 58, 0, 78); c.closePath(); fl(c, th.paper); st(c, th.ink);
    c.beginPath(); c.moveTo(0, -60); c.quadraticCurveTo(50, -80, 90, -66); c.lineTo(90, 72); c.quadraticCurveTo(50, 58, 0, 78); c.closePath(); fl(c, th.mint); st(c, th.ink);
  },
  bulb(c, th) {
    c.beginPath(); c.arc(0, -24, 62, Math.PI * 0.8, Math.PI * 2.2); c.lineTo(26, 46); c.lineTo(-26, 46); c.closePath(); fl(c, th.y); st(c, th.ink);
    rr(c, -28, 50, 56, 16, 4, th.ink); rr(c, -22, 72, 44, 14, 4, th.ink);
  },
  clock(c, th, t) {
    c.beginPath(); c.arc(0, 0, 84, 0, 7); fl(c, th.paper); st(c, th.ink);
    c.save(); c.rotate(t * 1.2); c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -58); st(c, th.red, 9); c.restore();
    c.save(); c.rotate(t * 0.1); c.beginPath(); c.moveTo(0, 0); c.lineTo(38, 0); st(c, th.ink, 11); c.restore();
  },
  bank(c, th) {
    c.beginPath(); c.moveTo(-96, -36); c.lineTo(0, -92); c.lineTo(96, -36); c.closePath(); fl(c, th.y); st(c, th.ink);
    for (const x of [-60, -20, 20, 60]) rr(c, x - 11, -30, 22, 96, 4, th.paper, th.ink, 6);
    rr(c, -96, 68, 192, 22, 4, th.ink);
  },
  factory(c, th) {
    c.beginPath(); c.moveTo(-90, 86); c.lineTo(-90, -10); c.lineTo(-40, 20); c.lineTo(-40, -10); c.lineTo(10, 20); c.lineTo(10, -10); c.lineTo(60, 20); c.lineTo(60, -80); c.lineTo(90, -80); c.lineTo(90, 86); c.closePath(); fl(c, th.mint); st(c, th.ink);
  },
  plane(c, th) {
    c.beginPath(); c.moveTo(-96, 6); c.lineTo(80, -8); c.quadraticCurveTo(100, 0, 80, 8); c.lineTo(-96, 18); c.closePath(); fl(c, th.paper); st(c, th.ink, 8);
    c.beginPath(); c.moveTo(-10, 6); c.lineTo(-50, 70); c.lineTo(-24, 70); c.lineTo(30, 8); c.closePath(); fl(c, th.red); st(c, th.ink, 7);
    c.beginPath(); c.moveTo(-10, 0); c.lineTo(-44, -56); c.lineTo(-22, -56); c.lineTo(26, -4); c.closePath(); fl(c, th.red); st(c, th.ink, 7);
  },
  bag(c, th) {
    rr(c, -76, -40, 152, 128, 18, th.y, th.ink, 9);
    c.beginPath(); c.moveTo(-36, -40); c.quadraticCurveTo(-36, -90, 0, -90); c.quadraticCurveTo(36, -90, 36, -40); st(c, th.ink, 9);
  },
  check(c, th) { c.beginPath(); c.arc(0, 0, 84, 0, 7); fl(c, th.good); st(c, th.ink); c.beginPath(); c.moveTo(-38, 2); c.lineTo(-10, 32); c.lineTo(42, -28); st(c, th.paper, 16); },
  cross(c, th) { c.beginPath(); c.arc(0, 0, 84, 0, 7); fl(c, th.red); st(c, th.ink); c.beginPath(); c.moveTo(-32, -32); c.lineTo(32, 32); c.moveTo(32, -32); c.lineTo(-32, 32); st(c, th.paper, 16); },
  warning(c, th) {
    c.beginPath(); c.moveTo(0, -86); c.lineTo(94, 76); c.lineTo(-94, 76); c.closePath(); fl(c, th.y); st(c, th.ink);
    c.beginPath(); c.moveTo(0, -30); c.lineTo(0, 22); st(c, th.ink, 14); c.beginPath(); c.arc(0, 50, 8, 0, 7); fl(c, th.ink);
  },
  train(c, th) {
    rr(c, -76, -84, 152, 150, 26, th.red, th.ink, 9); rr(c, -56, -64, 112, 56, 8, th.mint);
    for (const x of [-40, 40]) { c.beginPath(); c.arc(x, 30, 12, 0, 7); fl(c, th.y); }
    c.beginPath(); c.moveTo(-50, 70); c.lineTo(-74, 96); c.moveTo(50, 70); c.lineTo(74, 96); st(c, th.ink, 9);
  },
  school(c, th) {
    c.beginPath(); c.moveTo(-96, -20); c.lineTo(0, -86); c.lineTo(96, -20); c.closePath(); fl(c, th.red); st(c, th.ink);
    rr(c, -80, -22, 160, 108, 6, th.paper, th.ink, 9); rr(c, -18, 30, 36, 56, 4, th.y, th.ink, 7);
    for (const x of [-56, 40]) rr(c, x, 0, 18, 18, 3, th.mint, th.ink, 4);
  },
  heart(c, th) {
    c.beginPath(); c.moveTo(0, 80); c.bezierCurveTo(-110, 10, -70, -90, 0, -36); c.bezierCurveTo(70, -90, 110, 10, 0, 80); fl(c, th.red); st(c, th.ink);
  },
  flag(c, th) {
    c.beginPath(); c.moveTo(-70, 96); c.lineTo(-70, -90); st(c, th.ink, 10);
    rr(c, -66, -86, 140, 30, 2, '#FF9933'); rr(c, -66, -56, 140, 30, 2, '#FFFFFF'); rr(c, -66, -26, 140, 30, 2, '#138808');
    c.beginPath(); c.arc(4, -41, 10, 0, 7); st(c, '#000080', 4);
    c.beginPath(); c.rect(-66, -86, 140, 90); st(c, th.ink, 6);
  },
};
const NAMES = Object.keys(ICONS);
const has = (n) => Object.prototype.hasOwnProperty.call(ICONS, n);
function icon(c, name, x, y, size, th, t = 0, rot = 0) {
  if (size <= 0) return;
  const fn = ICONS[has(name) ? name : 'bulb'];
  c.save(); c.translate(x, y); if (rot) c.rotate(rot); c.scale(size / 200, size / 200); R(c); fn(c, th, t); c.restore();
}
// an icon that fits some words (a scene with no picture of its own): never the ₹ note unless it is about money
const GUESS = [
  [/₹|rupa?y|rupee|paisa|paise|\bprice|kharch|cost|kimat|keemat|salary|\bemi\b|\bloan|interest|byaaj|tax|gst|budget|mehngai|inflation/i, 'coin'],
  [/\bgold\b|\bsona\b|सोना/i, 'gold'], [/plane|flight|crash|vimaan|विमान|aircraft/i, 'plane'], [/\btrain|rail/i, 'train'],
  [/army|fauj|sainik|war\b|yuddh|border|azad hind|\bina\b|flag|jhanda|desh|nation|independence|azadi/i, 'flag'],
  [/world|duniya|globe|country|countries|kashmir|map|\bloc\b|china|pakistan/i, 'globe'],
  [/\bai\b|phone|mobile|digital|internet|deepfake|computer|online|app\b/i, 'phone'],
  [/school|padhai|student|exam|shiksha/i, 'school'], [/bank|\brbi\b|\bfd\b/i, 'bank'], [/factory|industry|company|udyog/i, 'factory'],
  [/book|history|itihaas|commission|report|file|documents?|law|kanoon|constitution/i, 'book'],
  [/\b1[0-9]{3}\b|\b20[0-9]{2}\b|saal|year|date|taarikh|calendar/i, 'calendar'], [/clock|time|samay|minute|hour|ghante/i, 'clock'],
  [/house|ghar|makaan|property/i, 'house'], [/\bcar\b|gaadi|vehicle/i, 'car'], [/chai|tea/i, 'chai'], [/petrol|diesel|fuel|oil/i, 'fuel'],
  [/wheat|gehu|farm|kisan|crop|food|khana/i, 'wheat'], [/health|heart|dil|hospital|doctor/i, 'heart'], [/people|log|population|aabadi|person/i, 'person'],
  [/danger|warning|scam|ghotala|fraud|khatra|alert/i, 'warning'],
];
function guessIcon(text) { const t = String(text || ''); const hit = GUESS.find(([re]) => re.test(t)); return hit ? hit[1] : 'bulb'; }
module.exports = { icon, NAMES, has, guessIcon };
