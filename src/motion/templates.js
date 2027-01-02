'use strict';
// The 10 scene templates. The AI never writes drawing code: it picks a template and fills its data (see schema.js).
// Each template is a pure function draw(ctx, data, t, duration, theme): any frame can be drawn on its own.
// Layouts are designed for both 9:16 (Shorts) and 16:9, inside the safe area; all text is fitted (shrinks, then
// wraps) so it never overlaps or leaves the safe area.
const H_ = require('./helpers');
const { cl, lerp, out, io, back, s, bg, rr, tx, width, fit, words, label, chip, popIn, note, stagger, inr } = H_;
const { layoutOf, sceneColors } = require('./layout');
const { icon, guessIcon } = require('./icons');
const { font } = require('./fonts');

// ---------------------------------------------------------------- shared pieces
const num = (v, d = {}) => `${d.prefix || ''}${typeof v === 'number' ? inr(v, { decimals: d.decimals ?? (Math.abs(v) < 10 && v % 1 ? 1 : 0), short: d.short }) : v}${d.suffix || ''}`;
function colors(c, data, th) { const col = sceneColors(th, data.bg); bg(c, col.bg); return col; }
// headline at the top of the safe area; returns the y below it
function header(c, L, title, sub, t, col, { t0 = 0.3, size, maxLines = 2, w = L.w, x = L.x0, al = 'left', y: y0 } = {}) {
  let y = y0 != null ? y0 : L.y0 + (L.tall ? 60 : 40) * L.u;
  if (title) {
    const b = fit(c, title, w, { size: (size || (L.tall ? 96 : 80)) * L.u, minSize: 50 * L.u, maxLines });
    y += b.size * 0.9;
    y = words(c, b, al === 'center' ? x + w / 2 : x, y, col.text, t, t0, al) + b.lineH * 0.25;
  }
  if (sub) {
    const b = fit(c, sub, w, { size: (L.tall ? 50 : 42) * L.u, minSize: 32 * L.u, maxLines: 2, weight: 500 });
    y += b.size * 1.25;
    y = label(c, b, al === 'center' ? x + w / 2 : x, y, col.accent, s(t, t0 + 0.6, 0.4), al) + b.lineH * 0.2;
  }
  return y + 20 * L.u;
}
// small grey line at the bottom of the safe area: "Example: …" or "Source: …"
function footnote(c, L, text, t, col, t0 = 1) {
  if (!text) return L.y1;
  const b = fit(c, text, L.w, { size: 34 * L.u, minSize: 24 * L.u, maxLines: 2, weight: 500 });
  const y = L.y1 - (b.lines.length - 1) * b.lineH;
  c.globalAlpha = 0.8 * s(t, t0, 0.4);
  label(c, b, L.cx, y, col.text, 1, 'center');
  c.globalAlpha = 1;
  return y - b.size * 1.2;
}
const footText = (d) => [d.example ? `Example${d.example === true ? '' : `: ${d.example}`}` : '', d.footnote || ''].filter(Boolean).join(' · ');
function sunburst(c, L, t, colr) {
  c.save(); c.translate(L.W / 2, L.tall ? L.H * 0.47 : L.H * 0.5); c.rotate(t * 0.04); c.fillStyle = colr;
  const R = Math.hypot(L.W, L.H);
  for (let i = 0; i < 14; i++) { c.rotate(Math.PI / 7); c.beginPath(); c.moveTo(0, 0); c.lineTo(-R * 0.08, R); c.lineTo(R * 0.08, R); c.fill(); }
  c.restore();
}
// the hero visual of a scene: the note character (theme), or an icon
function hero(c, th, v, x, y, size, t, p, mood = 1) {
  if (p <= 0) return;
  if ((v.type || 'icon') === 'note' && th.character === 'note') note(c, x, y, (size / 760) * p, Math.sin(t * 5) * 0.02, mood, t, th, v.value || '100');
  else icon(c, v.icon || (v.type === 'note' ? 'coin' : 'bulb'), x, y, size * 0.55 * p, th, t);
}

