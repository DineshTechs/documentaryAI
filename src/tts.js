'use strict';
// Narration voice. Cloud TTS only (no system packages needed): OpenAI TTS, ElevenLabs, or AI Awaaz (via its MCP endpoint).
// "none" writes no audio: the renderer then estimates timing and the film is silent (captions still work).
const fs = require('fs');
const path = require('path');
const store = require('./store');
const ff = require('./renderer/ffmpeg');

const TTS_PROVIDERS = {
  openai: 'OpenAI TTS',
  elevenlabs: 'ElevenLabs',
  aiawaaz: 'AI Awaaz (aiawaaz.io, Indian voices, Hindi + 20 languages)',
  edge: 'Microsoft Edge voices (free, no key; Hindi, English and Indian languages)',
  manual: 'Upload: any other voice app or your own recording (you upload the MP3)',
  none: 'None (silent drafts, timing estimated from the text)',
};
const UPLOAD_PROVIDERS = new Set(['manual']);
const AIAWAAZ_URL = 'https://app.aiawaaz.io/api/mcp';

// the film's channel may have its own voice (Settings → Channels), merged over Settings → Narration voice
const settings = () => ({ ...(store.getSetting('tts', {}) || {}), ...require('./channels').voiceOverride() });

// ---------------------------------------------------------------- AI Awaaz (MCP)
const { McpClient, resultText, netError } = require('./mcp');
let awaaz = null;
function awaazClient() {
  const s = settings();
  const key = String(s.aiawaaz_key || '').trim();
  if (!key) throw new Error('AI Awaaz needs an API key (Settings > Narration voice). Get it from app.aiawaaz.io (Connect your AI tool).');
  const relay = relayInfo();
  const url = relay ? `${relay.url}/mcp` : s.aiawaaz_url || AIAWAAZ_URL;
  const sig = `${key}|${url}|${relay ? relay.key : ''}`;
  if (!awaaz || awaaz.sig !== sig) {
    awaaz = new McpClient(url, { authorization: `Bearer ${key.replace(/^Bearer\s+/i, '')}`, ...(relay ? { 'x-relay-key': relay.key } : {}) });
    awaaz.sig = sig;
  }
  return awaaz;
}
// Optional relay (a Cloudflare Worker) for servers that can't reach app.aiawaaz.io directly
function relayInfo() {
  const s = settings();
  const url = String(s.aiawaaz_relay_url || '').trim().replace(/\/+$/, '').replace(/\/mcp$/, '');
  const key = String(s.aiawaaz_relay_key || '').trim();
  if (!url) return null;
  if (!/^https:\/\//.test(url)) throw new Error('The AI Awaaz relay address must start with https:// (Settings → Narration voice).');
  if (!key) throw new Error('The AI Awaaz relay needs its relay key (Settings → Narration voice).');
  return { url, key };
}

// Pick the argument names from the tool's own schema, so we don't depend on guessed field names.
function argNames(tool) {
  const props = ((tool && tool.inputSchema) || {}).properties || {};
  const keys = Object.keys(props);
  const find = (...cands) => cands.map((c) => keys.find((k) => k.toLowerCase() === c)).find(Boolean)
    || cands.map((c) => keys.find((k) => k.toLowerCase().includes(c))).find(Boolean);
  return { text: find('text', 'script', 'input', 'content', 'prompt') || 'text', voice: find('voice_id', 'voiceid', 'voice', 'speaker') || 'voice_id', keys };
}

const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;
function audioUrl(res) {
  const sc = res && res.structuredContent;
  if (sc) for (const k of ['url', 'audio_url', 'audioUrl', 'link', 'mp3', 'download_url', 'file']) if (typeof sc[k] === 'string' && /^https?:/.test(sc[k])) return sc[k];
  const urls = resultText(res).match(URL_RE) || [];
  return urls.find((u) => /\.(mp3|wav|m4a|ogg)(\?|$)/i.test(u)) || urls.find((u) => /audio|speech|voice|download|storage|cdn/i.test(u)) || urls[0] || null;
}

function extraOptions() {
  const raw = String(settings().aiawaaz_options || '').trim();
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (_) { throw new Error('AI Awaaz "extra options" must be JSON, e.g. {"speed": 1.0}'); }
}

// AI Awaaz allows a limited number of audios per minute (10 through Connect AI). Stay under it, and if it still
// says "Please wait N seconds", wait and try again.
const AWAAZ_PER_MIN = 8; // a little under the limit: each audio also needs a session request
const awaazTimes = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function awaazPaced(fn) {
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    while (awaazTimes.length && now - awaazTimes[0] > 60000) awaazTimes.shift();
    if (awaazTimes.length >= AWAAZ_PER_MIN) await sleep(60000 - (now - awaazTimes[0]) + 500);
    awaazTimes.push(Date.now());
    try { return await fn(); }
    catch (e) {
      const m = /audios? a minute|rate.?limit|too many|\b429\b|please wait\s+(\d+)\s*s/i.exec(e.message);
      if (!m || attempt >= 6) throw e;
      const wait = e.retryAfter || (/please wait\s+(\d+)/i.exec(e.message) || [])[1];
      // the service's own wait time, else back off: 10, 20, 30, 45, 60, 60 s
      await sleep(wait ? (Number(wait) + 1) * 1000 + attempt * 2000 : [10, 20, 30, 45, 60, 60][attempt] * 1000);
    }
  }
}

