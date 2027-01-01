'use strict';
// Every number a motion film shows that comes from arithmetic is calculated here, not by the AI.
// The AI writes the inputs (amount, rate, years…) in scene.calc, and refers to the results in the scene's data:
//   a number field "=v"  or "=v[2]"            -> the result (rounded for display)
//   inside text     "{v}" or "{v[2]}"          -> the result formatted the Indian way (1,23,456)
//   "{v|lakh}"                                  -> 2.5 lakh / 1.2 crore
// Real-world facts (a price, a population) are not calculated: they need a source URL instead.

const r2 = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const pct = (x) => +x / 100;
const list = (v) => (Array.isArray(v) ? v.map(Number) : [Number(v)]);

const FNS = {
  // what `amount` today is worth after `years` of `rate`% inflation (in today's money)
  inflation_value: ({ amount, rate, years }) => list(years).map((y) => r2(+amount / Math.pow(1 + pct(rate), y), 0)),
  // what `amount` grows to at `rate`% a year, compounded yearly
  compound_growth: ({ amount, rate, years }) => list(years).map((y) => r2(+amount * Math.pow(1 + pct(rate), y), 0)),
  // price of something after years of rate% inflation (the same as compound growth, named for clarity)
  future_price: ({ price, rate, years }) => list(years).map((y) => r2(+price * Math.pow(1 + pct(rate), y), +price < 1000 ? 2 : 0)),
  // years for money to halve (inflation) or double (growth): 72 ÷ rate
  rule_of_72: ({ rate }) => r2(72 / +rate, 1),
  // monthly EMI on a loan; also total paid and total interest
  emi: ({ principal, annual_rate, years }) => {
    const n = Math.round(+years * 12), i = pct(annual_rate) / 12, P = +principal;
    const e = i ? (P * i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1) : P / n;
    return { emi: r2(e, 0), total: r2(e * n, 0), interest: r2(e * n - P, 0), months: n };
  },
  // value of a monthly SIP after years at rate% a year (monthly compounding, paid at the start of each month)
  sip_value: ({ monthly, rate, years }) => list(years).map((y) => {
    const n = Math.round(y * 12), i = pct(rate) / 12, M = +monthly;
    return r2(i ? M * ((Math.pow(1 + i, n) - 1) / i) * (1 + i) : M * n, 0);
  }),
  invested: ({ monthly, years }) => list(years).map((y) => r2(+monthly * Math.round(y * 12), 0)),
  percent_change: ({ from, to }) => r2(((+to - +from) / +from) * 100, 1),
  percent_of: ({ part, whole }) => r2((+part / +whole) * 100, 1),
  ratio: ({ a, b }) => r2(+a / +b, 2),
  multiply: ({ a, b }) => r2(+a * +b, 2),
  divide: ({ a, b }) => r2(+a / +b, 2),
  add: ({ values }) => r2(list(values).reduce((s, x) => s + x, 0), 2),
  subtract: ({ a, b }) => r2(+a - +b, 2),
  // how many items of `price` fit in `budget` (whole items)
  how_many: ({ budget, price }) => Math.floor(+budget / +price + 1e-9),
  years_between: ({ from, to }) => +to - +from,
};
const NAMES = Object.keys(FNS);
const HELP = `inflation_value {amount, rate, years:[…]} · compound_growth {amount, rate, years:[…]} · future_price {price, rate, years:[…]} · rule_of_72 {rate} · emi {principal, annual_rate, years} → .emi .total .interest · sip_value {monthly, rate, years:[…]} · invested {monthly, years:[…]} · percent_change {from, to} · percent_of {part, whole} · ratio {a, b} · multiply {a, b} · divide {a, b} · add {values:[…]} · subtract {a, b} · how_many {budget, price} · years_between {from, to}`;

function run(calcs) {
  const vals = {}, errors = [];
  for (const cdef of Array.isArray(calcs) ? calcs : []) {
    const fn = FNS[cdef && cdef.fn];
    if (!cdef || !/^[a-z]\w{0,15}$/i.test(cdef.id || '')) { errors.push(`calc: each entry needs an id (letters, e.g. "v")`); continue; }
    if (!fn) { errors.push(`calc ${cdef.id}: unknown fn "${cdef.fn}" (use: ${NAMES.join(', ')})`); continue; }
    try {
      // arguments may refer to earlier results: "=v[1]"
      const args = JSON.parse(JSON.stringify(cdef.args || {}), (k, v) => (typeof v === 'string' && /^=/.test(v) ? lookup(vals, v.slice(1)) : v));
      const out = fn(args);
      const bad = (x) => typeof x === 'number' && !Number.isFinite(x);
      if (bad(out) || (Array.isArray(out) && out.some(bad)) || (out && typeof out === 'object' && !Array.isArray(out) && Object.values(out).some(bad))) throw new Error('result is not a number (check the inputs)');
      vals[cdef.id] = out;
    } catch (e) { errors.push(`calc ${cdef.id}: ${e.message}`); }
  }
  return { vals, errors };
}
// "v", "v[2]", "e.emi"
function lookup(vals, ref) {
  const m = /^([a-z]\w*)(?:\[(\d+)\]|\.(\w+))?$/i.exec(String(ref).trim());
  if (!m || !(m[1] in vals)) throw new Error(`unknown calc result "${ref}"`);
  let v = vals[m[1]];
  if (m[2] != null) { if (!Array.isArray(v) || v[+m[2]] == null) throw new Error(`"${ref}": no such entry`); v = v[+m[2]]; }
  if (m[3] != null) { if (!v || typeof v !== 'object' || v[m[3]] == null) throw new Error(`"${ref}": no such field`); v = v[m[3]]; }
  if (typeof v !== 'number') throw new Error(`"${ref}" is a list; pick one entry like ${m[1]}[0]`);
  return v;
}
function fmt(v, how) {
  if (how === 'lakh') { const a = Math.abs(v); if (a >= 1e7) return `${+(v / 1e7).toFixed(a >= 1e9 ? 0 : 1)} crore`; if (a >= 1e5) return `${+(v / 1e5).toFixed(1)} lakh`; }
  return v.toLocaleString('en-IN', { maximumFractionDigits: Math.abs(v) < 10 ? 1 : 0 });
}
// replace references in a scene's data (and narration) with the calculated values
function apply(scene) {
  const { vals, errors } = run(scene.calc);
  const fill = (x) => {
    if (typeof x === 'string') {
      if (/^=[a-z]\w*(\[\d+\]|\.\w+)?$/i.test(x.trim())) { try { return lookup(vals, x.trim().slice(1)); } catch (e) { errors.push(e.message); return x; } }
      return x.replace(/\{([a-z]\w*(?:\[\d+\]|\.\w+)?)(?:\|(\w+))?\}/gi, (all, ref, how) => { try { return fmt(lookup(vals, ref), how); } catch (e) { errors.push(e.message); return all; } });
    }
    if (Array.isArray(x)) return x.map(fill);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fill(v)]));
    return x;
  };
  return { scene: { ...scene, data: fill(scene.data || {}), narration: fill(scene.narration || ''), ...(scene.voice != null ? { voice: fill(scene.voice) } : {}) }, errors, vals };
}
module.exports = { FNS, NAMES, HELP, run, apply, lookup };