// ---------------------------------------------------------------- 1. hook
// {headline, highlight?: [word numbers, 0-based], sub?, visual?: {type:'note'|'icon', icon, value, value_after}, bottom?}
function hook(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, d, th);
  if (col.key === 'y') sunburst(c, L, t, th.burst);
  const hi = Object.fromEntries((d.highlight || []).map((k) => [k, col.accent]));
  // no visual given: an icon that fits the words (the ₹ note only when a scene asks for it)
  const v = d.visual || { type: 'icon', icon: guessIcon(`${d.headline || ''} ${d.sub || ''} ${d.bottom || ''}`) };
  const change = D * 0.35;
  if (L.tall) {
    const b = fit(c, d.headline, L.w, { size: 128 * L.u, minSize: 60 * L.u, maxLines: 4, maxH: L.h * 0.34 });
    let y = L.y0 + 60 + b.size;
    y = words(c, b, L.x0, y, col.text, t, -0.3, 'left', hi);
    if (d.sub) { const sb = fit(c, d.sub, L.w, { size: 84 * L.u, minSize: 44 * L.u, maxLines: 2 }); y = words(c, sb, L.x0, y + sb.size * 1.25, col.accent, t, 0.9); }
    const k = v.value_after ? lerp(1, 0.62, io(s(t, change, 1.2))) : 1;
    const bb = d.bottom ? fit(c, d.bottom, L.w, { size: 80 * L.u, minSize: 44 * L.u, maxLines: 2 }) : null;
    const top = y + 60, bottomText = bb ? bb.lineH * bb.lines.length + 60 * L.u : 40;
    const room = L.y1 - bottomText - top, size = Math.min(L.w * 0.86, room * 1.6);
    const cy = top + room / 2;
    if (v.value_after && t > change) { c.setLineDash([26, 22]); rr(c, L.cx - size * 0.56, cy - size * 0.3, size * 1.12, size * 0.6, 38, null, col.text, 6); c.setLineDash([]); }
    const val = v.value_after && t > change + 0.6 ? v.value_after : v.value;
    hero(c, th, { ...v, value: val }, L.cx, cy, size * k, t, back(0.7 + 0.3 * s(t, 0, 0.4)), v.value_after && t > change ? -1 : 1);
    if (bb) words(c, bb, L.cx, L.y1 - bb.lineH * (bb.lines.length - 1), col.text, t, Math.min(D * 0.6, 2.7), 'center');
  } else {
    const colW = L.w * 0.52;
    const b = fit(c, d.headline, colW, { size: 112 * L.u, minSize: 54 * L.u, maxLines: 4, maxH: L.h * 0.5 });
    let y = L.cy - (b.lines.length * b.lineH) / 2 + b.size * 0.6 - (d.sub ? 50 : 0);
    y = words(c, b, L.x0, y, col.text, t, -0.3, 'left', hi);
    if (d.sub) { const sb = fit(c, d.sub, colW, { size: 72 * L.u, minSize: 42 * L.u, maxLines: 2 }); y = words(c, sb, L.x0, y + sb.size * 1.3, col.accent, t, 0.9); }
    if (d.bottom) { const bb = fit(c, d.bottom, colW, { size: 54 * L.u, minSize: 36 * L.u, maxLines: 2 }); words(c, bb, L.x0, y + bb.size * 1.8, col.text, t, Math.min(D * 0.6, 2.7)); }
    const k = v.value_after ? lerp(1, 0.66, io(s(t, change, 1.2))) : 1;
    const size = Math.min(L.w * 0.42, L.h * 1.3);
    const cx = L.x0 + colW + (L.w - colW) / 2 + 20;
    const val = v.value_after && t > change + 0.6 ? v.value_after : v.value;
    hero(c, th, { ...v, value: val }, cx, L.cy, size * k, t, back(0.7 + 0.3 * s(t, 0, 0.4)), v.value_after && t > change ? -1 : 1);
  }
}

// ---------------------------------------------------------------- 2. quantity
// {title?, chip_before?, chip_after?, icon, from, to, unit, left_label, footnote?, example?}
function quantity(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, d, th);
  const quick = D < 4; // a short scene: the same story, faster, so the change is still seen before the cut
  const F = quick ? D * 0.4 : Math.max(1.8, D * 0.45); // when the count changes
  const from = Math.max(0, Math.min(20, Math.round(+d.from || 0))), to = Math.max(0, Math.min(20, Math.round(+d.to || 0)));
  const n = Math.max(from, to);
  let y = L.y0 + 30 * L.u;
  if (d.chip_before || d.chip_after) {
    const p = t < F ? back(s(t, 0.4, 0.4)) : back(s(t, F, 0.45));
    chip(c, t < F ? (d.chip_before || '') : (d.chip_after || ''), L.cx, y + 50 * L.u, (t < F ? d.chip_before : d.chip_after) ? p : 0, t < F ? col.text : th.red, col.bg, 46 * L.u);
    y += 130 * L.u;
  }
  if (d.title) y = header(c, L, d.title, null, t, col, { maxLines: 2, size: L.tall ? 72 : 64, y }) - 10;
  c.fillStyle = col.text; c.fillRect(L.x0, y, L.w, 8 * L.u); y += 30 * L.u;
  const bottom = footnote(c, L, footText(d), t, col, 1) - (L.tall ? 170 : 110) * L.u;
  const cols = L.tall ? (n > 12 ? 5 : n > 6 ? 4 : 3) : Math.min(10, Math.max(4, Math.ceil(n / 2)));
  const rows = Math.max(1, Math.ceil(n / cols));
  const cw = L.w / cols, chh = Math.min((bottom - y) / rows, cw * 1.45);
  const size = Math.min(cw * 0.78, chh * 0.82);
  let shown = 0;
  for (let i = 0; i < n; i++) {
    const x = L.x0 + cw * (i % cols + 0.5), yy = y + chh * (Math.floor(i / cols) + 0.5);
    const enters = i < from ? (quick ? 0.25 : 0.6) + i * Math.min(0.17, Math.max(0.02, (F - (quick ? 0.5 : 1)) / Math.max(1, from))) : F + (quick ? 0.2 : 0.5) + (i - from) * Math.min(0.2, (D - F - 1.5) / Math.max(1, to - from));
    const gapOut = quick ? Math.min(0.12, Math.max(0.02, (D - F - 0.9) / Math.max(1, from - to))) : Math.min(0.26, Math.max(0.08, (D - F - 2.2) / Math.max(1, from - to)));
    const leaves = i >= to && i < from ? F + (quick ? 0.2 : 0.6) + (from - 1 - i) * gapOut : Infinity;
    if (leaves !== Infinity && t > leaves) {
      const dt = t - leaves;
      c.setLineDash([12, 12]); rr(c, x - size * 0.32, yy - size * 0.47, size * 0.64, size * 0.94, 14, null, col.dark ? th.grid : '#C9BD9E', 5); c.setLineDash([]);
      if (dt < 1.2) icon(c, d.icon, x + dt * 60, yy - 260 * dt + 1500 * dt * dt, size, th, t, dt * 2.5);
      continue;
    }
    const p = back(s(t, enters, 0.35));
    if (t > enters) shown++;
    icon(c, d.icon, x, yy, size * p, th, t);
  }
  const counted = t < F ? Math.min(shown, from) : shown;
  c.globalAlpha = s(t, 0.6, 0.3);
  const ly = bottom + (L.tall ? 120 : 80) * L.u;
  const lb = fit(c, d.left_label || '', L.w * 0.55, { size: (L.tall ? 84 : 64) * L.u, minSize: 40 * L.u, maxLines: 1 });
  label(c, lb, L.x0, ly, col.text, 1, 'left', 700);
  const right = `${counted} ${d.unit || ''}`.trim();
  const rb = fit(c, right, L.w * 0.42, { size: (L.tall ? 150 : 110) * L.u, minSize: 50 * L.u, maxLines: 1 });
  label(c, rb, L.x1, ly + 6 * L.u, counted !== from && t > F ? th.red : th.good, 1, 'right', 700);
  c.globalAlpha = 1;
}

