'use strict';
// Drawing helpers ported from reference/motion-style-reference.html: easing, rounded boxes, text that fits, words that
// rise in one after another, chips, the ₹-note character, a chai glass and the circle wipe. Everything is a pure
// function of its inputs (and t), so any frame can be drawn on its own.
const { font } = require('./fonts');

const cl = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, p) => a + (b - a) * p;
const out = (p) => 1 - Math.pow(1 - cl(p), 3);
const io = (p) => { p = cl(p); return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; };
const back = (p) => (p <= 0 ? 0 : p >= 1 ? 1 : 1 + 2.5 * Math.pow(p - 1, 3) + 1.5 * Math.pow(p - 1, 2));
const s = (t, a, d) => cl((t - a) / d); // progress of a step that starts at a and lasts d

function bg(c, col) { c.fillStyle = col; c.fillRect(0, 0, c.canvas.width, c.canvas.height); }
function rr(c, x, y, w, h, r, fill, stroke, lw) {
  c.beginPath(); c.roundRect(x, y, w, h, Math.min(r, h / 2, w / 2));
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = lw; c.stroke(); }
}
function tx(c, str, x, y, z, col, al = 'left', wt = 700) {
  c.font = font(z, wt); c.textAlign = al; c.textBaseline = 'alphabetic'; c.fillStyle = col; c.fillText(String(str), x, y);
}
function width(c, str, z, wt = 700) { c.font = font(z, wt); return c.measureText(String(str)).width; }

// Break text into lines that fit maxW, shrinking from size down to minSize until it fits in maxLines.
// Returns {size, lines: [[word, …], …], lineH}. A single word wider than maxW shrinks the size further.
function fit(c, text, maxW, { size, minSize = size * 0.5, maxLines = 3, weight = 700, lineH = 1.18, maxH = Infinity } = {}) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (/[\u0900-\u097F]/.test(String(text || '')) && lineH < 1.32) lineH = 1.32; // Devanagari: room for matras above and below
  if (!words.length) return { size, lines: [], lineH: size * lineH };
  for (let z = size; z >= minSize - 0.01; z -= Math.max(1, size * 0.04)) {
    c.font = font(z, weight);
    const sp = c.measureText(' ').width;
    const lines = []; let cur = [], w = 0, ok = true;
    for (const wd of words) {
      const ww = c.measureText(wd).width;
      if (ww > maxW) { ok = false; break; }
      if (cur.length && w + sp + ww > maxW) { lines.push(cur); cur = [wd]; w = ww; } else { w += (cur.length ? sp : 0) + ww; cur.push(wd); }
    }
    if (!ok) continue;
    if (cur.length) lines.push(cur);
    if (lines.length <= maxLines && (lines.length - 1) * z * lineH + z <= maxH) return { size: z, lines, lineH: z * lineH };
  }
  // still too long: smallest size, extra lines cut with an ellipsis (the schema keeps texts short, so this is rare)
  const z = minSize; c.font = font(z, weight);
  const sp = c.measureText(' ').width;
  const lines = []; let cur = [], w = 0;
  for (const wd of words) {
    const ww = Math.min(c.measureText(wd).width, maxW);
    if (cur.length && w + sp + ww > maxW) { lines.push(cur); cur = [wd]; w = ww; } else { w += (cur.length ? sp : 0) + ww; cur.push(wd); }
  }
  if (cur.length) lines.push(cur);
  const keep = lines.slice(0, maxLines);
  if (lines.length > maxLines) keep[maxLines - 1] = [...keep[maxLines - 1], '…'];
  return { size: z, lines: keep, lineH: z * lineH };
}

// Words rise in one after another (the reference's words()), over several lines. hi = {wordIndex: colour}.
// Returns the y below the last line.
function words(c, block, x, y, col, t, t0, al = 'left', hi = {}, { weight = 700, step = 0.13, dur = 0.35, rise = 0.4 } = {}) {
  const { size, lines, lineH } = block;
  c.font = font(size, weight); c.textBaseline = 'alphabetic'; c.textAlign = 'left';
  const sp = c.measureText(' ').width;
  let k = 0;
  lines.forEach((ln, li) => {
    const wd = ln.map((w) => c.measureText(w).width);
    const tot = wd.reduce((a, b) => a + b, 0) + sp * (ln.length - 1);
    let X = al === 'center' ? x - tot / 2 : al === 'right' ? x - tot : x;
    const Yl = y + li * lineH;
    ln.forEach((w, i) => {
      const p = out(s(t, t0 + k * step, dur));
      if (p > 0) { c.globalAlpha = p; c.fillStyle = hi[k] || col; c.fillText(w, X, Yl + (1 - p) * size * rise); c.globalAlpha = 1; }
      X += wd[i] + sp; k++;
    });
  });
  return y + (lines.length - 1) * lineH;
}
// plain fitted text that fades in (labels, footnotes)
function label(c, block, x, y, col, p = 1, al = 'left', weight = 500) {
  if (p <= 0) return y;
  c.font = font(block.size, weight); c.textAlign = al; c.textBaseline = 'alphabetic'; c.fillStyle = col; c.globalAlpha = cl(p);
  block.lines.forEach((ln, i) => c.fillText(ln.join(' '), x, y + i * block.lineH));
  c.globalAlpha = 1;
  return y + (block.lines.length - 1) * block.lineH;
}
function chip(c, str, x, y, p, fill, col, z = 46) {
  if (p <= 0) return;
  c.save(); c.translate(x, y); c.scale(p, p);
  const w = width(c, str, z) + z * 1.56, h = z * 1.9;
  rr(c, -w / 2, -h / 2, w, h, h / 2, fill); tx(c, str, 0, z * 0.37, z, col, 'center');
  c.restore();
}
function popIn(c, x, y, p, fn) { if (p <= 0) return; c.save(); c.translate(x, y); c.scale(p, p); fn(); c.restore(); }

