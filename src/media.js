'use strict';
// More visuals for the films:
//  - Openverse: hundreds of millions of openly licensed images (Flickr, museums, Wikimedia…), no key needed
//  - Video clips with no key: Wikimedia Commons videos, the Internet Archive (public-domain films, incl. old
//    newsreels) and NASA; plus Pexels and Pixabay stock footage if you add their free keys (Settings → Research)
// Everything downloaded gets its credit in credits.json / credits.md, like the Commons images.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { fetchSmart } = require('./relay');

const UA = { 'User-Agent': 'DocumentaryStudio/2.1 (https://github.com/DineshTechs/documentaryAI; documentary research tool) Node.js' };
const keys = () => store.getSetting('search', {}) || {};
const safeName = (s, fallback) => String(s || fallback).replace(/\.[a-z0-9]+$/i, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || fallback;

async function getJson(url, headers = {}) {
  const r = await fetchSmart(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(60000) });
  const text = await r.text();
  if (r.status === 401 || r.status === 403) throw new Error(`The service refused the request (HTTP ${r.status}). Check the API key in Settings → Research.`);
  if (r.status === 429) throw new Error('Too many requests right now (HTTP 429). Wait a minute and try again.');
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch (_) { throw new Error(`Unexpected answer: ${text.slice(0, 200)}`); }
}

async function download(url, file, maxBytes) {
  const r = await fetchSmart(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(300000) });
  if (!r.ok) throw new Error(`Download failed: HTTP ${r.status}`);
  const len = Number(r.headers.get('content-length') || 0);
  if (maxBytes && len > maxBytes) throw new Error(`The file is too big (${Math.round(len / 1e6)} MB). Pick a shorter or smaller one.`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (maxBytes && buf.length > maxBytes) throw new Error(`The file is too big (${Math.round(buf.length / 1e6)} MB).`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return buf.length;
}

function addCredit(projectDir, credit) {
  require('./research').addCredit(projectDir, credit);
}

// ---------------------------------------------------------------- Openverse images
// Only licences that allow commercial use and changes (YouTube channels may be monetised; we crop and grade photos)
const OPEN_OK = new Set(['cc0', 'pdm', 'by', 'by-sa']);

async function openverseSearch(query, limit = 12, aspect = '') {
  const q = new URLSearchParams({ q: query, license_type: 'commercial,modification', page_size: String(Math.min(20, Math.max(1, limit))), mature: 'false' });
  if (aspect) q.set('aspect_ratio', aspect);
  const d = await getJson(`https://api.openverse.org/v1/images/?${q}`);
  return (d.results || []).filter((x) => OPEN_OK.has(String(x.license).toLowerCase())).map((x) => ({
    id: x.id, title: x.title || '', creator: x.creator || 'Unknown', license: `${String(x.license).toUpperCase()} ${x.license_version || ''}`.trim(),
    source: x.source || x.provider || '', width: x.width, height: x.height, page: x.foreign_landing_url, thumb: x.thumbnail || '',
  }));
}

async function openverseDownload(projectDir, id, saveAs) {
  if (!/^[0-9a-f-]{20,}$/i.test(String(id || ''))) throw new Error('Give the "id" from openverse_search.');
  const x = await getJson(`https://api.openverse.org/v1/images/${id}/`);
  const lic = String(x.license || '').toLowerCase();
  if (!OPEN_OK.has(lic)) throw new Error(`This image's licence (${x.license}) doesn't allow commercial use and changes. Pick another one.`);
  let ext = (path.extname(new URL(x.url).pathname) || '.jpg').toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) ext = '.jpg';
  const rel = `images/${safeName(saveAs || x.title, `ov_${String(id).slice(0, 8)}`)}${ext}`;
  const bytes = await download(x.url, path.join(projectDir, rel), 40e6);
  const credit = { file: rel, title: x.title || 'Untitled', page: x.foreign_landing_url || '', license: `${String(x.license).toUpperCase()} ${x.license_version || ''}`.trim(),
    licenseUrl: x.license_url || '', author: x.creator || 'Unknown', credit: x.attribution || '', source: `${x.source || 'Openverse'} via Openverse`,
    description: [x.title, (x.tags || []).map((t) => t.name).slice(0, 8).join(', ')].filter(Boolean).join(' — ').slice(0, 220) };
  addCredit(projectDir, credit);
  return { file: rel, bytes, ...credit };
}