// ---------------------------------------------------------------- 3. line_chart
// {title, subtitle?, points: [{x: label, y: number}], prefix?, suffix?, highlight?: [indices], footnote?, example?, character?: bool}
function line_chart(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, { bg: d.bg || 'night', ...d }, th);
  const pts = (d.points || []).slice(0, 8);
  const top = header(c, L, d.title, d.subtitle, t, col);
  const bottom = footnote(c, L, footText(d), t, col, 1.2) - (L.tall ? 90 : 70) * L.u;
  const left = L.x0 + (L.tall ? 50 : 40) * L.u, right = L.x1 - (L.tall ? 30 : 60) * L.u;
  const ys = pts.map((p) => +p.y);
  const maxY = Math.max(...ys, 0) * 1.12 || 1, minY = Math.min(0, ...ys);
  const chartTop = top + (L.tall ? 160 : 90) * L.u;
  const X = (i) => left + (pts.length > 1 ? (i / (pts.length - 1)) * (right - left) : (right - left) / 2);
  const V = (v) => bottom - ((v - minY) / (maxY - minY)) * (bottom - chartTop);
  const p0 = out(s(t, 0.7, 0.6));
  c.strokeStyle = col.dark ? th.grid : '#C9BD9E'; c.lineWidth = 5 * L.u; c.beginPath(); c.moveTo(left, bottom); c.lineTo(left + (right - left) * p0, bottom); c.stroke();
  const drawEnd = Math.max(1.6, D * 0.7);
  const prog = io(s(t, 1.2, drawEnd - 1.2)) * (pts.length - 1);
  if (pts.length > 1) {
    const path = () => { c.moveTo(X(0), V(ys[0])); for (let i = 1; i <= Math.floor(prog); i++) c.lineTo(X(i), V(ys[i])); const f = prog % 1, i0 = Math.floor(prog); if (f > 0 && i0 + 1 < pts.length) c.lineTo(lerp(X(i0), X(i0 + 1), f), lerp(V(ys[i0]), V(ys[i0 + 1]), f)); };
    c.beginPath(); path(); const endX = lerp(X(Math.floor(prog)), X(Math.min(pts.length - 1, Math.floor(prog) + 1)), prog % 1);
    c.lineTo(endX, bottom); c.lineTo(X(0), bottom); c.closePath(); c.fillStyle = col.dark ? th.fill : 'rgba(0,0,0,0.06)'; c.fill();
    c.beginPath(); path(); c.strokeStyle = col.dark ? th.y : th.red; c.lineWidth = 16 * L.u; c.lineCap = 'round'; c.lineJoin = 'round'; c.stroke(); c.lineCap = 'butt';
  }
  if (d.character && th.character === 'note' && pts.length > 1) {
    const i0 = Math.floor(prog), f = prog % 1, i1 = Math.min(pts.length - 1, i0 + 1);
    const v = lerp(ys[i0], ys[i1], f), k = 0.3 * Math.sqrt(Math.max(0.15, v / (Math.max(...ys) || 1))) * L.u;
    note(c, Math.min(L.x1 - 400 * k, Math.max(L.x0 + 400 * k, lerp(X(i0), X(i1), f) - 100 * L.u)), Math.max(chartTop + 220 * k, V(v) - 1100 * k), k, 0.1 * Math.sin(t * 8), v < ys[0] ? -1 : 1, t, th, String(Math.round(v)));
  }
  const hl = new Set(d.highlight && d.highlight.length ? d.highlight : [0, pts.length - 1]);
  // x labels: all if they fit, else only the highlighted ones (and first/last)
  const slot = pts.length > 1 ? (right - left) / (pts.length - 1) : right - left;
  const xMax = pts.reduce((m, p) => Math.max(m, width(c, String(p.x), (L.tall ? 42 : 36) * L.u, 500)), 0);
  const allX = xMax <= slot * 0.7;
  const showX = (i) => allX || hl.has(i) || i === 0 || i === pts.length - 1;
  const vz = (L.tall ? 64 : 54) * L.u, xz = (L.tall ? 42 : 36) * L.u;
  pts.forEach((p, i) => {
    const at = 1.2 + (pts.length > 1 ? (i / (pts.length - 1)) * (drawEnd - 1.2) : 0);
    const q = back(s(t, at, 0.4)); if (q <= 0) return;
    const al = i === 0 && pts.length > 1 ? 'left' : i === pts.length - 1 && pts.length > 1 ? 'right' : 'center';
    if (showX(i)) { const xl = fit(c, String(p.x), allX ? slot * 0.95 : slot * 1.8, { size: xz, minSize: 22 * L.u, maxLines: 1, weight: 500 }); label(c, xl, X(i) + (al === 'left' ? -10 : al === 'right' ? 10 : 0), bottom + xz * 1.5, col.text, q, al); }
    c.fillStyle = th.red; c.beginPath(); c.arc(X(i), V(ys[i]), 18 * L.u * q, 0, 7); c.fill();
    if (hl.has(i)) {
      const txt = num(ys[i], d), w = width(c, txt, vz);
      let lx = X(i) + (al === 'right' ? -w - 24 * L.u : 24 * L.u);
      lx = Math.min(Math.max(lx, L.x0), L.x1 - w);
      const ly = Math.max(chartTop - 20 * L.u, V(ys[i]) - 34 * L.u);
      c.globalAlpha = s(t, at + 0.2, 0.4); tx(c, txt, lx, ly, vz, col.text); c.globalAlpha = 1;
    }
  });
}