async function aiawaazSpeech(text, voice) {
  const s = settings();
  const c = awaazClient();
  const tools = await c.tools();
  const gen = tools.find((t) => t.name === 'generate_speech');
  if (!gen) throw new Error(`AI Awaaz has no generate_speech tool (found: ${tools.map((t) => t.name).join(', ')}).`);
  const text0 = text;
  const vers = planVersions();
  if (s.aiawaaz_enhance && (!vers.length || vers.includes('V3'))) {
    const enh = tools.find((t) => t.name === 'enhance_for_v3');
    if (enh) {
      const a = argNames(enh);
      const out = resultText(await c.call('enhance_for_v3', { [a.text]: text })).trim();
      if (out && out.length < text.length * 4) text = out.replace(/^```\w*\n?|```$/g, '').trim();
    }
  }
  const a = argNames(gen);
  const v = String(voice || s.aiawaaz_voice || '').trim();
  const base = { [a.text]: text, ...extraOptions() };
  // the plan includes certain AI Awaaz versions (e.g. "Your subscription includes AI Awaaz V1"): ask for that version
  const vp = versionParam(gen);
  const setVersion = () => { const vv = planVersions(); if (vp && vv.length && !(vp.key in extraOptions())) { const x = versionValue(vp.prop, vv[vv.length - 1]); if (x != null) base[vp.key] = x; } };
  setVersion();
  // the voice can be written several ways (reference, id, name): the first is the best guess, the rest are tried
  // only if AI Awaaz says the voice is not in the plan (a wrong reference gets that answer too)
  const tries = v && !(a.voice in base) ? await awaazVoiceArgs(gen, a.voice, v) : [undefined];
  let res, planErr = null, verRetry = 0;
  for (let i = 0; i < tries.length; i++) {
    const val = tries[i];
    const args = val === undefined ? base : { ...base, [a.voice]: val };
    try { res = await awaazPaced(() => c.call('generate_speech', args)); planErr = null; break; }
    catch (e) {
      if (/audios? a minute|please wait/i.test(e.message)) throw e;
      const vv = versionsFrom(e.message);
      if (vv.length) {
        learnVersions(vv);
        const before = vp ? JSON.stringify(base[vp.key]) : null;
        setVersion();
        if (vp && JSON.stringify(base[vp.key]) !== before && verRetry++ < 2) { i--; continue; } // same voice, right version
        // no version setting to change: this voice belongs to a version the plan doesn't include
        learnVoice(v, false, e.message);
        throw new Error(`AI Awaaz: your subscription includes ${vv.map((x) => `AI Awaaz ${x}`).join(' and ')}, and the voice "${v}" is not a ${vv.join('/')} voice. `
          + `Choose a ${vv.join('/')} voice in Settings → Narration voice (the list now shows only voices your plan includes). AI Awaaz said: ${e.message.slice(0, 200)}`);
      }
      if (PLAN_ERR.test(e.message)) { planErr = planErr || e; continue; }
      if (!/voice/i.test(e.message)) throw e;
      const props = (gen.inputSchema || {}).properties || {};
      throw new Error(`${e.message}\nVoice sent as "${a.voice}": ${JSON.stringify(val)}\nAI Awaaz expects: ${JSON.stringify(props[a.voice] || {}).slice(0, 400)}\nAll generate_speech settings: ${JSON.stringify(Object.fromEntries(Object.entries(props).map(([k, x]) => [k, { type: x.type, enum: x.enum, description: String(x.description || '').slice(0, 140) }]))).slice(0, 900)}`);
    }
  }
  if (planErr && s.aiawaaz_enhance && base[a.text] !== text0) {
    // the plan may not include the expressive (V3) mode the "emotions and pauses" option asks for: plain text once more
    try { res = await awaazPaced(() => c.call('generate_speech', { ...base, [a.text]: text0, ...(tries[0] !== undefined ? { [a.voice]: tries[0] } : {}) })); planErr = null; learnVoice(v, true, 'works without emotions/pauses'); }
    catch (e) { if (!PLAN_ERR.test(e.message)) throw e; }
  }
  if (planErr) {
    learnVoice(v, false, planErr.message);
    throw new Error(`AI Awaaz says the voice "${v}" is not included in your plan (tried it as ${tries.map((x) => JSON.stringify(x)).join(', ')}). `
      + `Choose another voice in Settings → Narration voice: the list now hides this one. AI Awaaz said: ${planErr.message.slice(0, 300)}`);
  }
  learnVoice(v, true);
  const url = audioUrl(res);
  if (!url) throw new Error(`AI Awaaz did not return an audio link: ${resultText(res).slice(0, 300)}`);
  const UA = { 'user-agent': 'DocumentaryStudio/2.1 (+https://github.com/DineshTechs/documentaryAI) Node.js' };
  const relay = relayInfo();
  const via = relay ? `${relay.url}/file?u=${encodeURIComponent(url)}` : url;
  const get = async (h) => { try { return await fetch(via, { headers: { ...UA, ...(relay ? { 'x-relay-key': relay.key } : {}), ...h }, signal: AbortSignal.timeout(300000) }); } catch (e) { throw new Error(netError(e, via)); } };
  let r = await get({});
  if (r.status === 401 || r.status === 403) r = await get({ authorization: c.headers.authorization });
  if (!r.ok) throw new Error(`Could not download the AI Awaaz audio (HTTP ${r.status})${relay ? ` through the relay: ${(await r.text()).slice(0, 200)}` : ''}.`);
  return Buffer.from(await r.arrayBuffer());
}

