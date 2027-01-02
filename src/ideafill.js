'use strict';
// Auto-fill: keeps each channel's ideas queue filled with TRENDING topics in the channel's niche.
// Every few hours, for every queue of a channel with auto-fill on (films and/or Shorts, whatever the channel makes):
// when fewer than "keep" ideas are waiting, today's trends (Google Trends, Google News, Wikipedia) are read and
// the AI picks the ones that fit the channel's niche, as ideas of the right type, never one already made or queued.
// Ideas it adds are marked auto: "trends" (Ideas page: 🔥) and can be edited, reordered or deleted like any other.
const store = require('./store');

const EVERY_H = 6; // at most one fill per queue in this many hours (a manual "Fill now" ignores it)
const DEFAULT = { enabled: false, keep: 6 };
const channels = () => require('./channels');
const stateKey = 'ideafill_state';
const st = () => store.getSetting(stateKey, {}) || {};
const setSt = (fn) => { const s = st(); fn(s); store.setSetting(stateKey, s); };

const settingsOf = (c) => ({ ...DEFAULT, ...(c.autofill || {}), keep: Math.max(1, Math.min(30, +((c.autofill || {}).keep || DEFAULT.keep))) });
const linesOf = (c) => [...(c.main || c.makes.documentary || c.makes.motion ? ['films'] : []), ...(c.main || c.makes.shorts ? ['shorts'] : [])];

// today's trend lists, read once an hour for all channels
let cache = null;
async function trendLists(geo = 'IN', lang = 'en') {
  const key = `${geo}|${lang}`;
  if (cache && cache.key === key && Date.now() - cache.at < 3600e3) return cache.lists;
  const T = require('./trends');
  const safe = (p) => p.catch(() => []);
  const [google, news, wiki] = await Promise.all([safe(T.googleTrends(geo)), safe(T.googleNews(geo)), safe(T.wikipediaTop(lang))]);
  if (!google.length && !news.length && !wiki.length) throw new Error('Could not read any trend source right now');
  const lists = { google, news, wiki };
  cache = { key, at: Date.now(), lists };
  return lists;
}

const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
function known(chId) {
  const titles = [...store.projects().map((p) => p.title), ...store.ideas().map((i) => i.title)];
  return { titles: titles.slice(-150), has: (t) => { const n = norm(t); return titles.some((x) => { const m = norm(x); return m === n || (n.length > 12 && (m.includes(n) || n.includes(m))); }); } };
}

async function suggest(c, line, n) {
  const llm = require('./llm');
  const prof = channels().run(c.id, () => channels().profile());
  const lang = c.language || prof.language || 'English';
  const L = await trendLists('IN', /hindi|hinglish/i.test(lang) ? 'hi' : 'en');
  const niche = (!c.main && c.niche) || prof.style || prof.description || 'documentaries';
  const shortsLine = line === 'shorts';
  const motion = shortsLine || (!c.main && !c.makes.documentary);
  const what = shortsLine ? 'YouTube Shorts (25-55 s animated Motion Graphics explainers with big numbers, charts, a formula or a timeline)'
    : motion ? 'long animated Motion Graphics explainer videos (3-10 min: numbers, charts, timelines)' : 'narrated documentary films (8-15 min, archive photos, maps and documents)';
  const k = known(c.id);
  const list = (a, f) => a.slice(0, 35).map((x, i) => `${i + 1}. ${f(x)}`).join('\n') || '(none)';
  // YouTube: what is watched now in this niche (Shorts-length for the Shorts queue), with view counts
  const yt = await youtubeNow(c, niche, shortsLine, lang);
  const fmtViews = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));
  const prompt = `Pick ${n} TRENDING topics for ${what} on the YouTube channel "${c.name}".
Channel niche: ${niche}
Viewers: India, watching in ${lang}.
Use the trend lists below: every idea must come from a trend item (what people search, read or watch now) AND fit the niche. Prefer topics that the YouTube list shows already pull views in this niche, with a fresh angle. If fewer trends fit,
give an evergreen idea in the niche that is timely because of a trend nearby (a related date, a price change, a news event).
The idea is the explanation BEHIND the trend (how it works, why it happens, the numbers, the history), not the news itself.
Skip gossip, match scores, exam results, box office. Be fair and factual on sensitive news; no financial or medical advice.
Do NOT repeat these films or ideas (or near-copies): ${JSON.stringify(k.titles.slice(-100))}

GOOGLE TRENDS (searches today):
${list(L.google, (x) => `${x.title}${x.news && x.news.length ? ` — ${x.news.slice(0, 2).join(' | ')}` : ''}`)}

GOOGLE NEWS (last days):
${list(L.news, (x) => x.title)}

WIKIPEDIA MOST READ:
${list(L.wiki, (x) => x.title)}

YOUTUBE, most watched in the last 30 days about this niche${shortsLine ? ' (Shorts)' : ''}: learn which topics and hooks pull views, don't copy titles:
${yt ? list(yt.niche, (x) => `${x.title} — ${x.channel}${x.views ? ` — ${fmtViews(x.views)} views` : ''}`) : '(YouTube not connected)'}

YOUTUBE, trending in India today:
${yt ? list(yt.popular, (x) => `${x.title} — ${x.channel}`) : '(YouTube not connected)'}

Titles ${lang === 'English' ? 'in English' : `in ${lang === 'Hinglish' ? 'Hinglish written in Roman letters' : lang}`}, catchy, max 70 characters.
Reply as JSON: {"ideas": [{"title": "…", "notes": "what to explain and the angle, the numbers or sources to use", "why_now": "the trend it comes from", "category": "money|science|history|facts|tech|health|general"}]}`;
  const j = await llm.completeJson(prompt, 'You are a YouTube channel strategist. Reply with JSON only.');
  return ((j && j.ideas) || []).filter((x) => x && x.title && !k.has(x.title)).slice(0, n);
}

