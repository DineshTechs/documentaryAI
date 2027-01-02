'use strict';
// Channels: the main channel (your existing settings) plus any number of other YouTube channels, each with its own
// niche, what it makes (documentaries, long Motion Graphics, Shorts), language, look (theme, colours), narration
// voice, YouTube login, ideas queue, autopilot schedules and Telegram alerts.
// Films and ideas carry channel_id ("main" when missing). Work for a film runs inside run(channelId, fn), so the
// channel profile, voice and colours are picked up wherever the app reads them (AsyncLocalStorage).
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const store = require('./store');

const MAIN = 'main';
const CTX = new AsyncLocalStorage();
const KEY = 'channels';
const MAKES = ['documentary', 'motion', 'shorts'];

const raw = () => ({ list: [], main: {}, ...(store.getSetting(KEY, {}) || {}) });
const saveRaw = (r) => store.setSetting(KEY, r);
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);

function mainChannel() {
  const prof = store.getSetting('channel', {}) || {};
  const r = raw().main || {};
  return { id: MAIN, main: true, name: prof.name || r.name || 'Main channel', niche: r.niche || prof.style || '', makes: r.makes || { documentary: true, motion: true, shorts: true },
    language: prof.language || '', theme: r.theme || '', brand: r.brand || null, voice: r.voice || null, alerts: r.alerts || 'important', autofill: r.autofill || { enabled: false, keep: 6 }, profile: prof };
}
function list() { return [mainChannel(), ...raw().list.map(normalize)]; }
function normalize(c) {
  return { makes: { documentary: false, motion: true, shorts: true }, language: 'Hinglish', theme: '', brand: null, voice: null, alerts: 'important', niche: '', ...c, main: false,
    profile: { name: c.name, language: c.language, style: c.niche, footer: c.footer || '', description: c.niche } };
}
const get = (id) => list().find((c) => c.id === (id || MAIN)) || null;
const idOf = (x) => (x && x.channel_id && get(x.channel_id) ? x.channel_id : MAIN);
const of = (x) => get(idOf(x));
const exists = (id) => !!id && !!list().find((c) => c.id === id);

function clean(b, cur = {}) {
  const n = { ...cur };
  if (b.name != null) n.name = String(b.name).trim().slice(0, 80) || cur.name;
  if (b.niche != null) n.niche = String(b.niche).trim().slice(0, 600);
  if (b.footer != null) n.footer = String(b.footer).slice(0, 1500);
  if (b.makes && typeof b.makes === 'object') n.makes = Object.fromEntries(MAKES.map((k) => [k, !!b.makes[k]]));
  if (b.language != null && ['Hinglish', 'Hindi', 'English'].includes(b.language)) n.language = b.language;
  if (b.theme != null) n.theme = String(b.theme).slice(0, 30);
  if (b.brand !== undefined) {
    const hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v) : null);
    const br = {};
    if (b.brand && typeof b.brand === 'object') for (const k of ['y', 'ink', 'paper', 'red', 'good', 'mint']) if (hex(b.brand[k])) br[k] = hex(b.brand[k]);
    if (br.y) br.burst = br.y;
    if (br.ink) br.night = br.ink;
    n.brand = Object.keys(br).length ? br : null;
  }
  if (b.voice !== undefined) {
    const v = b.voice && typeof b.voice === 'object' ? b.voice : null;
    n.voice = v && v.provider ? { provider: String(v.provider).slice(0, 30), voice: String(v.voice || '').slice(0, 120) } : null;
  }
  if (b.alerts != null && ['all', 'important', 'off'].includes(b.alerts)) n.alerts = b.alerts;
  // keep the ideas queue filled with trending topics in the niche (src/ideafill.js)
  if (b.autofill && typeof b.autofill === 'object') n.autofill = { enabled: !!b.autofill.enabled, keep: Math.max(1, Math.min(30, Math.round(+b.autofill.keep || 6))) };
  return n;
}
function add(b) {
  const r = raw();
  const name = String(b.name || '').trim();
  if (!name) throw new Error('Give the channel a name');
  let id = slug(name) || 'ch';
  if (id === MAIN || get(id)) id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
  const c = clean({ autofill: { enabled: true, keep: 6 }, ...b }, { id, name, created: Date.now() }); // new channels fill their queue from trends by default
  r.list = [...r.list, c];
  saveRaw(r);
  return get(id);
}
function update(id, b) {
  const r = raw();
  if (id === MAIN) { r.main = clean(b, r.main || {}); delete r.main.name; saveRaw(r); return get(MAIN); }
  const i = r.list.findIndex((c) => c.id === id);
  if (i < 0) throw new Error('No such channel');
  r.list[i] = clean(b, r.list[i]);
  saveRaw(r);
  return get(id);
}
// remove a channel: its films and ideas go to the main channel (nothing is deleted)
function remove(id) {
  if (id === MAIN) throw new Error('The main channel cannot be removed');
  const r = raw();
  r.list = r.list.filter((c) => c.id !== id);
  saveRaw(r);
  for (const p of store.projects()) if (p.channel_id === id) store.updateProject(p.id, { channel_id: MAIN });
  for (const i of store.ideas()) if (i.channel_id === id) store.updateIdea(i.id, { channel_id: MAIN });
  store.setSetting(`youtube_ch_${id}`, {});
}

// a channel's autopilot settings ("autopilot" for films, "shorts" for Shorts); the main channel keeps its own elsewhere
function part(id, key) { const c = raw().list.find((x) => x.id === id); return (c && c[key]) || null; }
function setPart(id, key, val) { const r = raw(); const c = r.list.find((x) => x.id === id); if (!c) throw new Error('No such channel'); c[key] = val; saveRaw(r); }

// ---------------------------------------------------------------- the context of the work in progress
const run = (channelId, fn) => CTX.run({ channel: exists(channelId) ? channelId : MAIN }, fn);
const current = () => get((CTX.getStore() || {}).channel || MAIN);
// the channel profile (name, language, style, footer) the prompts and metadata use
const profile = () => { const c = current(); return c.main ? (store.getSetting('channel', {}) || {}) : c.profile; };
// the channel's own narration voice, merged over Settings → Narration voice
function voiceOverride() {
  const c = current();
  if (!c || !c.voice || !c.voice.provider) return {};
  const v = c.voice, o = { provider: v.provider };
  if (v.voice) o[{ aiawaaz: 'aiawaaz_voice', elevenlabs: 'elevenlabs_voice', edge: 'edge_voice', openai: 'openai_voice', google: 'google_voice' }[v.provider] || `${v.provider}_voice`] = v.voice;
  return o;
}
// the channel's own colours for the "channel" motion theme (falls back to Settings → Motion graphics)
const brand = () => { const c = current(); return (c && c.brand) || null; };

module.exports = { part, setPart, MAIN, MAKES, list, get, of, idOf, exists, add, update, remove, run, current, profile, voiceOverride, brand };