// Build the voice argument the way generate_speech's own schema describes it. Returns the values to try, best first.
async function awaazVoiceArgs(tool, key, v) {
  const prop = ((tool.inputSchema || {}).properties || {})[key] || {};
  const type = Array.isArray(prop.type) ? prop.type : [prop.type];
  // the saved value may be a name: swap it for the reference/id from the voice list (a voice the plan includes first)
  let found = null;
  try {
    const list = await listVoices('aiawaaz');
    const rank = (x) => (x.access === 'ok' ? 0 : x.access === 'locked' ? 2 : 1);
    const all = [...list.filter((x) => x.id === v), ...list.filter((x) => x.name.toLowerCase() === v.toLowerCase()),
      ...list.filter((x) => x.raw && Object.values(x.raw).some((y) => String(y) === v))];
    found = all.sort((a, b) => rank(a) - rank(b))[0] || null;
  } catch (_) {}
  const out = [];
  const add = (x) => { if (x != null && x !== '' && !out.some((y) => JSON.stringify(y) === JSON.stringify(x))) out.push(x); };
  if (type.includes('object')) {
    if (found && found.raw) {
      const keys = Object.keys(prop.properties || {});
      add(keys.length ? Object.fromEntries(keys.filter((k) => found.raw[k] != null).map((k) => [k, found.raw[k]])) : found.raw);
    }
    try { add(JSON.parse(v)); } catch (_) { add({ id: v }); }
    return out;
  }
  if (Array.isArray(prop.enum) && prop.enum.length) {
    add(prop.enum.find((e) => e === v) || (found && prop.enum.find((e) => e === found.id || (found.raw && Object.values(found.raw).includes(e))))
      || prop.enum.find((e) => String(e).toLowerCase().includes(v.toLowerCase())) || v);
    return out;
  }
  if (REF_RE.test(v)) add(v); // already a reference
  if (found) {
    if (REF_RE.test(found.id)) add(found.id);
    for (const x of Object.values(found.raw || {})) if (typeof x === 'string' && REF_RE.test(x)) add(x);
    add(found.id);
    for (const k of ['voice_id', 'voiceId', 'id', 'slug', 'key']) if (found.raw && typeof found.raw[k] !== 'object') add(found.raw[k] != null ? String(found.raw[k]) : null);
    add(found.name);
  }
  add(v);
  return out.slice(0, 4);
}

