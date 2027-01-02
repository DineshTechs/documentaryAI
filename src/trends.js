'use strict';
// Trending topics → documentary ideas.
// Sources (all free, no key): Google Trends daily searches (RSS), Wikipedia's most-read articles, Wikipedia
// "on this day" (round anniversaries in the coming week) and, when YouTube is connected, YouTube's most popular
// videos for the region (plus a YouTube search when you give a theme). The AI then picks the topics that can
// carry a real documentary (background, a story, archive pictures) and turns them into film ideas.
const store = require('./store');
const llm = require('./llm');

const UA = 'DocumentaryStudio/1.0 (trending ideas; https://documentarychannel.live)';
const TTL = 3 * 3600e3; // reuse a search for 3 hours unless you refresh

async function get(url, { json = true, headers = {}, timeout = 15000 } = {}) {
  const r = await fetch(url, { headers: { 'user-agent': UA, ...headers }, signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return json ? r.json() : r.text();
}
const decode = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
const tag = (xml, t) => { const m = xml.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? decode(m[1]) : ''; };

// ---------------------------------------------------------------- sources
async function googleTrends(geo) {
  const xml = await get(`https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`, { json: false });
  return (xml.match(/<item>[\s\S]*?<\/item>/g) || []).slice(0, 25).map((it) => ({
    title: tag(it, 'title'), traffic: tag(it, 'ht:approx_traffic'),
    news: (it.match(/<ht:news_item_title>[\s\S]*?<\/ht:news_item_title>/g) || []).slice(0, 2).map((n) => tag(n, 'ht:news_item_title')),
    url: `https://trends.google.com/trends/explore?geo=${geo}&q=${encodeURIComponent(tag(it, 'title'))}`,
  })).filter((x) => x.title);
}

// Google News top stories for the region (English + the region's main language): what people are reading about today
const NEWS_LANGS = { IN: ['en-IN', 'hi'], PK: ['en-PK', 'ur'], BD: ['en-BD', 'bn'], NP: ['en-NP', 'ne'], AE: ['en-AE', 'ar'], JP: ['ja'], DE: ['de'], FR: ['fr'], BR: ['pt-BR'] };
async function googleNews(geo) {
  const out = [], seen = new Set();
  for (const hl of NEWS_LANGS[geo] || ['en-' + geo]) {
    const base = hl.split('-')[0];
    try {
      const xml = await get(`https://news.google.com/rss?hl=${hl}&gl=${geo}&ceid=${geo}:${base}`, { json: false });
      for (const it of (xml.match(/<item>[\s\S]*?<\/item>/g) || []).slice(0, 25)) {
        const full = tag(it, 'title'); const src = tag(it, 'source');
        const title = src && full.endsWith(` - ${src}`) ? full.slice(0, -src.length - 3) : full;
        const k = title.toLowerCase().slice(0, 60);
        if (!title || seen.has(k)) continue; seen.add(k);
        const when = Date.parse(tag(it, 'pubDate'));
        if (when && Date.now() - when > 3 * 86400e3) continue; // only the last 3 days
        out.push({ title, source: src, when: when ? new Date(when).toISOString() : '', url: tag(it, 'link') });
      }
    } catch (e) { if (!out.length && hl === (NEWS_LANGS[geo] || ['en-' + geo]).slice(-1)[0]) throw e; }
  }
  return out.slice(0, 40);
}

const SKIP_WIKI = /^(Main_Page|Special:|Wikipedia:|Portal:|File:|Help:|Talk:|User:|Template:|Category:|मुखपृष्ठ|विशेष:|XXX|Cleopatra_\(TV)/;
async function wikipediaTop(lang) {
  // yesterday's list appears a few hours after midnight UTC; fall back one more day
  for (const back of [1, 2]) {
    const d = new Date(Date.now() - back * 86400e3);
    const ymd = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
    try {
      const j = await get(`https://wikimedia.org/api/rest_v1/metrics/pageviews/top/${lang}.wikipedia/all-access/${ymd}`);
      const arts = ((j.items || [])[0] || {}).articles || [];
      return arts.filter((a) => !SKIP_WIKI.test(a.article) && !/^\d{4}_in_/.test(a.article)).slice(0, 30)
        .map((a) => ({ title: a.article.replace(/_/g, ' '), views: a.views, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(a.article)}` }));
    } catch (e) { if (back === 2) throw e; }
  }
  return [];
}

// events whose anniversary in the next 7 days is a round number (25, 50, 75, 100 … years; 10/20/30 … for recent ones)
const REGION_WORDS = {
  IN: /India|Indian|Hindu|Delhi|Mumbai|Bombay|Calcutta|Kolkata|Madras|Chennai|Bengal|Punjab|Kashmir|Mughal|Maratha|Raj\b|Gandhi|Nehru|Bose|Ambedkar|Tagore|Patel|Sikh|Ganges|Himalaya|Pakistan|Bangladesh|Sri Lanka|Nepal|ISRO|Kerala|Gujarat|Hyderabad|Goa|Portuguese India|East India Company/i,
  PK: /Pakistan|Karachi|Lahore|Jinnah|India|Indus|Punjab|Sindh/i, BD: /Bangladesh|Dhaka|Bengal|India/i, NP: /Nepal|Kathmandu|Himalaya|Everest|India/i,
};
const regionRe = (geo) => REGION_WORDS[geo] || null;
async function anniversaries(lang, geo = 'IN') {
  const out = [];
  const near = regionRe(geo);
  const days = [...Array(7)].map((_, i) => new Date(Date.now() + i * 86400e3));
  await Promise.all(days.map(async (d) => {
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0'), dd = String(d.getUTCDate()).padStart(2, '0');
    try {
      const j = await get(`https://api.wikimedia.org/feed/v1/wikipedia/${lang}/onthisday/events/${mm}/${dd}`);
      for (const ev of j.events || []) {
        const ago = d.getUTCFullYear() - ev.year; // the anniversary's own year (dates after 31 Dec are next year)
        if (!(ago > 0 && ago <= 500 && (ago % 25 === 0 || (ago <= 60 && ago % 10 === 0)))) continue;
        const pg = (ev.pages || [])[0] || {};
        const title = decode(ev.text).slice(0, 200);
        // most interesting first: events of the viewers' region, then the big round numbers (50, 100, 250 …), then recent ones
        const local = !!(near && near.test(`${title} ${(ev.pages || []).map((x) => x.title || '').join(' ')}`));
        const round = ago % 100 === 0 ? 3 : ago % 50 === 0 ? 2 : ago % 25 === 0 ? 1 : 0;
        out.push({ title, date: `${d.getUTCFullYear()}-${mm}-${dd}`, years: ago, year: ev.year, local, rank: (local ? 10 : 0) + round + (ago <= 150 ? 1 : 0),
          url: pg.content_urls && pg.content_urls.desktop ? pg.content_urls.desktop.page : '' });
      }
    } catch (_) { /* one day missing is fine */ }
  }));
  return out.sort((a, b) => b.rank - a.rank || a.date.localeCompare(b.date)).slice(0, 25);
}

// YouTube: what India watches now (most popular) and the most watched videos about a theme in the last 30 days.
// opts.shorts: only Shorts-length videos for the theme search; opts.account: whose YouTube login to use (any works)
async function youtubePopular(geo, theme, opts = {}) {
  const youtube = require('./youtube');
  let token;
  try { token = await youtube.accessToken(opts.account && youtube.connectedAs(opts.account) ? opts.account : 'main'); } catch (_) { return null; } // not connected: skip quietly
  const h = { authorization: `Bearer ${token}` };
  const vids = [];
  const j = await get(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&chart=mostPopular&regionCode=${encodeURIComponent(geo)}&maxResults=25`, { headers: h });
  for (const v of j.items || []) vids.push({ title: v.snippet.title, channel: v.snippet.channelTitle, views: +(v.statistics || {}).viewCount || 0, url: `https://youtu.be/${v.id}` });
  if (theme) {
    // the most watched videos about your theme in the last 30 days (costs 100 of the daily 10,000 quota)
    const after = new Date(Date.now() - 30 * 86400e3).toISOString();
    const dur = opts.shorts ? '&videoDuration=short' : opts.long ? '&videoDuration=medium' : '';
    const s = await get(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&order=viewCount&maxResults=${opts.max || 15}&regionCode=${encodeURIComponent(geo)}&relevanceLanguage=${opts.lang || 'hi'}&publishedAfter=${after}${dur}&q=${encodeURIComponent(theme)}`, { headers: h }).catch(() => null);
    const ids = ((s && s.items) || []).map((v) => v.id.videoId).filter(Boolean);
    // their view counts, so the AI sees what really works (1 quota unit)
    const stats = ids.length ? await get(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids.join(',')}`, { headers: h }).catch(() => null) : null;
    const views = Object.fromEntries(((stats && stats.items) || []).map((v) => [v.id, +(v.statistics || {}).viewCount || 0]));
    for (const v of (s && s.items) || []) vids.push({ title: decode(v.snippet.title), channel: v.snippet.channelTitle, theme: true, views: views[v.id.videoId] || 0, url: `https://youtu.be/${v.id.videoId}` });
  }
  return vids;
}

// ---------------------------------------------------------------- ideas
async function find({ geo = 'IN', lang = 'en', theme = '', refresh = false } = {}) {
  geo = String(geo || 'IN').toUpperCase().slice(0, 2);
  lang = /^[a-z]{2,3}$/.test(lang) ? lang : 'en';
  theme = String(theme || '').trim().slice(0, 120);
  const key = `${geo}|${lang}|${theme.toLowerCase()}`;
  const cache = store.getSetting('trends_cache', null);
  if (!refresh && cache && cache.key === key && Date.now() - cache.at < TTL) return { ...cache, cached: true };

  const errors = {};
  const run = async (name, fn) => { try { return await fn(); } catch (e) { errors[name] = e.message; return []; } };
  const [google, news, wiki, wikiEn, days, yt] = await Promise.all([
    run('google', () => googleTrends(geo)),
    run('news', () => googleNews(geo)),
    run('wikipedia', () => wikipediaTop(lang)),
    lang !== 'en' ? run('wikipedia_en', () => wikipediaTop('en')) : Promise.resolve([]),
    run('anniversaries', () => anniversaries(lang === 'hi' ? 'en' : lang, geo)), // the Hindi feed is thin
    run('youtube', () => youtubePopular(geo, theme)),
  ]);
  const raw = { google, news, wikipedia: [...wiki, ...wikiEn.slice(0, 15)], anniversaries: days, youtube: yt || [] };
  if (yt === null) errors.youtube = 'not connected (optional)';
  if (!google.length && !news.length && !raw.wikipedia.length && !days.length && !(yt || []).length)
    throw new Error(`Could not read any trend source: ${Object.entries(errors).map(([k, v]) => `${k}: ${v}`).join('; ')}`);

  const ch = require('./channels').profile();
  const REGION = { IN: 'India', US: 'the United States', GB: 'the United Kingdom', CA: 'Canada', AU: 'Australia', PK: 'Pakistan', BD: 'Bangladesh', NP: 'Nepal', AE: 'the UAE', SG: 'Singapore', DE: 'Germany', FR: 'France', JP: 'Japan', BR: 'Brazil' }[geo] || geo;
  const chLang = ch.language || 'English';
  const made = (store.projects() || []).map((p) => p.title).slice(0, 40);
  const ideas = store.ideas().map((i) => i.title).slice(0, 60);
  const list = (a, f) => a.map((x, i) => `${i + 1}. ${f(x)}`).join('\n') || '(none)';
  const prompt = `Find the best DOCUMENTARY ideas in TODAY'S trends for this YouTube channel.
Channel: ${ch.name || '(unnamed)'}. Style/audience: ${ch.style || ch.description || 'narrated cinematic documentaries'}.
Viewers: people in ${REGION}, watching in ${chLang}. Pick what THEY search for and care about: at least two thirds of the ideas must be about
${REGION} or have a clear ${REGION} angle (its people, history, economy, science, neighbours, or how a world event affects it).
Foreign anniversaries and foreign news only when they are big enough that viewers in ${REGION} know them.
${theme ? `The creator wants ideas around: "${theme}". Prefer trends that connect to it; also suggest strong evergreen angles on it.\n` : ''}
A good documentary idea is not the news itself: it is the story BEHIND a trend that people want explained now
(who is this person and how did they rise, the history of this conflict, how this technology works, why this keeps happening),
with enough background for 8-15 minutes and archive pictures, maps or documents to show. Skip gossip, match scores, lottery
results, exam results, film box office and anything that is only a short news item. Do not exploit tragedies; for sensitive
news, the angle must be explanatory and fair. Do not repeat these films/ideas: ${JSON.stringify([...made, ...ideas].slice(0, 80))}

The creator wants CURRENT topics: what people in the region are searching, reading and watching right now. At least 9 of the
ideas must come from the Google Trends, Google News, Wikipedia or YouTube lists below (source google|news|wikipedia|youtube);
at most 1 from the anniversaries list, and only if it is about the viewers' own country.

GOOGLE NEWS TOP STORIES (last 3 days):
${list(news.slice(0, 40), (x) => `${x.title}${x.source ? ` (${x.source})` : ''}`)}

GOOGLE TRENDS (searches today):
${list(google, (x) => `${x.title}${x.traffic ? ` (${x.traffic} searches)` : ''}${x.news.length ? ` — news: ${x.news.join(' | ')}` : ''}`)}

WIKIPEDIA MOST READ (yesterday):
${list(raw.wikipedia, (x) => `${x.title} (${x.views} views)`)}

ROUND ANNIVERSARIES IN THE NEXT 7 DAYS:
${list(days, (x) => `${x.date}: ${x.years} years since ${x.year}: ${x.title}`)}

YOUTUBE${theme ? ' (most popular + most viewed about the theme this month)' : ' MOST POPULAR'}:
${list((yt || []).slice(0, 30), (x) => `${x.title} — ${x.channel}${x.views ? ` (${x.views} views)` : ''}`)}

Facts: keep names, places, numbers and dates exactly as in the trend item (an anniversary item says what happened where; never move it
to another city or year). If you are not sure about a fact, leave it out.
Write "hook" in ${chLang} (it is the first line of the narration); title, topic and the other fields in English.

Return 10-12 ideas, best first, as JSON:
{"ideas": [{"title": "catchy YouTube title (max 70 chars)", "topic": "the film's topic and angle in 1-2 sentences",
"why_now": "which trend makes it timely and how long it will stay interesting", "source": "google|news|wikipedia|anniversary|youtube|theme",
"trend": "the trend item it comes from", "score": 1-10 (documentary potential x timeliness), "lifespan": "days|weeks|evergreen",
"visuals": "what archive pictures, maps or documents exist", "hook": "the opening line of the film"}]}`;
  const j = await llm.completeJson(prompt, 'You are a documentary channel strategist. Reply with JSON only.');
  const out = ((j && j.ideas) || []).filter((i) => i && i.title).slice(0, 12)
    .map((i) => ({ ...i, score: Math.max(1, Math.min(10, Math.round(+i.score || 5))) }))
    .filter((i, k, all) => i.source !== 'anniversary' || all.slice(0, k).filter((x) => x.source === 'anniversary').length < 1);
  const res = { key, at: Date.now(), geo, lang, theme, ideas: out, raw, errors };
  store.setSetting('trends_cache', res);
  return res;
}

module.exports = { find, youtubePopular, googleTrends, googleNews, wikipediaTop, anniversaries, _decode: decode };
