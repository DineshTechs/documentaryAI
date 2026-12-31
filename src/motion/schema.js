'use strict';
// What the AI may put in a motion film: one of the 10 templates per scene, with these fields and text lengths.
// The limits are what the layouts are tested with (tests/motion-templates.js renders every template at the longest
// allowed text), so a valid scene always fits on screen.
const { NAMES: ICON_NAMES } = require('./icons');

const T = (max, opt = false) => ({ type: 'text', max, opt });
const N = (opt = false, min = -1e15, max = 1e15) => ({ type: 'number', opt, min, max });
const NT = (max, opt = false) => ({ type: 'numtext', max, opt }); // a number, or a short text such as "₹2.5 lakh"
const ICON = (opt = true) => ({ type: 'icon', opt });
const BOOL = { type: 'bool', opt: true };
const ARR = (item, min, max, opt = false) => ({ type: 'array', item, min, max, opt });
const OBJ = (fields, opt = false) => ({ type: 'object', fields, opt });
const ENUM = (values, opt = true) => ({ type: 'enum', values, opt });
const EXAMPLE = { type: 'example', opt: true }; // true, or a short text: "Example: 6% saalana mehngai"
const common = { bg: ENUM(['y', 'paper', 'night', 'red']), footnote: T(70, true), example: EXAMPLE };
const money = { prefix: T(4, true), suffix: T(14, true), short: BOOL, decimals: N(true, 0, 3) };

const TEMPLATES = {
  hook: { headline: T(60), highlight: ARR({ type: 'number', min: 0, max: 30 }, 0, 4, true), sub: T(50, true), bottom: T(40, true),
    visual: OBJ({ type: ENUM(['note', 'icon']), icon: ICON(), value: T(6, true), value_after: T(6, true) }, true), ...common },
  quantity: { title: T(50, true), chip_before: T(16, true), chip_after: T(16, true), icon: ICON(false), from: N(false, 0, 20), to: N(false, 0, 20), unit: T(12, true), left_label: T(20, true), ...common },
  line_chart: { title: T(50), subtitle: T(60, true), points: ARR(OBJ({ x: T(10), y: N() }), 2, 8), highlight: ARR({ type: 'number', min: 0, max: 7 }, 0, 4, true), character: BOOL, ...money, ...common },
  bar_compare: { title: T(50), subtitle: T(60, true), bars: ARR(OBJ({ label: T(22), value: N(), tone: ENUM(['bad', 'good', 'neutral']) }), 2, 4), ...money, ...common },
  formula: { title: T(50), subtitle: T(60, true), terms: ARR(OBJ({ text: T(10), sub: T(16, true) }), 2, 5), result: T(18), result_sub: T(40, true), ...common },
  timeline: { title: T(50), subtitle: T(60, true), events: ARR(OBJ({ date: T(12), text: T(48) }), 3, 6), ...common },
  fact_card: { kicker: T(24, true), value: NT(16), label: T(70), source: T(60), icon: ICON(), ...money, ...common },
  list: { title: T(50), subtitle: T(60, true), items: ARR({ type: 'item' }, 3, 5), numbered: BOOL, ...common },
  before_after: { title: T(50), subtitle: T(60, true), before: OBJ({ label: T(28), value: NT(14), icon: ICON() }), after: OBJ({ label: T(28), value: NT(14), icon: ICON() }), verdict: T(50, true), cross_before: BOOL, ...money, ...common },
  closing: { takeaway: T(80), sub: T(60, true), cta: T(24, true), icon: ICON(), value: T(6, true), ...common },
};
const ITEM_MAX = 60;
const NAMES = Object.keys(TEMPLATES);

