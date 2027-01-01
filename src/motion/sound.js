'use strict';
// Music and sound effects for motion films, ported from reference/motion-sound-reference.py to Node (no Python).
// Everything is generated in code, so there is nothing to license: a plucked arpeggio over four chords with a bass
// note, a soft kick and a shaker, plus pop, drop and whoosh effects placed on what appears on screen.
// Each film gets its own seed: a different chord set, tempo and arpeggio pattern, so videos don't all sound the same.
const { writeWav } = require('../renderer/sound');

const SR = 48000;
function rng(seed = 1) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function gauss(r) { let u = 0, v = 0; while (u === 0) u = r(); while (v === 0) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
function add(out, x, t, g) { const i = Math.round(t * SR); const n = Math.min(x.length, out.length - i); for (let k = 0; k < n; k++) if (i + k >= 0) out[i + k] += x[k] * g; }

// ---- the reference's instruments (same formulas as the Python file)
function pluck(f, d = 0.5) { const n = Math.round(SR * d), x = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; x[i] = (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * 4 * f * t) * Math.exp(-t * 25)) * Math.exp(-t * 8) * Math.min(1, t * 400); } return x; }
function kick() { const n = Math.round(SR * 0.25), x = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; x[i] = Math.sin(2 * Math.PI * (48 * t + 5 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 14); } return x; }
function shaker(r) { const n = Math.round(SR * 0.06), x = new Float32Array(n); let prev = gauss(r); for (let i = 0; i < n; i++) { const cur = gauss(r); x[i] = (cur - prev) * Math.exp(-(i / SR) * 70); prev = cur; } return x; }
function pop(f = 600) { const n = Math.round(SR * 0.12), x = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; x[i] = Math.sin(2 * Math.PI * (f * t + f * 3 * t * t)) * Math.exp(-t * 30) * Math.min(1, t * 800); } return x; }
function drop() { const n = Math.round(SR * 0.4), x = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; x[i] = Math.sin(2 * Math.PI * (700 * t - 700 * t * t)) * Math.exp(-t * 7); } return x; }
function whoosh(r) {
  const n = Math.round(SR * 0.55), noise = new Float32Array(n), x = new Float32Array(n);
  for (let i = 0; i < n; i++) noise[i] = gauss(r);
  let acc = 0; const W = 24; // moving average of 24 samples ("convolve with ones(24)/24")
  for (let i = 0; i < n + W / 2; i++) { if (i < n) acc += noise[i]; if (i - W >= 0) acc -= noise[i - W]; const j = i - W / 2; if (j >= 0 && j < n) x[j] = (acc / W) * Math.pow(Math.sin((Math.PI * j) / n), 2); }
  return x;
}

// chord sets (MIDI notes) and arpeggio patterns; the first is the reference's
const CHORDS = [
  [[57, 60, 64, 67], [53, 57, 60, 64], [48, 55, 60, 64], [55, 59, 62, 67]], // Am7 F C G (reference)
  [[48, 52, 55, 60], [45, 48, 52, 57], [41, 45, 48, 53], [43, 47, 50, 55]], // C Am F G
  [[50, 53, 57, 62], [46, 50, 53, 58], [48, 52, 55, 60], [45, 49, 52, 57]], // Dm Bb C A
  [[52, 55, 59, 64], [48, 52, 55, 60], [43, 47, 50, 55], [50, 54, 57, 62]], // Em C G D
];
const PATTERNS = [[0, 2, 1, 3, 2, 1, 3, 2], [0, 1, 2, 3, 2, 1, 0, 2], [0, 2, 3, 1, 0, 3, 2, 1]];

// background music for `seconds`; seed 0 = exactly the reference's choices
function music(seconds, seed = 0) {
  const r = rng(seed * 7919 + 13);
  const N = Math.round(SR * seconds), o = new Float32Array(N);
  const ch = CHORDS[seed % CHORDS.length], pat = PATTERNS[seed % PATTERNS.length];
  const bpm = seed ? 96 + (seed * 37) % 16 : 104; // 96-111 BPM
  const b = 60 / bpm, sh = rng(seed + 1);
  for (let k = 0; k < Math.floor((seconds - 1.5) / (b / 2)); k++) {
    const t = (k * b) / 2, c = ch[Math.floor(k / 8) % 4];
    add(o, pluck(midi(c[pat[k % 8]] + 12)), t, 0.13);
    if (k % 8 === 0) add(o, pluck(midi(c[0] - 12), 1.2), t, 0.3);
    if (k % 4 === 0) add(o, kick(), t, 0.4);
    if (k % 2) add(o, shaker(sh), t, 0.035);
  }
  // a last chord to end on
  add(o, pluck(midi(ch[0][0] + 12), 1.5), seconds - 1.4, 0.25); add(o, pluck(midi(ch[0][2] + 12), 1.5), seconds - 1.4, 0.18);
  finish(o, seconds);
  void r;
  return o;
}
// the reference's ending: fade the last 0.5 s, soft saturation, peak 0.8
function finish(o, seconds) {
  let m = 1e-9;
  for (let i = 0; i < o.length; i++) { o[i] = Math.tanh(o[i] * Math.min(1, (seconds - i / SR) / 0.5) * 1.1); m = Math.max(m, Math.abs(o[i])); }
  for (let i = 0; i < o.length; i++) o[i] *= 0.8 / m;
}

// sound effects at cue times: [{t, kind: 'pop'|'drop'|'whoosh', f?, g?}]
function effects(seconds, cues, seed = 0) {
  const N = Math.round(SR * seconds), o = new Float32Array(N), r = rng(seed + 99);
  for (const c of cues) {
    if (!(c.t >= 0 && c.t < seconds)) continue;
    if (c.kind === 'whoosh') add(o, whoosh(r), c.t, c.g ?? 0.6);
    else if (c.kind === 'drop') add(o, drop(), c.t, c.g ?? 0.25);
    else add(o, pop(c.f || 600), c.t, c.g ?? 0.3);
  }
  let m = 1e-9; for (let i = 0; i < N; i++) m = Math.max(m, Math.abs(o[i]));
  if (m > 0.95) for (let i = 0; i < N; i++) o[i] *= 0.95 / m;
  return o;
}
const writeMono = (file, x) => writeWav(file, x, x);

module.exports = { SR, music, effects, writeMono, pluck, pop, drop, whoosh, kick, CHORDS };