// ---------------------------------------------------------------- 4. bar_compare
// {title, subtitle?, bars: [{label, value, tone?: 'bad'|'good'|'neutral'}] (2-4), prefix?, suffix?, footnote?, example?}
function bar_compare(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, d, th);
  const bars = (d.bars || []).slice(0, 4);
  const top = header(c, L, d.title, d.subtitle, t, col) + 30 * L.u;
  const bottom = footnote(c, L, footText(d), t, col, 1) - (L.tall ? 120 : 90) * L.u;
  const max = Math.max(...bars.map((b) => +b.value), 1);
  const n = bars.length, gap = (L.tall ? 50 : 70) * L.u;
  const bw = Math.min((L.w - gap * (n - 1)) / n, L.tall ? 420 * L.u : 360 * L.u);
  const x0 = L.cx - (bw * n + gap * (n - 1)) / 2;
  const fullH = bottom - top - 40 * L.u;
  const times = stagger(n, D, { start: 0.8, end: 0.55 });
  const tone = (b, i) => (b.tone === 'bad' ? th.red : b.tone === 'good' ? th.good : b.tone === 'neutral' ? (col.dark ? th.grid : th.ink) : [th.red, th.good, th.y, th.ink][i % 4]);
  bars.forEach((b, i) => {
    const x = x0 + i * (bw + gap), q = out(s(t, times[i], 0.6)), h = fullH * (+b.value / max) * q;
    c.setLineDash([16, 14]); rr(c, x, bottom - fullH, bw, fullH, 30 * L.u, null, col.dark ? th.grid : col.text, 5 * L.u); c.setLineDash([]);
    if (q <= 0) return;
    rr(c, x, bottom - Math.max(h, 2), bw, Math.max(h, 2), 30 * L.u, tone(b, i), col.dark ? th.paper : th.ink, 8 * L.u);
    const val = num(typeof b.value === 'number' ? +b.value * q : b.value, d);
    const vb = fit(c, val, bw - 20 * L.u, { size: (L.tall ? 100 : 84) * L.u, minSize: 34 * L.u, maxLines: 1 });
    const inside = h > vb.size * 1.6;
    label(c, vb, x + bw / 2, inside ? bottom - h / 2 + vb.size * 0.35 : bottom - h - 18 * L.u, inside ? th.paper : col.text, q, 'center', 700);
    const lb = fit(c, b.label, bw + gap * 0.8, { size: (L.tall ? 48 : 40) * L.u, minSize: 26 * L.u, maxLines: 2, weight: 600 });
    label(c, lb, x + bw / 2, bottom + lb.size * 1.4, col.text, s(t, times[i], 0.4), 'center', 600);
  });
}