// check one value against its field definition; errors go into `errs` as "scene 3 (bar_compare).bars[1].label: …"
function check(def, v, where, errs) {
  if (v === undefined || v === null || v === '') { if (!def.opt) errs.push(`${where}: missing`); return; }
  switch (def.type) {
    case 'text': if (typeof v !== 'string') errs.push(`${where}: must be text`); else if ([...v].length > def.max) errs.push(`${where}: too long (${[...v].length} characters, max ${def.max}): "${v}"`); break;
    case 'number': if (typeof v !== 'number' || !Number.isFinite(v)) errs.push(`${where}: must be a number (not text): ${JSON.stringify(v)}`); else if (v < (def.min ?? -1e15) || v > (def.max ?? 1e15)) errs.push(`${where}: ${v} is outside ${def.min}..${def.max}`); break;
    case 'numtext': if (typeof v === 'number') { if (!Number.isFinite(v)) errs.push(`${where}: not a number`); } else if (typeof v !== 'string') errs.push(`${where}: must be a number or short text`); else if ([...v].length > def.max) errs.push(`${where}: too long (max ${def.max})`); break;
    case 'icon': if (typeof v !== 'string' || !ICON_NAMES.includes(v)) errs.push(`${where}: unknown icon "${v}" (use one of: ${ICON_NAMES.join(', ')})`); break;
    case 'bool': if (typeof v !== 'boolean') errs.push(`${where}: must be true or false`); break;
    case 'enum': if (!def.values.includes(v)) errs.push(`${where}: must be one of ${def.values.join(', ')}`); break;
    case 'example': if (!(v === true || v === false || (typeof v === 'string' && [...v].length <= 60))) errs.push(`${where}: true, or a text up to 60 characters`); break;
    case 'item': { const tx = typeof v === 'string' ? v : v && v.text; if (typeof tx !== 'string' || !tx) errs.push(`${where}: text missing`); else if ([...tx].length > ITEM_MAX) errs.push(`${where}: too long (max ${ITEM_MAX})`); if (v && typeof v === 'object' && v.icon && !ICON_NAMES.includes(v.icon)) errs.push(`${where}.icon: unknown icon "${v.icon}"`); break; }
    case 'array':
      if (!Array.isArray(v)) { errs.push(`${where}: must be a list`); break; }
      if (v.length < def.min || v.length > def.max) errs.push(`${where}: needs ${def.min}-${def.max} entries (has ${v.length})`);
      v.forEach((x, i) => check(def.item, x, `${where}[${i}]`, errs));
      break;
    case 'object':
      if (typeof v !== 'object' || Array.isArray(v)) { errs.push(`${where}: must be an object`); break; }
      for (const [k, d] of Object.entries(def.fields)) check(d, v[k], `${where}.${k}`, errs);
      for (const k of Object.keys(v)) if (!def.fields[k]) errs.push(`${where}.${k}: unknown field`);
      break;
    default: break;
  }
}
function validateScene(sc, i = 0) {
  const errs = [];
  const where = `scene ${i + 1}${sc && sc.template ? ` (${sc.template})` : ''}`;
  if (!sc || typeof sc !== 'object') return [`${where}: not an object`];
  const defs = TEMPLATES[sc.template];
  if (!defs) return [`${where}: unknown template "${sc.template}" (use one of: ${NAMES.join(', ')})`];
  const d = sc.data || {};
  for (const [k, def] of Object.entries(defs)) check(def, d[k], `${where}.data.${k}`, errs);
  for (const k of Object.keys(d)) if (!defs[k]) errs.push(`${where}.data.${k}: unknown field for ${sc.template}`);
  // template-specific rules
  if (sc.template === 'quantity' && d.from === d.to) errs.push(`${where}.data: "from" and "to" must differ`);
  if (sc.template === 'line_chart' && Array.isArray(d.highlight) && Array.isArray(d.points)) d.highlight.forEach((h) => { if (h >= d.points.length) errs.push(`${where}.data.highlight: ${h} is not a point number`); });
  return errs;
}

// shorten every text to its limit (the test uses this to render the longest allowed text)
function clamp(defs, d) {
  const out = { ...d };
  for (const [k, def] of Object.entries(defs)) {
    const v = out[k];
    if (v == null) continue;
    if (def.type === 'text' && typeof v === 'string') out[k] = [...v].slice(0, def.max).join('');
    else if (def.type === 'numtext' && typeof v === 'string') out[k] = [...v].slice(0, def.max).join('');
    else if (def.type === 'item') out[k] = typeof v === 'string' ? [...v].slice(0, ITEM_MAX).join('') : { ...v, text: [...v.text].slice(0, ITEM_MAX).join('') };
    else if (def.type === 'array' && Array.isArray(v)) out[k] = v.slice(0, def.max).map((x) => (def.item.type === 'object' ? clamp(def.item.fields, x) : def.item.type === 'item' ? clamp({ x: def.item }, { x }).x : x));
    else if (def.type === 'object' && typeof v === 'object') out[k] = clamp(def.fields, v);
    else if (def.type === 'example' && typeof v === 'string') out[k] = [...v].slice(0, 60).join('');
  }
  return out;
}
const clampScene = (sc) => ({ ...sc, data: clamp(TEMPLATES[sc.template], sc.data || {}) });

module.exports = { TEMPLATES, NAMES, ICON_NAMES, validateScene, clampScene, ITEM_MAX };
