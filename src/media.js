'use strict';
// More visuals for the films:
//  - Openverse: hundreds of millions of openly licensed images (Flickr, museums, Wikimedia…), no key needed
//  - Stock video clips (b-roll) from Pexels and Pixabay (free API keys, set in Settings → Research)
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
    source: x.source || x.provider || '', width: x.width, height: x.height, page: x.foreign_landing_url,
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
    licenseUrl: x.license_url || '', author: x.creator || 'Unknown', credit: x.attribution || '', source: `${x.source || 'Openverse'} via Openverse` };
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

async function stockSearch(query, { orientation = 'landscape', limit = 10 } = {}) {
  const k = keys();
  if (!k.pexels_key && !k.pixabay_key) throw new Error('Add a free Pexels or Pixabay API key in Settings → Research to use stock video clips.');
  const out = [], errors = [];
  if (k.pexels_key) {
    try {
      const d = await getJson(`https://api.pexels.com/videos/search?${new URLSearchParams({ query, orientation, per_page: String(Math.min(15, limit)) })}`, { Authorization: k.pexels_key });
      for (const v of d.videos || []) out.push({ id: `pexels:${v.id}`, duration: v.duration, width: v.width, height: v.height, by: v.user && v.user.name, page: v.url,
        about: String(v.url || '').split('/').filter(Boolean).pop().replace(/-\d+$/, '').replace(/-/g, ' ') });
    } catch (e) { errors.push(`Pexels: ${e.message}`); }
  }
  if (k.pixabay_key) {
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
  return out.filter((v) => !v.width || !v.height || (vertical ? v.height >= v.width : v.width >= v.height)).slice(0, limit);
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
    credit = { title: `Pexels video ${num}`, page: v.url, license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/', author: (v.user && v.user.name) || 'Pexels', source: 'Pexels' };
  } else if (provider === 'pixabay') {
    if (!k.pixabay_key) throw new Error('No Pixabay API key in Settings → Research.');
    const d = await getJson(`https://pixabay.com/api/videos/?${new URLSearchParams({ key: k.pixabay_key, id: num })}`);
    const v = (d.hits || [])[0];
    if (!v) throw new Error('Clip not found on Pixabay.');
    const f = (v.videos.large && v.videos.large.url && v.videos.large.width <= 2600 ? v.videos.large : null) || v.videos.medium || v.videos.small;
    link = f.url;
    credit = { title: `Pixabay video ${num}`, page: v.pageURL, license: 'Pixabay Content License', licenseUrl: 'https://pixabay.com/service/license-summary/', author: v.user || 'Pixabay', source: 'Pixabay' };
  } else throw new Error('Use an id from stock_video_search, like "pexels:123456".');
  const rel = `videos/${safeName(saveAs, `${provider}_${num}`)}.mp4`;
  const bytes = await download(link, path.join(projectDir, rel), 250e6);
  let seconds = null;
  try { seconds = +(await require('./renderer/ffmpeg').duration(path.join(projectDir, rel))).toFixed(1); } catch (_) { /* fine */ }
  addCredit(projectDir, { file: rel, ...credit });
  return { file: rel, bytes, seconds, ...credit };
}

module.exports = { openverseSearch, openverseDownload, stockSearch, stockDownload, pickFile };