// ---------------------------------------------------------------- 5. formula
// {title, terms: [{text, sub?}], result, result_sub?, footnote?, example?}   e.g. 72 ÷ 6 = 12 saal
function formula(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, { bg: d.bg || 'red', ...d }, th);
  const top = header(c, L, d.title, d.subtitle, t, col);
  const bottom = footnote(c, L, footText(d), t, col, 1.5) - 10 * L.u;
  const terms = (d.terms || []).slice(0, 5);
  const ops = /^[÷×x+\-−=%]$/;
  const times = stagger(terms.length, D, { start: 0.9, end: 0.4 });
  // blocks from top to bottom: cards, their small labels, the result box, the result line; sized to the room there is
  const avail = bottom - top;
  const hasSub = terms.some((tm) => tm.sub);
  const rs = d.result_sub ? fit(c, d.result_sub, L.w, { size: (L.tall ? 84 : 64) * L.u, minSize: 40 * L.u, maxLines: 2 }) : null;
  const subH = hasSub ? (L.tall ? 110 : 80) * L.u : 0, rsH = rs ? rs.lineH * rs.lines.length + 20 * L.u : 0;
  const k = Math.min(1, (avail - subH - rsH) / ((L.tall ? 290 + 270 + 200 : 230 + 190 + 120) * L.u));
  const cardH = (L.tall ? 290 : 230) * L.u * k, rh = (L.tall ? 270 : 190) * L.u * k, gapV = (L.tall ? 100 : 60) * L.u * k;
  const used = cardH + subH + gapV + rh + rsH;
  let y = top + Math.max(0, (avail - used) / 2.2);
  const rowY = y + cardH / 2;
  const sizes = terms.map((tm) => (ops.test(tm.text) ? 0.45 : Math.max(1, String(tm.text).length * 0.5)));
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  const gap = 24 * L.u, room = L.w - gap * (terms.length - 1);
  let x = L.x0;
  terms.forEach((tm, i) => {
    const w = (room * sizes[i]) / total, cx = x + w / 2;
    const p = back(s(t, times[i], 0.4));
    const op = ops.test(tm.text);
    popIn(c, cx, rowY, p, () => {
      if (!op) rr(c, -w / 2, -cardH / 2, w, cardH, 40 * L.u, th.paper);
      const b = fit(c, tm.text, w - 30 * L.u, { size: Math.min(220 * L.u, cardH * 0.7), minSize: 40 * L.u, maxLines: 1 });
      label(c, b, 0, b.size * 0.35, op ? col.text : th.ink, 1, 'center', 700);
    });
    if (tm.sub) { const sb = fit(c, tm.sub, w + gap, { size: (L.tall ? 44 : 36) * L.u, minSize: 24 * L.u, maxLines: 2, weight: 500 }); label(c, sb, cx, rowY + cardH / 2 + sb.size * 1.4, col.text, s(t, times[i] + 0.4, 0.4), 'center'); }
    x += w + gap;
  });
  const rt = Math.min(times[times.length - 1] + 1, D * 0.6);
  const ry = rowY + cardH / 2 + subH + gapV + rh / 2;
  const rw = Math.min(L.w, 900 * L.u);
  popIn(c, L.cx, ry, back(s(t, rt, 0.5)), () => {
    rr(c, -rw / 2, -rh / 2, rw, rh, 50 * L.u, th.y);
    const b = fit(c, `= ${d.result}`, rw - 60 * L.u, { size: Math.min(160 * L.u, rh * 0.62), minSize: 40 * L.u, maxLines: 1 });
    label(c, b, 0, b.size * 0.35, th.ink, 1, 'center', 700);
  });
  if (rs) words(c, rs, L.cx, ry + rh / 2 + rs.size * 1.3, col.text, t, rt + 0.7, 'center');
}

// ---------------------------------------------------------------- 6. timeline
// {title, events: [{date, text}] (3-6), footnote?}
function timeline(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, { bg: d.bg || 'paper', ...d }, th);
  const ev = (d.events || []).slice(0, 6);
  const top = header(c, L, d.title, d.subtitle, t, col) + 20 * L.u;
  const bottom = footnote(c, L, footText(d), t, col, 1) - 20 * L.u;
  const times = stagger(ev.length, D, { start: 0.8, end: 0.7 });
  if (L.tall) {
    const lx = L.x0 + 40 * L.u, step = (bottom - top) / ev.length;
    const prog = out(s(t, 0.5, Math.max(0.8, times[times.length - 1] - 0.2)));
    c.strokeStyle = col.text; c.lineWidth = 8 * L.u; c.beginPath(); c.moveTo(lx, top); c.lineTo(lx, top + (bottom - top) * prog); c.stroke();
    ev.forEach((e, i) => {
      const y = top + step * (i + 0.35), p = back(s(t, times[i], 0.4)); if (p <= 0) return;
      c.fillStyle = i === ev.length - 1 ? th.red : th.y; c.beginPath(); c.arc(lx, y, 26 * L.u * p, 0, 7); c.fill(); c.lineWidth = 6 * L.u; c.strokeStyle = col.text; c.stroke();
      const db = fit(c, e.date, L.w - 100 * L.u, { size: 64 * L.u, minSize: 36 * L.u, maxLines: 1 });
      label(c, db, lx + 60 * L.u, y + db.size * 0.35, i === ev.length - 1 ? th.red : col.accent, s(t, times[i], 0.3), 'left', 700);
      const tb = fit(c, e.text, L.w - 100 * L.u, { size: 46 * L.u, minSize: 28 * L.u, maxLines: Math.max(1, Math.floor((step - db.size * 1.2) / (46 * L.u * 1.2))), weight: 500 });
      label(c, tb, lx + 60 * L.u, y + db.size * 0.35 + tb.size * 1.35, col.text, s(t, times[i] + 0.15, 0.35), 'left', 500);
    });
  } else {
    const ly = top + (bottom - top) * 0.38, step = L.w / ev.length;
    const prog = out(s(t, 0.5, Math.max(0.8, times[times.length - 1] - 0.2)));
    c.strokeStyle = col.text; c.lineWidth = 8 * L.u; c.beginPath(); c.moveTo(L.x0, ly); c.lineTo(L.x0 + L.w * prog, ly); c.stroke();
    ev.forEach((e, i) => {
      const x = L.x0 + step * (i + 0.5), p = back(s(t, times[i], 0.4)); if (p <= 0) return;
      c.fillStyle = i === ev.length - 1 ? th.red : th.y; c.beginPath(); c.arc(x, ly, 24 * L.u * p, 0, 7); c.fill(); c.lineWidth = 6 * L.u; c.strokeStyle = col.text; c.stroke();
      const db = fit(c, e.date, step - 20 * L.u, { size: 58 * L.u, minSize: 30 * L.u, maxLines: 1 });
      label(c, db, x, ly - 50 * L.u, i === ev.length - 1 ? th.red : col.accent, s(t, times[i], 0.3), 'center', 700);
      const tb = fit(c, e.text, step - 30 * L.u, { size: 40 * L.u, minSize: 28 * L.u, maxLines: 5, weight: 500 });
      label(c, tb, x, ly + 70 * L.u, col.text, s(t, times[i] + 0.15, 0.35), 'center', 500);
    });
  }
}