// The channel character: a worried banknote with a face (theme.character = 'note'). mood 1 happy, -1 worried.
function note(c, x, y, k, rot, mood, t, th, val = '100', legs = true) {
  const { ink: K, paper: W, good: G, mint: M } = th;
  c.save(); c.translate(x, y); c.rotate(rot); c.scale(k, k);
  const w = 760, h = 400; c.lineCap = 'round'; c.lineJoin = 'round';
  if (legs) {
    c.strokeStyle = K; c.lineWidth = 20;
    for (const d of [-1, 1]) { const q = Math.sin(t * 9) * 12 * d; c.beginPath(); c.moveTo(d * 170, h / 2); c.lineTo(d * 170 + q, h / 2 + 90); c.lineTo(d * 170 + q + 44, h / 2 + 90); c.stroke(); }
  }
  rr(c, -w / 2 + 16, -h / 2 + 18, w, h, 34, K); rr(c, -w / 2, -h / 2, w, h, 34, M, K, 12); rr(c, -w / 2 + 34, -h / 2 + 34, w - 68, h - 68, 18, null, G, 6);
  c.strokeStyle = th.mintLine || '#8CCBB0'; c.lineWidth = 5;
  for (let i = 0; i < 12; i++) { c.save(); c.translate(-190, 0); c.rotate((i * Math.PI) / 12); c.beginPath(); c.ellipse(0, 0, 145, 62, 0, 0, 7); c.stroke(); c.restore(); }
  c.fillStyle = W; c.beginPath(); c.arc(-190, 0, 112, 0, 7); c.fill(); c.lineWidth = 9; c.strokeStyle = K; c.stroke();
  const bl = t % 2.7 < 0.12 ? 0.1 : 1; c.fillStyle = K;
  for (const d of [-1, 1]) {
    c.beginPath(); c.ellipse(-190 + d * 42, -18, 14, 20 * bl, 0, 0, 7); c.fill();
    c.beginPath(); c.lineWidth = 9; const b = mood < 0 ? -1 : 1;
    c.moveTo(-190 + d * 28, -58 - (b < 0 ? 14 : 0)); c.lineTo(-190 + d * 62, -58 + (b < 0 ? 6 : 0)); c.stroke();
  }
  c.beginPath(); c.lineWidth = 10; c.moveTo(-226, 44); c.quadraticCurveTo(-190, 44 + mood * 36, -154, 44); c.stroke();
  const v = String(val);
  const z = v.length > 4 ? 100 : v.length > 3 ? 120 : v.length > 2 ? 150 : 180;
  tx(c, `₹${v}`, 140, 58 * (z / 180) + 4, z, K, 'center');
  c.restore();
}

// circle wipe: the new scene grows from the centre over the old one (0 → 1)
function circleWipe(c, p, drawOld, drawNew) {
  const W = c.canvas.width, H = c.canvas.height;
  if (p >= 1) { drawNew(); return; }
  c.save(); drawOld(); c.restore();
  c.save(); c.beginPath(); c.arc(W / 2, H / 2, Math.hypot(W, H) / 2 * io(p) + 0.01, 0, 7); c.clip(); drawNew(); c.restore();
}

// spread n appearances over the time available: first at `start`, last no later than `end`
function stagger(n, duration, { start = 0.6, end = 0.72, gap = 0.45 } = {}) {
  const last = Math.max(start, Math.min(duration * end, start + gap * Math.max(0, n - 1) * 2.2));
  return Array.from({ length: n }, (_, i) => (n <= 1 ? start : start + ((last - start) * i) / (n - 1)));
}
// format numbers the Indian way (1,23,456 / 2.5 lakh / 1.2 crore)
function inr(n, { short = false, decimals = 0 } = {}) {
  const v = +n; if (!Number.isFinite(v)) return String(n);
  if (short) {
    const a = Math.abs(v);
    if (a >= 1e7) return `${+(v / 1e7).toFixed(a >= 1e9 ? 0 : 1)} crore`;
    if (a >= 1e5) return `${+(v / 1e5).toFixed(1)} lakh`;
  }
  return v.toLocaleString('en-IN', { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
}

module.exports = { cl, lerp, out, io, back, s, bg, rr, tx, width, fit, words, label, chip, popIn, note, circleWipe, stagger, inr };
