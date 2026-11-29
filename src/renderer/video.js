'use strict';
// Video clips (b-roll) inside the film: a full-screen background video, or a framed "clip" element.
// ffmpeg decodes the clip straight into raw frames at the film's frame rate and size; each rendered frame
// takes the next decoded frame, so the clip plays in real time under the camera moves, labels and captions.
const fs = require('fs');
const path = require('path');
const { createCanvas } = require('@napi-rs/canvas');
const ff = require('./ffmpeg');

// Colour grades, so stock footage matches the film's look
const TONES = {
  none: '',
  bw: 'hue=s=0',
  sepia: 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131',
  faded: 'eq=saturation=0.55:contrast=0.9:brightness=0.03',
  warm: 'colorbalance=rs=.08:gs=.02:bs=-.08',
  cool: 'colorbalance=rs=-.06:bs=.08',
  dark: 'eq=brightness=-0.12:saturation=0.8',
};
const toneFilter = (t) => (TONES[t] != null ? TONES[t] : TONES.none);

class Decoder {
  // fit: 'cover' (fill the box, crop the rest) or 'contain'
  constructor(file, w, h, fps, { start = 0, tone = 'none', loop = true, speed = 1 } = {}) {
    this.w = w; this.h = h; this.size = w * h * 4;
    this.canvas = createCanvas(w, h);
    this.g = this.canvas.getContext('2d');
    this.img = this.g.createImageData(w, h);
    const vf = [speed !== 1 ? `setpts=${(1 / speed).toFixed(4)}*PTS` : '', `fps=${fps}`,
      `scale=${w}:${h}:force_original_aspect_ratio=increase`, `crop=${w}:${h}`, toneFilter(tone)].filter(Boolean).join(',');
    const args = ['-hide_banner', '-loglevel', 'error', ...(loop ? ['-stream_loop', '-1'] : []), '-ss', String(Math.max(0, start)), '-i', file,
      '-an', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'];
    this.p = ff.spawnSafe(ff.ffmpegPath(), ff.limitThreads(args), { stdio: ['ignore', 'pipe', 'pipe'] });
    this.err = '';
    if (this.p.stderr) this.p.stderr.on('data', (d) => { this.err = (this.err + d).slice(-800); });
    this.it = this.p.stdout ? this.p.stdout[Symbol.asyncIterator]() : null;
    this.buf = Buffer.alloc(0);
    this.ended = false; this.frames = 0;
  }
  // Decode the next frame into this.canvas (keeps the last frame when the clip ends)
  async next() {
    if (!this.it) return this.canvas;
    while (this.buf.length < this.size && !this.ended) {
      const { value, done } = await this.it.next();
      if (done) { this.ended = true; break; }
      this.buf = this.buf.length ? Buffer.concat([this.buf, value]) : value;
    }
    if (this.buf.length >= this.size) {
      this.img.data.set(this.buf.subarray(0, this.size));
      this.buf = this.buf.subarray(this.size);
      this.g.putImageData(this.img, 0, 0);
      this.frames++;
    } else if (!this.frames) throw new Error(`Could not play the video clip: ${this.err.trim() || 'no frames'}`);
    return this.canvas;
  }
  close() { try { this.p.kill('SIGKILL'); } catch (_) { /* gone */ } }
}

// One still frame (for stills, contact sheets and thumbnails)
async function frameAt(file, w, h, t, tone) {
  const d = new Decoder(file, w, h, 1, { start: t, tone, loop: true });
  try { return await d.next(); } finally { d.close(); }
}

// The clips a scene uses: background video and "clip" elements
function sceneVideos(tl, sc, F) {
  const out = [];
  const bg = sc.background;
  if (bg && typeof bg === 'object' && bg.video) {
    out.push({ key: 'bg', file: path.join(tl.dir, bg.video), w: even(F.W * 1.12), h: even(F.H * 1.12), start: +bg.start || 0, tone: bg.tone || tl.film.videoTone || 'none', speed: +bg.speed || 1 });
  }
  for (const el of sc.elements || []) {
    if (el.type !== 'clip' || !el.src) continue;
    const w = even(F.W * (el.w || 0.5)), h = even(w * (el.aspect ? 1 / el.aspect : 9 / 16));
    out.push({ key: el.id, file: path.join(tl.dir, el.src), w, h, start: +el.start || 0, tone: el.tone || tl.film.videoTone || 'none', speed: +el.speed || 1 });
  }
  return out.filter((v) => fs.existsSync(v.file));
}
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// Decoders for a scene, started at scene time ts0 (for renders that start mid-scene)
function openScene(tl, sc, F, ts0) {
  const list = sceneVideos(tl, sc, F).map((v) => ({ ...v, dec: new Decoder(v.file, v.w, v.h, tl.fps, { start: v.start + ts0 * (v.speed || 1), tone: v.tone, speed: v.speed }) }));
  return {
    frames: new Map(),
    async advance() { for (const v of list) this.frames.set(v.key, await v.dec.next()); },
    close() { list.forEach((v) => v.dec.close()); },
  };
}

// Frames for one moment (stills): returns a Map key -> canvas
async function stillFrames(tl, sc, F, ts) {
  const m = new Map();
  for (const v of sceneVideos(tl, sc, F)) m.set(v.key, await frameAt(v.file, v.w, v.h, v.start + ts * (v.speed || 1), v.tone));
  return m;
}

module.exports = { Decoder, frameAt, sceneVideos, openScene, stillFrames, TONES };