// ---------------------------------------------------------------- 7. fact_card
// {kicker?, value (number or text), prefix?, suffix?, label, source, icon?}
function fact_card(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, { bg: d.bg || 'y', ...d }, th);
  if (col.key === 'y') sunburst(c, L, t, th.burst);
  const src = d.source ? `Source: ${d.source}` : '';
  const bottom = footnote(c, L, [src, footText(d)].filter(Boolean).join(' · '), t, col, 1.2);
  let y = L.y0 + 50 * L.u;
  if (d.kicker) { chip(c, d.kicker.toUpperCase(), L.cx, y + 40 * L.u, back(s(t, 0.3, 0.4)), col.text, col.bg, 44 * L.u); y += 110 * L.u; }
  if (d.icon) { icon(c, d.icon, L.cx, y + (L.tall ? 170 : 110) * L.u, (L.tall ? 300 : 190) * L.u * back(s(t, 0.5, 0.45)), th, t); y += (L.tall ? 360 : 230) * L.u; }
  const cardW = L.tall ? L.w : L.w * 0.8, cardH = (L.tall ? 380 : 300) * L.u;
  const cy = L.tall ? Math.max(y + cardH / 2 + 20 * L.u, L.cy - 60 * L.u) : Math.max(y + cardH / 2, L.cy + 10 * L.u);
  const p = back(s(t, 0.8, 0.5));
  const numeric = typeof d.value === 'number';
  const v = numeric ? +d.value * io(s(t, 0.9, Math.min(1.4, D * 0.3))) : d.value;
  popIn(c, L.cx, cy, p, () => {
    rr(c, -cardW / 2 + 16 * L.u, -cardH / 2 + 18 * L.u, cardW, cardH, 44 * L.u, th.ink);
    rr(c, -cardW / 2, -cardH / 2, cardW, cardH, 44 * L.u, th.paper, th.ink, 10 * L.u);
    const b = fit(c, num(v, d), cardW - 80 * L.u, { size: (L.tall ? 190 : 160) * L.u, minSize: 56 * L.u, maxLines: 2, maxH: cardH - 70 * L.u });
    label(c, b, 0, -((b.lines.length - 1) * b.lineH) / 2 + b.size * 0.35, th.ink, 1, 'center', 700);
  });
  const lb = fit(c, d.label || '', L.tall ? L.w : L.w * 0.85, { size: (L.tall ? 72 : 60) * L.u, minSize: 38 * L.u, maxLines: 3 });
  const ly = Math.min(cy + cardH / 2 + lb.size * 1.6, bottom - lb.lineH * (lb.lines.length - 1) - 10 * L.u);
  words(c, lb, L.cx, ly, col.text, t, 1.5, 'center');
}

// ---------------------------------------------------------------- 8. list
// {title, items: [text | {text, icon?}] (3-5), numbered?: bool, footnote?}
function list(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, { bg: d.bg || 'paper', ...d }, th);
  const items = (d.items || []).slice(0, 5).map((x) => (typeof x === 'string' ? { text: x } : x));
  const top = header(c, L, d.title, d.subtitle, t, col) + 10 * L.u;
  const bottom = footnote(c, L, footText(d), t, col, 1);
  const times = stagger(items.length, D, { start: 0.9, end: 0.75 });
  const step = Math.min((bottom - top) / items.length, (L.tall ? 250 : 170) * L.u);
  const z = (L.tall ? 60 : 50) * L.u, bullet = (L.tall ? 92 : 76) * L.u;
  items.forEach((it, i) => {
    const y = top + step * i + step / 2, p = back(s(t, times[i], 0.4)); if (p <= 0) return;
    popIn(c, L.x0 + bullet / 2, y, p, () => {
      if (it.icon) icon(c, it.icon, 0, 0, bullet * 1.1, th, t);
      else { c.fillStyle = [th.red, th.good, th.y, th.ink, th.red][i]; c.beginPath(); c.arc(0, 0, bullet / 2, 0, 7); c.fill(); tx(c, d.numbered === false ? '✓' : String(i + 1), 0, bullet * 0.2, bullet * 0.56, i === 2 ? th.ink : th.paper, 'center'); }
    });
    const b = fit(c, it.text, L.w - bullet - 40 * L.u, { size: z, minSize: 30 * L.u, maxLines: Math.max(1, Math.floor((step * 0.92) / (z * 1.18))) });
    const yy = y - ((b.lines.length - 1) * b.lineH) / 2 + b.size * 0.35;
    words(c, b, L.x0 + bullet + 36 * L.u, yy, col.text, t, times[i] + 0.1, 'left', {}, { step: 0.06 });
  });
}

