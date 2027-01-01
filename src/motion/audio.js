'use strict';
// Motion films: narration per scene first (AI Awaaz through the relay, with the app's voice priority and
// one-narrator fallback: the same tts_generate the documentaries use), then the timing from the measured voice
// (scene = voice + about 0.5 s), then the soundtrack: voice, music lowered under it, pops/whooshes/drops on the
// animation's cues, normalised in two passes to -14 LUFS with the true peak below -1 dBTP.
const fs = require('fs');
const path = require('path');
const ff = require('../renderer/ffmpeg');
const store = require('../store');
const msound = require('./sound');
const { cues } = require('./templates');

const LEAD = 0.15; // the voice starts this long after the scene starts (the hook is heard at once)
const TAIL = 0.45; // and the scene goes on this long after the voice ends (about 0.5 s with the lead)
const MIN_SCENE = 2.5;

// What the voice reads, made easy to say: ₹ and % as words, no symbols a voice would spell out
function speakable(text) {
  return String(text || '')
    .replace(/₹\s?([\d,]+(?:\.\d+)?)(?:\s*(लाख|करोड़|हज़ार|हजार|lakh|crore))?/g, (m, n, u) => `${n}${u ? ` ${u}` : ''} रुपये`)
    .replace(/([\d.]+)\s?%/g, '$1 प्रतिशत')
    .replace(/₹/g, 'रुपये ')
    .replace(/[“”"]/g, '')
    .replace(/\s*[|/]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

// 1. the voice, in ONE take for several scenes at a time (so it flows like one person speaking, not a new start
// every scene), then cut at the pauses between scenes. Uses the app's voice priority, retries and one-narrator
// fallback (tts_generate), so AI Awaaz comes first. If a take can't be cut cleanly, those scenes are voiced one by one.
const TAKE_CHARS = 650;
function takesOf(plan) {
  const takes = []; let cur = null;
  plan.scenes.forEach((s, i) => {
    const t = speakable(s.voice || s.narration);
    if (!cur || cur.chars + t.length > TAKE_CHARS) { cur = { id: `t${takes.length + 1}`, scenes: [], chars: 0 }; takes.push(cur); }
    cur.scenes.push({ i, text: t }); cur.chars += t.length;
  });
  // a clear sentence end between scenes makes the voice pause there
  for (const tk of takes) tk.text = tk.scenes.map((x) => (/[।.!?]$/.test(x.text) ? x.text : `${x.text}।`)).join('\n\n');
  return takes;
}
async function silences(file) {
  const err = await ff.run(['-i', file, '-af', 'silencedetect=noise=-38dB:d=0.16', '-f', 'null', '-']);
  const out = []; let st = null;
  for (const line of String(err).split('\n')) {
    const a = /silence_start: ([\d.]+)/.exec(line); if (a) st = +a[1];
    const b = /silence_end: ([\d.]+)/.exec(line); if (b && st != null) { out.push({ start: st, end: +b[1] }); st = null; }
  }
  return out;
}
// cut a take into its scenes: for each boundary, the pause nearest to where it should be (by characters spoken)
async function splitTake(root, tk, file) {
  const total = await ff.duration(file);
  const n = tk.scenes.length;
  if (n === 1) return [{ from: 0, to: total }];
  const sil = (await silences(file)).filter((x) => x.start > 0.3 && x.end < total - 0.3);
  const chars = tk.scenes.map((x) => x.text.length), sum = chars.reduce((a, b) => a + b, 0);
  const cuts = []; let acc = 0, lastEnd = 0;
  for (let k = 0; k < n - 1; k++) {
    acc += chars[k];
    const want = (acc / sum) * total;
    const cand = sil.filter((x) => x.start > lastEnd + 0.4);
    if (!cand.length) return null;
    const best = cand.reduce((a, b) => (Math.abs((b.start + b.end) / 2 - want) < Math.abs((a.start + a.end) / 2 - want) ? b : a));
    if (Math.abs((best.start + best.end) / 2 - want) > Math.max(1.6, total * 0.12)) return null; // no pause where a scene should end
    cuts.push(best); lastEnd = best.end;
  }
  const parts = [];
  let from = 0;
  for (const c of cuts) { parts.push({ from, to: Math.min(c.start + 0.08, c.end) }); from = Math.max(c.start, c.end - 0.06); }
  parts.push({ from, to: total });
  // each part must be about as long as its text
  const rate = total / sum;
  for (const [k, p] of parts.entries()) { const exp = chars[k] * rate, got = p.to - p.from; if (got < exp * 0.5 || got > exp * 1.8) return null; }
  return parts;
}

async function voiceScenes(p, plan, r = {}) {
  const agent = require('../agent');
  const root = agent.projectRoot(p);
  const ids = plan.scenes.map((_, i) => `s${i + 1}`);
  const run = async (narration) => {
    let film = {}; try { film = JSON.parse(fs.readFileSync(path.join(root, 'film.json'), 'utf8')); } catch (_) { /* new */ }
    film.motion = true; film.narration = narration;
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'film.json'), JSON.stringify(film, null, 1));
    const res = await agent.executeTool({ signal: r.signal || new AbortController().signal, log() {}, cancelled: false, ...r }, p, 'tts_generate', {});
    if (res && res.stop) throw Object.assign(new Error(String(res.content || 'The narration voice failed')), { stop: true });
    return res;
  };
  // the takes
  const takes = takesOf(plan);
  let res = await run(takes.map((tk) => ({ id: tk.id, text: tk.text })));
  const single = []; // scenes voiced on their own because their take could not be cut
  for (const tk of takes) {
    const f = path.join(root, 'audio', `${tk.id}.mp3`);
    const parts = fs.existsSync(f) ? await splitTake(root, tk, f).catch(() => null) : null;
    if (!parts) { single.push(...tk.scenes); continue; }
    for (const [k, pt] of parts.entries()) {
      const out = path.join(root, 'audio', `${ids[tk.scenes[k].i]}.mp3`);
      await ff.run(['-ss', pt.from.toFixed(3), '-to', pt.to.toFixed(3), '-i', f, '-af', 'afade=t=in:d=0.02', '-c:a', 'libmp3lame', '-b:a', '160k', out]);
    }
  }
  if (single.length) {
    // old cut parts of these scenes would otherwise be kept as if they were recordings of their own
    for (const x of single) { try { fs.unlinkSync(path.join(root, 'audio', `${ids[x.i]}.mp3`)); } catch (_) { /* none */ } }
    // film.json now lists the single scenes too, so a later run keeps their voice (same voice, cached by text)
    res = await run([...takes.map((tk) => ({ id: tk.id, text: tk.text })), ...single.map((x) => ({ id: ids[x.i], text: x.text }))]);
  }
  plan.voice_takes = { takes: takes.length, cut: takes.length - new Set(single.map((x) => takes.findIndex((tk) => tk.scenes.includes(x)))).size, single: single.length };
  const missing = [];
  let t = 0;
  for (const [i, s] of plan.scenes.entries()) {
    const rel = `audio/${ids[i]}.mp3`, f = path.join(root, rel);
    const secs = fs.existsSync(f) ? await ff.duration(f).catch(() => 0) : 0;
    if (!(secs > 0.2)) missing.push(ids[i]);
    s.audio = rel;
    s.voice_s = +secs.toFixed(3);
    s.duration = +Math.max(MIN_SCENE, LEAD + secs + TAIL).toFixed(3);
    s.start = +t.toFixed(3);
    t += s.duration;
  }
  plan.total = +t.toFixed(3);
  if (missing.length) throw Object.assign(new Error(`No voice for scene(s) ${missing.join(', ')}: ${String((res && res.content) || '').slice(0, 300)}`), { stop: true });
  return plan;
}

// loudness of a file: integrated LUFS and true peak (ffmpeg loudnorm analysis)
async function loudness(file, extra = '') {
  const out = await ff.run(['-hide_banner', '-nostats', '-i', file, '-af', `${extra}loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json`, '-f', 'null', '-'], { capture: true }).catch((e) => ({ stderr: String(e.message) }));
  const txt = typeof out === 'string' ? out : (out && (out.stderr || out.stdout)) || '';
  const m = txt.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
  if (!m) throw new Error(`could not measure loudness: ${txt.slice(-300)}`);
  return JSON.parse(m[0]);
}

// 2. the soundtrack: returns {file, lufs, true_peak, seconds}
async function soundtrack(root, plan, { seed = 0, musicVolume = 0.2, fxVolume = 0.9, outFile } = {}) {
  const dir = path.join(root, 'out', '.motion');
  fs.mkdirSync(dir, { recursive: true });
  const total = plan.total || plan.scenes.reduce((a, s) => a + (s.duration || 0), 0);
  // music and effects, generated for this film
  const musicF = path.join(dir, `music_${seed}_${Math.ceil(total * 10)}.wav`);
  if (!fs.existsSync(musicF)) msound.writeMono(musicF, msound.music(total, seed));
  const allCues = [];
  plan.scenes.forEach((s, i) => cues(s, i === 0).forEach((c) => allCues.push({ ...c, t: s.start + c.t })));
  const fxF = path.join(dir, 'fx.wav');
  msound.writeMono(fxF, msound.effects(total, allCues, seed));
  // voice: each scene's audio at its start + LEAD
  const inputs = [], filters = [];
  plan.scenes.forEach((s, i) => {
    inputs.push('-i', path.join(root, s.audio));
    const d = Math.round((s.start + LEAD) * 1000);
    filters.push(`[${i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${d}|${d}[v${i}]`);
  });
  const n = plan.scenes.length;
  filters.push(`${plan.scenes.map((_, i) => `[v${i}]`).join('')}amix=inputs=${n}:normalize=0:dropout_transition=0,apad,atrim=0:${total.toFixed(3)}[voice]`);
  inputs.push('-i', musicF, '-i', fxF);
  filters.push(`[${n}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${musicVolume},afade=t=in:d=0.8,afade=t=out:st=${Math.max(0, total - 1.2).toFixed(2)}:d=1.2[mus]`);
  filters.push(`[${n + 1}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${fxVolume}[fx]`);
  filters.push('[voice]asplit=2[va][vb]');
  filters.push('[mus][vb]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=350[duck]'); // music dips under the voice
  filters.push('[va][duck][fx]amix=inputs=3:normalize=0:duration=first,atrim=0:' + total.toFixed(3) + '[mix]');
  const pre = path.join(dir, 'mix_pre.wav');
  await ff.run(['-y', ...inputs, '-filter_complex', filters.join(';'), '-map', '[mix]', '-ar', '48000', '-c:a', 'pcm_s16le', pre]);
  // two-pass loudness: measure, then apply exactly (linear), aiming -14 LUFS and true peak -1.5 dBTP
  const m1 = await loudness(pre);
  const out = outFile || path.join(dir, 'soundtrack.m4a');
  const ln = `loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=${m1.input_i}:measured_TP=${m1.input_tp}:measured_LRA=${m1.input_lra}:measured_thresh=${m1.input_thresh}:offset=${m1.target_offset}:linear=true`;
  const tmp = `${out}.part.m4a`;
  await ff.run(['-y', '-i', pre, '-af', `${ln},aresample=48000`, '-c:a', 'aac', '-b:a', '192k', tmp]);
  fs.renameSync(tmp, out);
  const m2 = await loudness(out);
  return { file: out, lufs: +m2.input_i, true_peak: +m2.input_tp, lra: +m2.input_lra, seconds: total, cues: allCues.length };
}

// subtitles from the narration (Hinglish in Roman letters), timed by each scene's measured voice
function subtitles(plan) {
  const { srtTime } = require('../renderer/util');
  const cuesOut = [];
  for (const s of plan.scenes) {
    const text = String(s.narration || '').trim();
    if (!text) continue;
    const parts = text.match(/[^.!?।]+[.!?।]*\s*/g) || [text];
    const chunks = [];
    for (const part of parts.map((x) => x.trim()).filter(Boolean)) {
      const w = part.split(/\s+/);
      for (let i = 0; i < w.length; i += 8) chunks.push(w.slice(i, i + 8).join(' '));
    }
    const total = chunks.reduce((a, c) => a + c.length, 0) || 1;
    let t = s.start + LEAD;
    for (const c of chunks) { const d = (s.voice_s || 1) * (c.length / total); cuesOut.push({ start: t, end: t + d, text: c }); t += d; }
  }
  return cuesOut.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(Math.max(c.start + 0.3, c.end - 0.02))}\n${c.text}\n`).join('\n');
}

module.exports = { speakable, takesOf, splitTake, voiceScenes, soundtrack, loudness, subtitles, LEAD, TAIL };
void store;