// ---------------------------------------------------------------- which voices the plan includes
// 1) what the voice list itself says (locked / premium / plan columns), 2) the plan from get_account compared with
// the plan a voice needs, 3) what we learned: voices that worked, and voices AI Awaaz refused for the plan.
const PLAN_ERR = /not (?:included|available|part of|covered)[^.\n]{0,40}(?:plan|subscription|tier)|(?:plan|subscription|tier)[^.\n]{0,30}(?:does ?n[o']t|doesn't|do not) (?:include|allow|support|cover)|upgrade (?:your|to (?:a |the )?\w+)|requires? (?:a |the )?\w*\s?(?:plan|subscription|tier)|premium voice|only (?:available|for) (?:on |in )?(?:paid|pro|premium|higher)|not allowed (?:on|for|in) your/i;
const learned = () => store.getSetting('aiawaaz_voice_access', {}) || {};
// AI Awaaz versions (V1, V2, V3) the plan includes, learned from its own messages / account
const VERSION_ERR = /(?:subscription|plan|account)\s+(?:only\s+)?(?:includes?|has|covers|allows?)\s+((?:AI\s*Awaaz\s+)?V\d+(?:\s*(?:,|and|&|\+|\/|or)\s*(?:AI\s*Awaaz\s+)?V\d+)*)/i;
function versionsFrom(msg) {
  const m = VERSION_ERR.exec(String(msg || ''));
  return m ? [...new Set((m[1].match(/V\d+/gi) || []).map((x) => x.toUpperCase()))].sort() : [];
}
const planVersions = () => { const v = store.getSetting('aiawaaz_versions', null); return Array.isArray(v) ? v : []; };
function learnVersions(vv) {
  if (!vv.length || JSON.stringify(vv) === JSON.stringify(planVersions())) return;
  store.setSetting('aiawaaz_versions', vv);
  voiceCache.clear(); // the list may be filtered by version
}
// generate_speech / list_voices setting that selects the version (model / version / engine …), if there is one
function versionParam(tool) {
  const props = ((tool && tool.inputSchema) || {}).properties || {};
  const keys = Object.keys(props);
  const k = keys.find((x) => /^(model|model_?id|version|engine|voice_?version|tts_?model|generation|awaaz_?version)$/i.test(x)) || keys.find((x) => /model|version|engine/i.test(x));
  return k ? { key: k, prop: props[k] || {} } : null;
}
function versionValue(prop, ver) {
  const n = String(ver).replace(/\D/g, '');
  const re = new RegExp(`(^|[^0-9a-z])v?${n}([^0-9]|$)`, 'i');
  if (Array.isArray(prop.enum) && prop.enum.length) { const e = prop.enum.find((x) => re.test(String(x))); return e === undefined ? null : e; }
  if (prop.type === 'integer' || prop.type === 'number') return +n;
  const m = String(prop.description || '').match(new RegExp(`["'\`]([\\w.-]*v${n}[\\w.-]*)["'\`]`, 'i'));
  return m ? m[1] : `v${n}`;
}
const voiceVersion = (x) => {
  const r = x.raw || {};
  for (const k of Object.keys(r)) if (/^(model|version|engine|generation|tier|model_?id|voice_?version)$/i.test(k)) { const m = String(flat(r[k]) || '').match(/\bv(\d+)\b/i); if (m) return `V${m[1]}`; }
  const m = `${x.name} ${x.info}`.match(/\b(?:AI\s*Awaaz\s+)?V(\d)\b/);
  return m ? `V${m[1]}` : null;
};
function learnVoice(v, ok, msg = '') {
  if (!v) return;
  const all = learned();
  const cur = all[v];
  if (cur && cur.ok === ok && Date.now() - cur.at < 3600e3) return; // don't write the setting for every line
  all[v] = { ok, at: Date.now(), ...(msg ? { msg: String(msg).slice(0, 200) } : {}) };
  store.setSetting('aiawaaz_voice_access', all);
}
const PLAN_RANK = [[/enterprise|unlimited|custom|agency/i, 5], [/business|studio|team|scale/i, 4], [/pro\b|premium|professional|advanced/i, 3],
  [/creator|standard|plus|growth|personal/i, 2], [/starter|basic|lite|mini|hobby|essential/i, 1], [/free|trial|none/i, 0]];
const planRank = (name) => { if (!name) return null; for (const [re, r] of PLAN_RANK) if (re.test(name)) return r; return null; };
const truthy = (x) => x === true || x === 1 || /^(true|yes|y|1|✓|✔|✅|available|included|unlocked|allowed)$/i.test(String(x).trim());
const falsy = (x) => x === false || x === 0 || /^(false|no|n|0|✗|✘|❌|🔒|locked|not included|unavailable|upgrade)$/i.test(String(x).trim());
// {access: 'ok'|'locked'|null, plan: name of the plan the voice needs, if given}
function accessOf(o, info = '') {
  if (!o || typeof o !== 'object') return { access: /🔒|\blocked\b|upgrade|premium only|pro only|not (?:in|included)/i.test(info) ? 'locked' : null, plan: null };
  const g = (re) => Object.entries(o).filter(([k]) => re.test(k)).map(([, x]) => x);
  for (const x of g(/^(is_?)?(available|accessible|allowed|included|unlocked|usable|enabled|can_?use|in_?plan|has_?access)$/i)) { if (truthy(x)) return { access: 'ok', plan: null }; if (falsy(x)) return { access: 'locked', plan: null }; }
  for (const x of g(/^(is_?)?(locked|restricted|requires?_?upgrade|upgrade_?required|premium_?only|pro_?only)$/i)) { if (truthy(x)) return { access: 'locked', plan: null }; if (falsy(x)) return { access: 'ok', plan: null }; }
  const named = g(/^(required_?plan|min(imum)?_?plan|plan_?required|plans?|tier|access(_?level)?|subscription(_?tier)?|availability)$/i).map(flat).find((x) => x && typeof x === 'string');
  if (named) {
    if (falsy(named)) return { access: 'locked', plan: null };
    if (truthy(named)) return { access: 'ok', plan: null };
    return { access: null, plan: named };
  }
  const prem = g(/^(is_?)?(premium|pro|paid)$/i)[0];
  if (prem !== undefined && (truthy(prem) || falsy(prem))) return { access: null, plan: truthy(prem) ? 'premium' : 'free' };
  return { access: /🔒|\blocked\b|premium only|pro only/i.test(info) ? 'locked' : null, plan: null };
}
let accountCache = null;
async function awaazPlan() {
  if (accountCache && Date.now() - accountCache.t < 10 * 60 * 1000) return accountCache.v;
  let v = null;
  try {
    const c = awaazClient();
    if ((await c.tools()).some((t) => t.name === 'get_account')) {
      const res = await c.call('get_account', {});
      const sc = res && res.structuredContent;
      const fromObj = (o) => { if (!o || typeof o !== 'object') return null; for (const [k, x] of Object.entries(o)) { if (/^(plan|plan_?name|subscription|tier|current_?plan)$/i.test(k)) { const f = typeof x === 'object' ? (x && (x.name || x.title || x.id)) : x; if (f) return String(f); } if (x && typeof x === 'object') { const d = fromObj(x); if (d) return d; } } return null; };
      let txt = resultText(res);
      try { v = fromObj(sc) || fromObj(JSON.parse(txt.trim().replace(/^```\w*\n?|```$/g, ''))); } catch (_) { /* text */ }
      learnVersions(versionsFrom(txt));
      if (!v) { const m = txt.match(/\b(?:plan|subscription|tier)\b\**\s*[:=\-–]\s*\**\s*([A-Za-z][\w +.-]{1,30})/i); if (m) v = m[1].trim().replace(/[*_`]+$/g, ''); }
    }
  } catch (_) { /* no plan info */ }
  accountCache = { t: Date.now(), v };
  return v;
}
// mark every voice with access ('ok' | 'locked' | 'unknown') and where that came from
async function markAccess(voices) {
  const plan = await awaazPlan();
  const mine = planRank(plan), seen = learned();
  return voices.map((x) => {
    let { access, plan: need } = accessOf(x.raw, x.info);
    let why = access ? 'listed by AI Awaaz' : '';
    if (!access && need && mine !== null && planRank(need) !== null) { access = planRank(need) <= mine ? 'ok' : 'locked'; why = `needs ${need}`; }
    const vv = planVersions(), xv = voiceVersion(x);
    if (vv.length && xv && !access) { access = vv.includes(xv) ? 'ok' : 'locked'; why = vv.includes(xv) ? `listed by AI Awaaz as ${xv}` : `needs AI Awaaz ${xv} (your plan: ${vv.join(', ')})`; }
    if (/^(mine|own|custom|cloned?)[:]/i.test(x.id) && !access) { access = 'ok'; why = 'your own voice'; }
    const l = seen[x.id] || seen[x.name];
    if (l) { access = l.ok ? 'ok' : 'locked'; why = l.ok ? 'worked before' : 'refused for your plan'; }
    return { ...x, access: access || 'unknown', why, need: need || null };
  });
}

// Try each voice once with a very short text (a few characters of credit each) to find out which ones the plan includes.
const checkJob = { running: false };
async function checkVoices({ onlyUnknown = true } = {}) {
  if (checkJob.running) return checkJob;
  const c = awaazClient();
  const gen = (await c.tools()).find((t) => t.name === 'generate_speech');
  if (!gen) throw new Error('AI Awaaz has no generate_speech tool.');
  const a = argNames(gen);
  const list = await markAccess(await listVoices('aiawaaz'));
  const todo = list.filter((x) => !onlyUnknown || x.access === 'unknown');
  Object.assign(checkJob, { running: true, total: todo.length, done: 0, ok: 0, locked: 0, error: null, started: Date.now() });
  (async () => {
    for (const x of todo) {
      try {
        const vals = await awaazVoiceArgs(gen, a.voice, x.id);
        let ok = false, msg = '';
        for (const val of vals.slice(0, 2)) {
          try { await awaazPaced(() => c.call('generate_speech', { [a.text]: 'नमस्ते', [a.voice]: val })); ok = true; break; }
          catch (e) { msg = e.message; if (!PLAN_ERR.test(e.message)) break; }
        }
        if (ok || PLAN_ERR.test(msg)) { learnVoice(x.id, ok, msg); checkJob[ok ? 'ok' : 'locked']++; }
      } catch (e) { checkJob.error = e.message; }
      checkJob.done++;
    }
    checkJob.running = false;
  })().catch((e) => Object.assign(checkJob, { running: false, error: e.message }));
  return checkJob;
}

async function aiawaazInfo(what) {
  const c = awaazClient();
  if (what === 'voices') {
    const tool = (await c.tools()).find((t) => t.name === 'list_voices');
    const args = {};
    const props = ((tool && tool.inputSchema) || {}).properties || {};
    if (props.limit) args.limit = 100;
    const gen = (await c.tools()).find((t) => t.name === 'generate_speech');
    return `generate_speech parameters:\n${JSON.stringify((gen && gen.inputSchema) || {}, null, 2)}\n\nlist_voices:\n${resultText(await c.call('list_voices', args))}`;
  }
  return resultText(await c.call('get_account', {}));
}

// ---------------------------------------------------------------- voice lists (for the Settings dropdown)
const OPENAI_VOICES = [
  ['onyx', 'Onyx', 'male · deep, authoritative'], ['ash', 'Ash', 'male · clear, warm'], ['echo', 'Echo', 'male · calm'],
  ['ballad', 'Ballad', 'male · soft, expressive'], ['verse', 'Verse', 'male · versatile'], ['fable', 'Fable', 'neutral · storyteller'],
  ['sage', 'Sage', 'female · calm, wise'], ['coral', 'Coral', 'female · bright'], ['nova', 'Nova', 'female · energetic'],
  ['shimmer', 'Shimmer', 'female · gentle'], ['alloy', 'Alloy', 'neutral · balanced'], ['marin', 'Marin', 'female · natural (gpt-4o-mini-tts)'],
  ['cedar', 'Cedar', 'male · natural (gpt-4o-mini-tts)'],
].map(([id, name, info]) => ({ id, name, info }));

const pick = (o, keys) => { for (const k of keys) if (o[k] != null && o[k] !== '') return o[k]; return null; };
const flat = (v) => (Array.isArray(v) ? v.join('/') : v && typeof v === 'object' ? Object.values(v).filter((x) => typeof x === 'string').join(' · ') : v);

// AI Awaaz voice references look like "platform:5316" or "mine:42"
const REF_RE = /^(?:[a-z][a-z_-]*:[\w.-]+|AIA(?:-[A-Z0-9]{2,8}){2,})$/i; // "AIA-8FK3-PQ2M-X7TR", older "lib:12" / "own:3"
// Turn one voice object (any reasonable field names) into {id, name, info, preview}.
function normVoice(o) {
  if (typeof o === 'string') return { id: o, name: o, info: '' };
  if (!o || typeof o !== 'object') return null;
  const ref = Object.entries(o).find(([k, v]) => /^(voice|voice_ref|ref|reference)$/i.test(k) && typeof v === 'string' && REF_RE.test(v));
  const id = ref ? ref[1] : pick(o, ['voice_ref', 'voiceRef', 'voice_reference', 'voiceReference', 'reference', 'ref', 'voice_id', 'voiceId', 'id', 'slug', 'key', 'code', 'name']);
  if (id == null) return null;
  const name = pick(o, ['name', 'display_name', 'displayName', 'title', 'label']) || id;
  const bits = [];
  for (const k of ['gender', 'language', 'languages', 'lang', 'accent', 'age', 'style', 'tone', 'category', 'use_case', 'model', 'version', 'tier']) {
    const v = flat(o[k]); if (v && typeof v !== 'object' && !bits.includes(String(v))) bits.push(String(v));
  }
  if (o.labels && typeof o.labels === 'object') for (const v of Object.values(o.labels)) if (typeof v === 'string' && !bits.includes(v)) bits.push(v);
  const desc = pick(o, ['description', 'desc', 'about']);
  const preview = pick(o, ['preview_url', 'previewUrl', 'sample_url', 'sampleUrl', 'sample', 'preview', 'audio_url', 'demo_url']);
  return { id: String(id), name: String(name), info: [bits.join(' · '), typeof desc === 'string' ? desc.slice(0, 90) : ''].filter(Boolean).join(' — '),
    preview: typeof preview === 'string' && /^https?:/.test(preview) ? preview : null, raw: o };
}

// Find the biggest array of voice-like things inside parsed JSON.
function voicesFromJson(j) {
  let best = [];
  const walk = (v, depth) => {
    if (depth > 4 || !v) return;
    if (Array.isArray(v)) {
      const list = v.map(normVoice).filter(Boolean);
      if (list.length > best.length) best = list;
      v.forEach((x) => x && typeof x === 'object' && walk(x, depth + 1));
    } else if (typeof v === 'object') Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  walk(j, 0);
  return best;
}

// Plain-text lists, e.g. "- Bunty (id: bunty_v3) - male, Hindi" or "1. Name | ID: abc | female".
function voicesFromTable(text) {
  // markdown table: | Name | Voice | Gender | ...
  const rows = String(text).split(/\r?\n/).filter((l) => /^\s*\|.*\|\s*$/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l))
    .map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.replace(/[`*]/g, '').trim()));
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.toLowerCase());
  const col = (re) => head.findIndex((h) => re.test(h));
  const ci = col(/^(voice|voice[_ ]?ref|reference|ref)$/), ni = col(/name|title/), ii = col(/^(voice[_ ]?id|id)$/);
  return rows.slice(1).map((r) => {
    const refCell = r.find((c) => REF_RE.test(c));
    const id = (ci >= 0 && r[ci]) || refCell || (ii >= 0 && r[ii]) || (ni >= 0 && r[ni]);
    if (!id) return null;
    const name = (ni >= 0 && r[ni]) || id;
    const info = r.filter((c, k) => k !== ci && k !== ni && k !== ii && c && c !== id).join(' · ').slice(0, 90);
    return { id, name, info, preview: null, raw: Object.fromEntries(head.map((h, k) => [h, r[k]])) };
  }).filter(Boolean);
}

function voicesFromText(text) {
  const table = voicesFromTable(text);
  if (table.length) return table;
  const out = [];
  for (let line of String(text).split(/\r?\n/)) {
    line = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\*\*/g, '').trim();
    if (!line || line.length > 300) continue;
    const refm = line.match(/`?\b((?:platform|mine|own|lib|shared|custom|library|cloned?)[:][\w.-]+|AIA(?:-[A-Z0-9]{2,8}){2,})`?/i);
    const idm = refm ? [refm[0], refm[1]] : line.match(/\b(?:voice[_ ]?id|id)\b\s*[:=]\s*`?([\w.\-]+)`?/i);
    const nm = line.match(/\bname\b\s*[:=]\s*([^,|;\n()]+)/i);
    if (!idm && !nm) continue;
    const id = idm ? idm[1] : nm[1].trim();
    let name = nm ? nm[1].trim() : line.split(/\s*[(|,—–]\s*|\s+-\s+/)[0].replace(/\b(?:voice[_ ]?id|id)\b\s*[:=].*/i, '').trim();
    if (!name) name = id;
    const info = line.replace(idm ? idm[0] : '', '').replace(nm ? nm[0] : '', '').replace(name, '').replace(/[()|,:;—–\-\s]+/g, ' ').trim().slice(0, 90);
    if (!out.some((v) => v.id === id)) out.push({ id, name, info, preview: null });
  }
  return out;
}

function parseVoiceList(res) {
  let list = [];
  if (res && res.structuredContent) list = voicesFromJson(res.structuredContent);
  for (const c of (!list.length && res && res.content) || []) {
    if (c.type !== 'text' || !c.text) continue;
    const t = c.text.trim().replace(/^```\w*\n?|```$/g, '');
    try { const l = voicesFromJson(JSON.parse(t)); if (l.length > list.length) list = l; } catch (_) {}
  }
  if (!list.length) list = voicesFromText(resultText(res));
  return list;
}

const voiceCache = new Map();
async function listVoices(provider, fresh = false) {
  const s = settings();
  const key = provider === 'aiawaaz' ? s.aiawaaz_key : provider === 'elevenlabs' ? s.elevenlabs_key : '';
  const ck = `${provider}:${key || ''}:${provider === 'aiawaaz' ? planVersions().join(',') : ''}`;
  const hit = voiceCache.get(ck);
  if (!fresh && hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.v;
  let voices;
  if (provider === 'edge') return require('./edgetts').VOICES.map(([id, name]) => ({ id, name: name.split(' · ')[0], info: name.split(' · ').slice(1).join(' · ') }));
  if (provider === 'openai') voices = OPENAI_VOICES;
  else if (provider === 'elevenlabs') {
    if (!key) throw new Error('Add your ElevenLabs API key first, then load the voices.');
    const r = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`ElevenLabs voices: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    voices = ((await r.json()).voices || []).map(normVoice).filter(Boolean);
    // On the free plan the API may only use ElevenLabs' default voices and your own; Voice Library voices need a paid
    // plan (the ElevenLabs website can still use them, which is why they work there)
    let tier = '';
    try { const sub = await fetch('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(20000) }); if (sub.ok) tier = String((await sub.json()).tier || ''); } catch (_) { /* unknown */ }
    const free = /^free$/i.test(tier);
    voices = voices.map((v) => {
      const raw = v.raw || {}, cat = String(raw.category || '');
      // usable: ElevenLabs' default voices, or voices you made yourself; voices added from the Voice Library
      // (even "generated" ones such as Sanjay) belong to someone else
      const own = raw.is_owner === true || (raw.is_owner == null && !(raw.sharing && (raw.sharing.original_voice_id || raw.sharing.public_owner_id)) && /^(cloned|generated)$/i.test(cat));
      // instant voice clones (category "cloned") also need a paid plan, even your own (ElevenLabs: ivc_not_permitted)
      const clone = /^cloned$/i.test(cat);
      const locked = free && !/^premade$/i.test(cat) && (!own || clone);
      return { ...v, access: locked ? 'locked' : 'ok', why: locked ? (clone && own ? 'Your instant voice clone: the API needs a paid plan (Starter or higher)' : 'Voice Library voice: the API needs a paid plan') : '', plan: tier };
    }).sort((a, b) => (a.access === b.access ? 0 : a.access === 'ok' ? -1 : 1));
  } else if (provider === 'aiawaaz') {
    const c = awaazClient();
    const tool = (await c.tools()).find((t) => t.name === 'list_voices');
    if (!tool) throw new Error('AI Awaaz has no list_voices tool.');
    const props = (tool.inputSchema || {}).properties || {};
    const args = {};
    if (props.limit) args.limit = 100;
    if (props.page_size) args.page_size = 100;
    const vpl = versionParam(tool), vv = planVersions();
    if (vpl && vv.length) { const x = versionValue(vpl.prop, vv[vv.length - 1]); if (x != null) args[vpl.key] = x; }
    const res = await c.call('list_voices', args);
    voices = parseVoiceList(res);
    if (!voices.length) throw new Error(`Could not read the voice list. AI Awaaz said: ${resultText(res).slice(0, 300)}`);
  } else throw new Error(`${provider} has no voice list.`);
  voices.sort((a, b) => a.name.localeCompare(b.name));
  voiceCache.set(ck, { t: Date.now(), v: voices });
  return voices;
}

async function synthesize(text, outPath, voice = null, provider = null) {
  const s = settings();
  provider = provider || s.provider || 'none';
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  if (provider === 'none') return { ok: false, note: 'No TTS provider set (Settings > Narration voice). Timing will be estimated and the line will be silent.' };
  if (UPLOAD_PROVIDERS.has(provider)) return { ok: false, upload: true, note: uploadNote(provider) };
  let buf;
  if (provider === 'openai') {
    const key = s.openai_key || ((store.getSetting('providers', {}) || {}).openai || {}).api_key;
    if (!key) throw new Error('OpenAI TTS needs an OpenAI API key (Settings > Narration voice).');
    const body = { model: s.openai_model || 'gpt-4o-mini-tts', voice: voice || s.openai_voice || 'onyx', input: text, response_format: 'mp3' };
    if (s.openai_instructions) body.instructions = s.openai_instructions;
    const r = await fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(300000) });
    if (!r.ok) throw new Error(`OpenAI TTS error ${r.status}: ${(await r.text()).slice(0, 400)}`);
    buf = Buffer.from(await r.arrayBuffer());
  } else if (provider === 'elevenlabs') {
    const key = s.elevenlabs_key, vid = voice || s.elevenlabs_voice;
    if (!key || !vid) throw new Error('ElevenLabs needs an API key and a voice ID (Settings > Narration voice).');
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(vid)}?output_format=mp3_44100_128`, {
      method: 'POST', headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: s.elevenlabs_model || 'eleven_multilingual_v2' }), signal: AbortSignal.timeout(300000) });
    if (!r.ok) {
      const body = (await r.text()).slice(0, 400);
      if (/ivc_not_permitted|cloned voices are not available/i.test(body)) throw new Error(`ElevenLabs error ${r.status}: instant voice clones (like your own cloned voice) need a paid ElevenLabs plan; on the free plan the API can only use ElevenLabs' default voices. Choose one of those in Settings → Narration voice. (${body.slice(0, 160)})`);
      if (/paid_plan_required|library voices/i.test(body)) throw new Error(`ElevenLabs error ${r.status}: this is a Voice Library voice, and on the free plan the API can only use ElevenLabs' default voices (e.g. Rachel, Adam, Brian) Choose one of those in Settings → Narration voice (the list now shows only voices your plan can use). (${body.slice(0, 160)})`);
      throw new Error(`ElevenLabs error ${r.status}: ${body}`);
    }
    buf = Buffer.from(await r.arrayBuffer());
  } else if (provider === 'aiawaaz') {
    buf = await aiawaazSpeech(text, voice);
  } else if (provider === 'edge') {
    const edge = require('./edgetts');
    const ch = require('./channels').profile();
    buf = await edge.speak(text, { voice: voice || s.edge_voice || edge.defaultVoice(ch.language), rate: s.edge_rate || '+0%' });
  } else throw new Error(`Unknown TTS provider ${provider}`);
  if (path.extname(outPath).toLowerCase() === '.mp3') fs.writeFileSync(outPath, buf);
  else {
    const tmp = outPath + '.tmp.mp3';
    fs.writeFileSync(tmp, buf);
    await ff.run(['-i', tmp, outPath]);
    fs.unlinkSync(tmp);
  }
  return { ok: true, seconds: +(await ff.duration(outPath)).toFixed(2) };
}