// ---------------------------------------------------------------- 9. before_after
// {title, before: {label, value, icon?}, after: {label, value, icon?}, prefix?, suffix?, verdict?, footnote?, example?}
function before_after(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, d, th);
  const top = header(c, L, d.title, d.subtitle, t, col) + 20 * L.u;
  const foot = footnote(c, L, footText(d), t, col, 1.2);
  const vblock = d.verdict ? fit(c, d.verdict, L.w, { size: (L.tall ? 80 : 64) * L.u, minSize: 40 * L.u, maxLines: 2 }) : null;
  const bottom = foot - (vblock ? vblock.lineH * vblock.lines.length + 50 * L.u : 20 * L.u);
  const ta = 0.7, tb = Math.max(1.8, D * 0.4);
  const card = (box, side, p, tone, crossed) => {
    if (p <= 0) return;
    const { x, y, w, h } = box;
    c.save(); c.globalAlpha = cl(p * 1.5); c.translate(x + w / 2, y + h / 2); c.scale(0.9 + 0.1 * back(p), 0.9 + 0.1 * back(p));
    rr(c, -w / 2 + 14 * L.u, -h / 2 + 16 * L.u, w, h, 40 * L.u, th.ink); rr(c, -w / 2, -h / 2, w, h, 40 * L.u, th.paper, th.ink, 9 * L.u);
    const lb = fit(c, side.label, w - 60 * L.u, { size: 48 * L.u, minSize: 28 * L.u, maxLines: 2, weight: 600 });
    label(c, lb, 0, -h / 2 + lb.size * 1.6, tone, 1, 'center', 700);
    const vb = fit(c, num(side.value, d), w - 50 * L.u, { size: (L.tall ? 130 : 110) * L.u, minSize: 40 * L.u, maxLines: 2, maxH: h * 0.45 });
    const vTop = h / 2 - 50 * L.u - (vb.lines.length - 1) * vb.lineH - vb.size; // top of the value text
    const lBottom = -h / 2 + lb.size * 1.6 + lb.lineH * (lb.lines.length - 1) + lb.size * 0.4;
    const ih = side.icon ? Math.max(0, Math.min((vTop - lBottom) * 0.86, w * 0.4)) : 0;
    if (ih > 30 * L.u) icon(c, side.icon, 0, (lBottom + vTop) / 2, ih, th, t);
    label(c, vb, 0, h / 2 - 50 * L.u - (vb.lines.length - 1) * vb.lineH, th.ink, 1, 'center', 700);
    if (crossed) { c.strokeStyle = th.red; c.lineWidth = 12 * L.u; c.lineCap = 'round'; const q = out(crossed); c.beginPath(); c.moveTo(-w * 0.38, h * 0.32); c.lineTo(-w * 0.38 + w * 0.76 * q, h * 0.32 - h * 0.1 * q); c.stroke(); c.lineCap = 'butt'; }
    c.restore();
  };
  let A, B, arrow;
  if (L.tall) {
    const h = (bottom - top - 110 * L.u) / 2;
    A = { x: L.x0, y: top, w: L.w, h }; B = { x: L.x0, y: top + h + 110 * L.u, w: L.w, h }; arrow = { x: L.cx, y: top + h + 55 * L.u, rot: Math.PI / 2 };
  } else {
    const w = (L.w - 160 * L.u) / 2;
    A = { x: L.x0, y: top, w, h: bottom - top }; B = { x: L.x0 + w + 160 * L.u, y: top, w, h: bottom - top }; arrow = { x: L.cx, y: top + (bottom - top) / 2, rot: 0 };
  }
  card(A, d.before || {}, s(t, ta, 0.5), col.dark ? th.y : th.deep, d.cross_before ? s(t, tb + 0.6, 0.5) : 0);
  const pa = out(s(t, tb - 0.4, 0.4));
  if (pa > 0) { c.save(); c.translate(arrow.x, arrow.y); c.rotate(arrow.rot); c.globalAlpha = pa; c.fillStyle = col.text; c.beginPath(); c.moveTo(-40 * L.u, -26 * L.u); c.lineTo(10 * L.u, -26 * L.u); c.lineTo(10 * L.u, -52 * L.u); c.lineTo(56 * L.u, 0); c.lineTo(10 * L.u, 52 * L.u); c.lineTo(10 * L.u, 26 * L.u); c.lineTo(-40 * L.u, 26 * L.u); c.closePath(); c.fill(); c.restore(); }
  card(B, d.after || {}, s(t, tb, 0.5), th.good, 0);
  if (vblock) words(c, vblock, L.cx, bottom + vblock.size * 1.45, col.text, t, tb + 0.9, 'center');
}

// ---------------------------------------------------------------- 10. closing
// {takeaway, sub?, cta?, icon?, footnote?, example?}
function closing(c, d, t, D, th) {
  const L = layoutOf(c), col = colors(c, { bg: d.bg || 'y', ...d }, th);
  if (col.key === 'y') sunburst(c, L, t, th.burst);
  const bottom = footnote(c, L, footText(d), t, col, 1.2);
  const sb = d.sub ? fit(c, d.sub, L.tall ? L.w : L.w * 0.86, { size: (L.tall ? 72 : 56) * L.u, minSize: 36 * L.u, maxLines: 2 }) : null;
  const noteChar = d.value != null && d.value !== '' && th.character === 'note'; // the ₹ note only when asked for (a value on it)
  const ic = d.icon || (noteChar ? null : guessIcon(`${d.takeaway || ''} ${d.sub || ''}`)); // no icon given: one that fits the words
  const ih = (L.tall ? 320 : 170) * L.u;
  const ctaH = d.cta ? (L.tall ? 180 : 130) * L.u : 0;
  const room = bottom - L.y0 - ih - (ih ? 40 * L.u : 0) - (sb ? sb.lineH * sb.lines.length + 30 * L.u : 0) - ctaH - 40 * L.u;
  const b = fit(c, d.takeaway, L.tall ? L.w : L.w * 0.86, { size: (L.tall ? 104 : 90) * L.u, minSize: 40 * L.u, maxLines: 5, maxH: Math.min(L.h * 0.42, room) });
  const blockH = ih + b.lineH * b.lines.length + (sb ? sb.lineH * sb.lines.length + 30 * L.u : 0) + (d.cta ? 180 * L.u : 0);
  let y = Math.max(L.y0 + 40 * L.u, L.cy - blockH / 2 - 30 * L.u);
  if (ih) {
    const p = back(s(t, 0.3, 0.5));
    if (ic) icon(c, ic, L.cx, y + ih / 2, ih * p, th, t);
    else note(c, L.cx, y + ih / 2, (ih / 520) * p, Math.sin(t * 5) * 0.03, 1, t, th, String(d.value), true);
    y += ih + 40 * L.u;
  }
  y = words(c, b, L.cx, y + b.size, col.text, t, 0.6, 'center');
  if (sb) y = words(c, sb, L.cx, y + sb.size * 1.5, col.accent, t, 1.3, 'center');
  if (d.cta) {
    const cy = Math.min(y + ctaH * 0.72, bottom - 50 * L.u);
    const pulse = 1 + 0.04 * Math.sin(t * 6) * s(t, 2.2, 0.3);
    chip(c, d.cta, L.cx, cy, back(s(t, 1.9, 0.5)) * pulse, th.red, th.paper, (L.tall ? 52 : 44) * L.u);
  }
}