// ---------------------------------------------------------------- stock & agency photos
// Used when Commons and Openverse have nothing: Unsplash, Pexels and Pixabay (free keys in Settings → Research; all
// three licences allow use in videos without asking), and NASA (no key). Each returns
// {provider, id, title, author, width, height, page, url, license, licenseUrl, source}.
const PHOTO_SOURCES = {
  async unsplash(query, { tall, limit = 10 } = {}) {
    const k = keys().unsplash_key; if (!k) return null;
    const d = await getJson(`https://api.unsplash.com/search/photos?${new URLSearchParams({ query, per_page: String(limit), orientation: tall ? 'portrait' : 'landscape', content_filter: 'high' })}`, { Authorization: `Client-ID ${k}`, 'Accept-Version': 'v1' });
    return (d.results || []).map((x) => ({ provider: 'unsplash', id: x.id, title: x.alt_description || x.description || query, author: (x.user && x.user.name) || 'Unsplash',
      width: x.width, height: x.height, page: `${(x.links && x.links.html) || ''}?utm_source=documentary_studio&utm_medium=referral`,
      url: `${x.urls.raw}&w=2400&q=85&fm=jpg`, thumb: x.urls.small, track: x.links && x.links.download_location, license: 'Unsplash License', licenseUrl: 'https://unsplash.com/license',
      source: 'Unsplash', credit: `Photo by ${(x.user && x.user.name) || 'Unknown'} on Unsplash` }));
  },
  async pexels(query, { tall, limit = 10 } = {}) {
    const k = keys().pexels_key; if (!k) return null;
    const d = await getJson(`https://api.pexels.com/v1/search?${new URLSearchParams({ query, per_page: String(limit), orientation: tall ? 'portrait' : 'landscape' })}`, { Authorization: k });
    return (d.photos || []).map((x) => ({ provider: 'pexels', id: String(x.id), title: x.alt || query, author: x.photographer || 'Pexels', width: x.width, height: x.height,
      page: x.url, url: (x.src && (x.src.large2x || x.src.original)) || '', thumb: x.src && x.src.medium, license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/', source: 'Pexels',
      credit: `Photo by ${x.photographer || 'Unknown'} on Pexels` }));
  },
  async pixabay(query, { tall, limit = 10 } = {}) {
    const k = keys().pixabay_key; if (!k) return null;
    const d = await getJson(`https://pixabay.com/api/?${new URLSearchParams({ key: k, q: query.slice(0, 100), image_type: 'photo', orientation: tall ? 'vertical' : 'horizontal', per_page: String(Math.max(3, limit)), safesearch: 'true' })}`);
    return (d.hits || []).map((x) => ({ provider: 'pixabay', id: String(x.id), title: x.tags || query, author: x.user || 'Pixabay', width: x.imageWidth, height: x.imageHeight,
      page: x.pageURL, url: x.largeImageURL, thumb: x.webformatURL || x.previewURL, license: 'Pixabay Content License', licenseUrl: 'https://pixabay.com/service/license-summary/', source: 'Pixabay', credit: `Image by ${x.user || 'Unknown'} from Pixabay` }));
  },
  async nasa(query, { limit = 10 } = {}) {
    const d = await getJson(`https://images-api.nasa.gov/search?${new URLSearchParams({ q: query, media_type: 'image', page_size: String(limit) })}`);
    return ((d.collection && d.collection.items) || []).map((it) => {
      const x = (it.data || [])[0] || {};
      const thumb = ((it.links || []).find((l) => l.rel === 'preview') || {}).href || '';
      return { provider: 'nasa', id: x.nasa_id, title: x.title || query, author: x.photographer || x.center || 'NASA', width: 0, height: 0, page: `https://images.nasa.gov/details/${encodeURIComponent(x.nasa_id)}`,
        url: thumb.replace(/~thumb\.jpg$/, '~large.jpg'), thumb, license: 'NASA media (generally not copyrighted)', licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/', source: 'NASA', credit: `${x.center || 'NASA'}` };
    }).filter((x) => x.id && x.url);
  },
};
const PHOTO_ORDER = ['unsplash', 'pexels', 'pixabay', 'nasa'];
const photoSourcesReady = () => PHOTO_ORDER.filter((n) => n === 'nasa' || keys()[`${n}_key`]);
// results are remembered for a while, so a pick from the storyboard can be downloaded by provider + id
const SEEN = new Map();
async function photoSearch(provider, query, opts = {}) {
  const fn = PHOTO_SOURCES[provider];
  const res = fn ? (await fn(query, opts)) || [] : [];
  for (const c of res) { SEEN.set(`${provider}:${c.id}`, c); if (SEEN.size > 2000) SEEN.delete(SEEN.keys().next().value); }
  return res;
}
async function photoById(provider, id) {
  const hit = SEEN.get(`${provider}:${id}`);
  if (hit) return hit;
  const k = keys();
  if (provider === 'unsplash' && k.unsplash_key) {
    const x = await getJson(`https://api.unsplash.com/photos/${encodeURIComponent(id)}`, { Authorization: `Client-ID ${k.unsplash_key}`, 'Accept-Version': 'v1' });
    return { provider, id: x.id, title: x.alt_description || 'Photo', author: (x.user && x.user.name) || 'Unsplash', page: `${x.links.html}?utm_source=documentary_studio&utm_medium=referral`, url: `${x.urls.raw}&w=2400&q=85&fm=jpg`,
      track: x.links.download_location, license: 'Unsplash License', licenseUrl: 'https://unsplash.com/license', source: 'Unsplash', credit: `Photo by ${(x.user && x.user.name) || 'Unknown'} on Unsplash` };
  }
  if (provider === 'pexels' && k.pexels_key) {
    const x = await getJson(`https://api.pexels.com/v1/photos/${encodeURIComponent(id)}`, { Authorization: k.pexels_key });
    return { provider, id: String(x.id), title: x.alt || 'Photo', author: x.photographer, page: x.url, url: x.src.large2x || x.src.original, license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/', source: 'Pexels', credit: `Photo by ${x.photographer} on Pexels` };
  }
  if (provider === 'pixabay' && k.pixabay_key) {
    const x = ((await getJson(`https://pixabay.com/api/?${new URLSearchParams({ key: k.pixabay_key, id: String(id) })}`)).hits || [])[0];
    if (x) return { provider, id: String(x.id), title: x.tags, author: x.user, page: x.pageURL, url: x.largeImageURL, license: 'Pixabay Content License', licenseUrl: 'https://pixabay.com/service/license-summary/', source: 'Pixabay', credit: `Image by ${x.user} from Pixabay` };
  }
  if (provider === 'nasa') { const r = (await PHOTO_SOURCES.nasa(String(id), { limit: 5 })).find((c) => c.id === id); if (r) return r; }
  throw new Error(`Picture ${provider}:${id} not found (or its key is missing in Settings → Research)`);
}
async function photoDownload(projectDir, c, saveAs) {
  if (!c || !c.url) throw new Error('No download address');
  const rel = `images/${safeName(saveAs || c.title, `${c.provider}_${String(c.id).slice(0, 10)}`)}.jpg`;
  const bytes = await download(c.url, path.join(projectDir, rel), 30e6);
  // Unsplash asks apps to report each download (it counts for the photographer)
  if (c.track && keys().unsplash_key) getJson(`${c.track}${c.track.includes('?') ? '&' : '?'}client_id=${encodeURIComponent(keys().unsplash_key)}`).catch(() => {});
  const credit = { file: rel, title: String(c.title || 'Photo').slice(0, 120), page: c.page, license: c.license, licenseUrl: c.licenseUrl, author: c.author, credit: c.credit || '',
    source: c.source, description: String(c.title || '').slice(0, 220) };
  addCredit(projectDir, credit);
  return { file: rel, bytes, ...credit };
}

// ---------------------------------------------------------------- stock video (b-roll)
function pickFile(files, vertical) {
  // closest to 1920 px on the long side (never far above: big files render slowly), mp4 only
  const target = 1920;
  const ok = files.filter((f) => f.link && /mp4/.test(f.file_type || 'video/mp4'));
  const long = (f) => Math.max(f.width || 0, f.height || 0);
  ok.sort((a, b) => Math.abs(long(a) - target) - Math.abs(long(b) - target) || long(b) - long(a));
  return ok[0] || null;
}

// ---- no-key sources
const research = () => require('./research');
async function wmJson(url) {
  const r = await research().wmFetch(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`Wikimedia HTTP ${r.status}`);
  return r.json();
}
async function commonsVideos(query, limit) {
  const d = await wmJson('https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6' +
    `&gsrlimit=${Math.min(20, limit)}&gsrsearch=${encodeURIComponent(`${query} filetype:video`)}&prop=imageinfo&iiprop=url|size|mime|extmetadata`);
  return Object.values((d.query && d.query.pages) || {}).map((pg) => {
    const ii = (pg.imageinfo || [])[0] || {}, md = ii.extmetadata || {};
    const lic = research().stripHtml(md.LicenseShortName?.value || '');
    return { id: `commons:${pg.title.replace(/^File:/, '')}`, duration: ii.duration ? Math.round(ii.duration) : null, width: ii.width, height: ii.height,
      by: research().stripHtml(md.Artist?.value || '').slice(0, 80), license: lic, about: research().stripHtml(md.ImageDescription?.value || pg.title).slice(0, 160), source: 'Wikimedia Commons', free: research().FREE.test(lic) };
  }).filter((v) => v.free);
}
async function archiveVideos(query, limit) {
  const q = `(${query}) AND mediatype:(movies) AND (licenseurl:(*publicdomain*) OR licenseurl:(*creativecommons.org/licenses/by/*) OR licenseurl:(*creativecommons.org/licenses/by-sa/*) OR collection:(prelinger))`;
  const d = await getJson(`https://archive.org/advancedsearch.php?${new URLSearchParams({ q, 'fl[]': 'identifier', rows: String(Math.min(15, limit)), output: 'json' })}&fl[]=title&fl[]=year&fl[]=licenseurl&fl[]=description&fl[]=creator`);
  return ((d.response && d.response.docs) || []).map((x) => ({ id: `archive:${x.identifier}`, year: x.year, by: [].concat(x.creator || [])[0] || '',
    license: x.licenseurl ? (/publicdomain/.test(x.licenseurl) ? 'Public domain' : x.licenseurl.replace(/^https?:\/\//, '')) : 'Public domain (Prelinger Archives)',
    about: `${x.title || ''}. ${String([].concat(x.description || [])[0] || '').replace(/<[^>]+>/g, ' ').slice(0, 140)}`, source: 'Internet Archive' }));
}
async function nasaVideos(query, limit) {
  const d = await getJson(`https://images-api.nasa.gov/search?${new URLSearchParams({ q: query, media_type: 'video', page_size: String(Math.min(15, limit)) })}`);
  return ((d.collection && d.collection.items) || []).map((it) => { const x = (it.data || [])[0] || {};
    return { id: `nasa:${x.nasa_id}`, year: String(x.date_created || '').slice(0, 4), by: x.center || 'NASA', license: 'NASA media (generally not copyrighted)', about: `${x.title || ''}. ${String(x.description || '').slice(0, 120)}`, source: 'NASA' }; });
}

async function stockSearch(query, { orientation = 'landscape', limit = 10, sources = null } = {}) {
  const k = keys();
  const out = [], errors = [];
  const want = (s) => !sources || sources.includes(s);
  const noKey = [['commons', commonsVideos], ['archive', archiveVideos], ['nasa', nasaVideos]];
  await Promise.all(noKey.filter(([n]) => want(n)).map(async ([n, fn]) => {
    try { out.push(...(await fn(query, Math.max(4, Math.ceil(limit / 2))))); } catch (e) { errors.push(`${n}: ${e.message}`); }
  }));
  if (k.pexels_key && want('pexels')) {
    try {
      const d = await getJson(`https://api.pexels.com/videos/search?${new URLSearchParams({ query, orientation, per_page: String(Math.min(15, limit)) })}`, { Authorization: k.pexels_key });
      for (const v of d.videos || []) out.push({ id: `pexels:${v.id}`, duration: v.duration, width: v.width, height: v.height, by: v.user && v.user.name, page: v.url,
        about: String(v.url || '').split('/').filter(Boolean).pop().replace(/-\d+$/, '').replace(/-/g, ' ') });
    } catch (e) { errors.push(`Pexels: ${e.message}`); }
  }
  if (k.pixabay_key && want('pixabay')) {
    try {
      const d = await getJson(`https://pixabay.com/api/videos/?${new URLSearchParams({ key: k.pixabay_key, q: query, per_page: String(Math.max(3, Math.min(20, limit))), safesearch: 'true' })}`);
      for (const v of d.hits || []) {
        const l = (v.videos && (v.videos.large || v.videos.medium)) || {};
        out.push({ id: `pixabay:${v.id}`, duration: v.duration, width: l.width, height: l.height, by: v.user, page: v.pageURL, about: v.tags });
      }
    } catch (e) { errors.push(`Pixabay: ${e.message}`); }
  }
  if (!out.length && errors.length) throw new Error(errors.join(' | '));
  const vertical = orientation === 'portrait';
  // archive footage is often 4:3 or square: keep it (it gets cropped/framed); only drop clearly wrong orientation from stock sites
  return out.filter((v) => !v.width || !v.height || ['Wikimedia Commons', 'Internet Archive', 'NASA'].includes(v.source) || (vertical ? v.height >= v.width : v.width >= v.height)).slice(0, limit * 2);
}

async function stockDownload(projectDir, id, saveAs) {
  const [provider, num] = String(id || '').split(':');
  const k = keys();
  let link, credit;
  if (provider === 'pexels') {
    if (!k.pexels_key) throw new Error('No Pexels API key in Settings → Research.');
    const v = await getJson(`https://api.pexels.com/videos/videos/${encodeURIComponent(num)}`, { Authorization: k.pexels_key });
    const f = pickFile(v.video_files || [], v.height > v.width);
    if (!f) throw new Error('No downloadable MP4 for this clip.');
    link = f.link;
    credit = { title: `Pexels video ${num}`, description: String(v.url || '').split('/').filter(Boolean).pop().replace(/-\d+$/, '').replace(/-/g, ' '), page: v.url, license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/', author: (v.user && v.user.name) || 'Pexels', source: 'Pexels' };
  } else if (provider === 'pixabay') {
    if (!k.pixabay_key) throw new Error('No Pixabay API key in Settings → Research.');
    const d = await getJson(`https://pixabay.com/api/videos/?${new URLSearchParams({ key: k.pixabay_key, id: num })}`);
    const v = (d.hits || [])[0];
    if (!v) throw new Error('Clip not found on Pixabay.');
    const f = (v.videos.large && v.videos.large.url && v.videos.large.width <= 2600 ? v.videos.large : null) || v.videos.medium || v.videos.small;
    link = f.url;
    credit = { title: `Pixabay video ${num}`, description: v.tags || '', page: v.pageURL, license: 'Pixabay Content License', licenseUrl: 'https://pixabay.com/service/license-summary/', author: v.user || 'Pixabay', source: 'Pixabay' };
  } else if (provider === 'commons') {
    const title = `File:${String(id).slice('commons:'.length)}`;
    const d = await wmJson('https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo|videoinfo&iiprop=url|size|mime|extmetadata' +
      `&viprop=derivatives&titles=${encodeURIComponent(title)}`);
    const pg = Object.values((d.query && d.query.pages) || {})[0] || {};
    const ii = (pg.imageinfo || [])[0], md = (ii && ii.extmetadata) || {};
    if (!ii) throw new Error(`Not found on Wikimedia Commons: ${title}`);
    const lic = research().stripHtml(md.LicenseShortName?.value || '');
    if (!research().FREE.test(lic)) throw new Error(`"${title}" is licensed "${lic || 'unknown'}", not a free licence.`);
    // a 720p/1080p transcode is much smaller than the original
    const der = ((pg.videoinfo || [])[0] || {}).derivatives || [];
    const pick = der.filter((x) => /webm|mp4/.test(x.type || '') && (x.height || 0) <= 1080).sort((a, b) => (b.height || 0) - (a.height || 0))[0];
    link = (pick && pick.src) || ii.url;
    credit = { title: title.replace(/^File:/, ''), description: research().stripHtml(md.ImageDescription?.value || '').slice(0, 220), page: ii.descriptionurl, license: lic, licenseUrl: md.LicenseUrl?.value || '', author: research().stripHtml(md.Artist?.value || 'Unknown').slice(0, 200), source: 'Wikimedia Commons' };
  } else if (provider === 'archive') {
    const ident = String(id).slice('archive:'.length);
    const m = await getJson(`https://archive.org/metadata/${encodeURIComponent(ident)}`);
    const files = (m.files || []).filter((f) => /\.(mp4|m4v|mpeg4)$/i.test(f.name) || /h\.264|mpeg4/i.test(f.format || ''));
    files.sort((a, b) => (/\.mp4$/i.test(b.name) - /\.mp4$/i.test(a.name)) || ((+a.size || 9e12) - (+b.size || 9e12)));
    const f = files.find((x) => (+x.size || 0) < 250e6 && (+x.size || 0) > 200e3) || files[0];
    if (!f) throw new Error('No MP4 file in this Internet Archive item.');
    link = `https://archive.org/download/${encodeURIComponent(ident)}/${f.name.split('/').map(encodeURIComponent).join('/')}`;
    const md = m.metadata || {};
    credit = { title: [].concat(md.title || ident)[0], description: String([].concat(md.description || '')[0]).replace(/<[^>]+>/g, ' ').slice(0, 220), page: `https://archive.org/details/${ident}`, license: md.licenseurl ? md.licenseurl : 'Public domain (Prelinger Archives)', licenseUrl: md.licenseurl || '', author: [].concat(md.creator || 'Unknown')[0], source: 'Internet Archive' };
  } else if (provider === 'nasa') {
    const nid = String(id).slice('nasa:'.length);
    const list = await getJson(`https://images-assets.nasa.gov/video/${encodeURIComponent(nid)}/collection.json`);
    const urls = (Array.isArray(list) ? list : []).filter((u) => /\.mp4$/i.test(u));
    link = (urls.find((u) => /~medium\.mp4$/i.test(u)) || urls.find((u) => /~large\.mp4$/i.test(u)) || urls.find((u) => !/~orig/i.test(u)) || urls[0] || '').replace(/^http:/, 'https:');
    if (!link) throw new Error('No MP4 for this NASA video.');
    credit = { title: `NASA video ${nid}`, page: `https://images.nasa.gov/details/${nid}`, license: 'NASA media (not copyrighted unless noted)', licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/', author: 'NASA', source: 'NASA' };
  } else throw new Error('Use an id from stock_video_search, like "commons:…", "archive:…", "nasa:…" or "pexels:123456".');
  const ext = /\.webm(\?|$)/i.test(link) ? '.webm' : '.mp4';
  const rel = `videos/${safeName(saveAs, `${provider}_${String(num || '').slice(0, 30)}`)}${ext}`;
  const bytes = await download(link, path.join(projectDir, rel), 250e6);
  let seconds = null;
  try { seconds = +(await require('./renderer/ffmpeg').duration(path.join(projectDir, rel))).toFixed(1); } catch (_) { /* fine */ }
  addCredit(projectDir, { file: rel, ...credit });
  return { file: rel, bytes, seconds, ...credit };
}

module.exports = { photoSearch, photoById, photoDownload, photoSourcesReady, PHOTO_ORDER, openverseSearch, openverseDownload, stockSearch, stockDownload, pickFile };