// ---------------------------------------------------------------- several voices in priority order
const API_PROVIDERS = ['aiawaaz', 'elevenlabs', 'openai', 'edge'];
function ready(provider, s = settings()) {
  if (provider === 'aiawaaz') return !!s.aiawaaz_key;
  if (provider === 'elevenlabs') return !!(s.elevenlabs_key && s.elevenlabs_voice);
  if (provider === 'openai') return !!(s.openai_key || ((store.getSetting('providers', {}) || {}).openai || {}).api_key);
  if (provider === 'edge') return true;
  return false;
}
// main voice first, then the backups the user ticked (in their order), skipping any that aren't set up
function chain(s = settings()) {
  const main = s.provider || 'none';
  if (!API_PROVIDERS.includes(main)) return [main];
  const list = [main, ...(Array.isArray(s.backups) ? s.backups : [])].filter((x, i, a) => API_PROVIDERS.includes(x) && a.indexOf(x) === i);
  return list.filter((x, i) => i === 0 || ready(x, s));
}
const voiceOf = (provider, s = settings()) => {
  if (provider === 'edge') return s.edge_voice || require('./edgetts').defaultVoice(require('./channels').profile().language);
  return s[`${provider}_voice`] || '';
};
// errors that won't go away by waiting (account, key, plan, voice) -> switch to the next voice straight away
const HARD_ERR = /voice reference|voice.*(invalid|not found)|unknown voice|not included in your plan|subscription includes|401|403|api key|unauthori|forbidden|credit|balance|insufficient|quota|402|payment|needs an? .*key/i;