const TEMPLATES = { hook, quantity, line_chart, bar_compare, formula, timeline, fact_card, list, before_after, closing };
// Sound cues of a scene, on the same clock as its animation: a whoosh as the scene wipes in, a pop when something
// appears, a drop when something falls or shrinks. [{t (s from scene start), kind, f?, g?}]
function cues(scene, first = false) {
  const d = scene.data || {}, D = scene.duration || 5, out = [];
  if (!first) out.push({ t: 0, kind: 'whoosh', g: 0.6 });
  const pops = (ts, f0 = 500, df = 60, g = 0.3) => ts.forEach((t, i) => out.push({ t, kind: 'pop', f: f0 + i * df, g }));
  switch (scene.template) {
    case 'hook': {
      pops([0.15], 520);
      if (d.visual && d.visual.value_after) out.push({ t: D * 0.35, kind: 'drop', g: 0.3 });
      if (d.bottom) pops([Math.min(D * 0.6, 2.7)], 700, 0, 0.22);
      break;
    }
    case 'quantity': {
      const F = Math.max(1.8, D * 0.45), from = Math.min(20, Math.round(+d.from || 0)), to = Math.min(20, Math.round(+d.to || 0));
      pops(Array.from({ length: from }, (_, i) => 0.6 + i * Math.min(0.17, (F - 1) / Math.max(1, from))), 420, 45, 0.26);
      const gapOut = Math.min(0.26, Math.max(0.08, (D - F - 2.2) / Math.max(1, from - to)));
      for (let i = to; i < from; i++) out.push({ t: F + 0.6 + (from - 1 - i) * gapOut, kind: 'drop', g: 0.2 });
      for (let i = from; i < to; i++) out.push({ t: F + 0.5 + (i - from) * Math.min(0.2, (D - F - 1.5) / Math.max(1, to - from)), kind: 'pop', f: 600 + (i - from) * 40, g: 0.26 });
      break;
    }
    case 'line_chart': {
      const n = (d.points || []).length, drawEnd = Math.max(1.6, D * 0.7);
      pops(Array.from({ length: n }, (_, i) => 1.2 + (n > 1 ? (i / (n - 1)) * (drawEnd - 1.2) : 0)), 500, 50);
      break;
    }
    case 'bar_compare': pops(stagger((d.bars || []).length, D, { start: 0.8, end: 0.55 }), 480, 80); break;
    case 'formula': {
      const times = stagger((d.terms || []).length, D, { start: 0.9, end: 0.4 });
      pops(times, 500, 100, 0.35);
      out.push({ t: Math.min(times[times.length - 1] + 1, D * 0.6), kind: 'pop', f: 900, g: 0.35 });
      break;
    }
    case 'timeline': pops(stagger((d.events || []).length, D, { start: 0.8, end: 0.7 }), 520, 50); break;
    case 'fact_card': pops([0.8], 600, 0, 0.35); break;
    case 'list': pops(stagger((d.items || []).length, D, { start: 0.9, end: 0.75 }), 520, 60); break;
    case 'before_after': pops([0.7], 520); out.push({ t: Math.max(1.8, D * 0.4), kind: 'whoosh', g: 0.35 }); pops([Math.max(1.8, D * 0.4) + 0.1], 760); break;
    case 'closing': pops([0.3], 500); if (d.cta) pops([1.9], 800, 0, 0.35); break;
    default: break;
  }
  return out.filter((c) => c.t >= 0 && c.t < D);
}
// a frame of a scene; the first 0.5 s wipes in over the previous scene's last frame (circle wipe)
function drawScene(c, scene, t, th, prev) {
  const fn = TEMPLATES[scene.template];
  if (!fn) throw new Error(`Unknown template "${scene.template}"`);
  c.save(); c.globalAlpha = 1; c.setLineDash([]);
  const p = s(t, 0, 0.5);
  if (prev && p < 1 && TEMPLATES[prev.template]) H_.circleWipe(c, p, () => TEMPLATES[prev.template](c, prev.data, prev.duration, prev.duration, th), () => fn(c, scene.data, t, scene.duration, th));
  else fn(c, scene.data, t, scene.duration, th);
  c.restore();
}
module.exports = { TEMPLATES, drawScene, cues, NAMES: Object.keys(TEMPLATES) };