// YouTube lists for a channel (needs any connected YouTube login; an hour's cache; ~102 of the 10,000 daily quota)
const ytCache = new Map();
async function youtubeNow(c, niche, shorts, lang) {
  const key = `${c.id}|${shorts ? 's' : 'l'}`;
  const hit = ytCache.get(key);
  if (hit && Date.now() - hit.at < 3600e3) return hit.v;
  const T = require('./trends');
  const q = String(niche || '').split(/[,;.]/)[0].slice(0, 80);
  const all = await T.youtubePopular('IN', q, { shorts, long: !shorts, account: c.id, lang: /english/i.test(lang) ? 'en' : 'hi', max: 20 }).catch(() => null);
  const v = all ? { niche: all.filter((x) => x.theme).sort((a, b) => (b.views || 0) - (a.views || 0)), popular: all.filter((x) => !x.theme) } : null;
  ytCache.set(key, { at: Date.now(), v });
  return v;
}

// top up one queue of a channel (line: films | shorts)
async function fillLine(c, line, { force = false } = {}) {
  const ap = require('./autopilot');
  const s = settingsOf(c);
  const have = ap.queuedIdeas(line, c.id).length;
  const need = s.keep - have;
  if (need <= 0) return { line, added: 0, have };
  const key = `${c.id}:${line}`;
  if (!force && Date.now() - (st()[key] || 0) < EVERY_H * 3600e3) return { line, added: 0, have, later: true };
  setSt((x) => { x[key] = Date.now(); });
  const ideas = await suggest(c, line, Math.min(need, 10));
  const I = require('./ideas');
  const cat = line === 'shorts' ? ap.shortsSettings(c.id).category : ap.settings(c.id).motion_category;
  const S = require('./motion/script');
  const type = line === 'shorts' ? { film_type: 'motion', motion_format: 'short' } : (!c.main && !c.makes.documentary) ? { film_type: 'motion', motion_format: 'long' } : {};
  for (const x of ideas) {
    const category = S.CATEGORIES.includes(x.category) && x.category !== 'news' ? x.category : cat;
    store.addIdea({ title: String(x.title).slice(0, 120), notes: [x.notes, x.why_now && `Why now: ${x.why_now}`].filter(Boolean).join('\n'), status: 'idea', pos: I.nextPos(),
      channel_id: c.id, auto: 'trends', ...type, ...(type.film_type === 'motion' ? { motion_category: category } : {}) });
  }
  return { line, added: ideas.length, have: have + ideas.length };
}

async function fill(chId, opts = {}) {
  const c = channels().get(chId);
  if (!c) throw new Error('No such channel');
  const out = [];
  for (const line of linesOf(c)) {
    try { out.push(await fillLine(c, line, opts)); } catch (e) { out.push({ line, added: 0, error: e.message }); }
  }
  const added = out.reduce((a, x) => a + x.added, 0);
  if (added && c.alerts !== 'off') {
    const parts = out.filter((x) => x.added).map((x) => `${x.added} ${x.line === 'shorts' ? 'Short' : 'film'} idea${x.added > 1 ? 's' : ''}`);
    require('./telegram').broadcast(`🔥 ${c.main ? '' : `[${c.name}] `}Added ${parts.join(' and ')} from today's trends to the queue. Check or reorder them in Ideas.`).catch(() => {});
  }
  return { channel: c.id, added, lines: out };
}

// called every minute by the autopilot (one process only); each queue is looked at every few hours
let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    for (const c of channels().list()) {
      if (!settingsOf(c).enabled) continue;
      await fill(c.id).catch(() => {});
    }
  } finally { running = false; }
}

module.exports = { fill, tick, settingsOf, DEFAULT, EVERY_H, _trendLists: trendLists };