function uploadNote(provider) {
  const app = 'their voice app (or record it themselves)';
  return `The narration voice is made outside the app with ${app}. Do this instead of tts_generate:\n` +
    '1. Write voiceover_script.txt: every narration line from film.json, in order, one per paragraph, separated by a blank line, with no ids or notes.\n' +
    `2. Call request_approval titled "Record the voice-over" asking the user to paste voiceover_script.txt into ${app}, choose a voice, export ONE MP3 of the whole script, and upload it on the Files tab (or send it to the Telegram bot). Show voiceover_script.txt.\n` +
    '3. When they approve, find the MP3 in uploads/, run audio_silences on it, choose the pauses between lines (one fewer cut than lines), and split_audio into audio/<id>.mp3. Then run check_film and confirm the line lengths look right.';
}

module.exports = {
  _awaazPaced: (...a) => awaazPaced(...a), TTS_PROVIDERS, API_PROVIDERS, ready, chain, voiceOf, HARD_ERR, UPLOAD_PROVIDERS, synthesize, settings, uploadNote, aiawaazInfo, listVoices, parseVoiceList, OPENAI_VOICES, argNames, audioUrl, AIAWAAZ_URL,
  markAccess, awaazPlan, planVersions, versionsFrom, checkVoices, checkJob, accessOf, PLAN_ERR, learnVoice };
