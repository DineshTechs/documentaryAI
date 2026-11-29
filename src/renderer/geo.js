'use strict';
// Maps: country outlines (Natural Earth, public domain) drawn as a "map" element, with animated place markers and
// routes. The outlines are downloaded once into data/geo (about 4 MB). Without them the map still shows the
// grid, places and routes.
const fs = require('fs');
const path = require('path');
const { createCanvas } = require('@napi-rs/canvas');
const config = require('../config');
const fonts = require('./fonts');
const { clamp, ease } = require('./util');

const URLS = [
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson',
  'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson/ne_50m_admin_0_countries.geojson',
];
const GEO_DIR = path.join(config.DATA_DIR, 'geo');
const FILE = path.join(GEO_DIR, 'countries_50m.geojson');

let countries = null; // [{ names:Set, label:[lon,lat], bbox:[w,s,e,n], polys:[[[lon,lat]...]...] }]
let loading = null, loadError = null;

async function download() {
  fs.mkdirSync(GEO_DIR, { recursive: true });
  let last = null;
  for (const url of URLS) {
    try {
      const r = await require('../relay').fetchSmart(url, { headers: { 'user-agent': 'DocumentaryStudio/2.1 Node.js' }, signal: AbortSignal.timeout(120000) });
      if (!r.ok) { last = new Error(`HTTP ${r.status}`); continue; }
      const txt = await r.text();
      if (!/^\s*\{/.test(txt) || txt.length < 100000) { last = new Error('unexpected download'); continue; }
      fs.writeFileSync(FILE + '.part', txt); fs.renameSync(FILE + '.part', FILE);
      return;
    } catch (e) { last = e; }
  }
  throw last || new Error('download failed');
}

function parse(txt) {
  const gj = JSON.parse(txt);
  return (gj.features || []).map((f) => {
    const p = f.properties || {};
    const names = new Set(['NAME', 'NAME_LONG', 'ADMIN', 'NAME_EN', 'NAME_HI', 'SOVEREIGNT', 'FORMAL_EN', 'ISO_A3', 'ISO_A2', 'ADM0_A3', 'ABBREV']
      .map((k) => p[k]).filter((v) => v && v !== '-99').map((v) => String(v).toLowerCase()));
    const g = f.geometry || {};
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    let w = 180, s = 90, e = -180, n = -90;
    for (const poly of polys) for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    return { name: p.NAME || p.ADMIN || '', nameHi: p.NAME_HI || '', names, label: p.LABEL_X != null ? [p.LABEL_X, p.LABEL_Y] : [(w + e) / 2, (s + n) / 2], bbox: [w, s, e, n], polys };
  });
}

// Load (and if needed download) the outlines; never throws
async function load(file = FILE) {
  if (countries) return countries;
  if (!loading) {
    loading = (async () => {
      try {
        if (!fs.existsSync(file)) await download();
        countries = parse(fs.readFileSync(file, 'utf8'));
      } catch (e) { loadError = e; countries = []; }
      return countries;
    })();
  }
  return loading;
}
function useData(list) { countries = list; } // tests
const status = () => ({ ready: !!(countries && countries.length), error: loadError ? loadError.message : null });

// ---------------------------------------------------------------- projection (Web Mercator)
const R = Math.PI / 180;
const merc = ([lon, lat]) => [lon * R, Math.log(Math.tan(Math.PI / 4 + clamp(lat, -85, 85) * R / 2))];

function findCountry(name) {
  const k = String(name || '').toLowerCase().trim();
  return (countries || []).find((c) => c.names.has(k)) || null;
}

// The part of the world to show: explicit bounds, a center + span, or everything mentioned (places, route, countries)
function viewOf(el) {
  if (Array.isArray(el.bounds) && el.bounds.length === 2) return { w: el.bounds[0][0], s: el.bounds[0][1], e: el.bounds[1][0], n: el.bounds[1][1] };
  if (Array.isArray(el.center)) {
    const span = el.span || 30;
    return { w: el.center[0] - span / 2, e: el.center[0] + span / 2, s: el.center[1] - span / 3, n: el.center[1] + span / 3 };
  }
  const pts = [...placesOf(el).map((p) => [p.lon, p.lat]), ...routePoints(el)];
  for (const n of [].concat(el.highlight || [])) { const c = findCountry(n); if (c) pts.push([c.bbox[0], c.bbox[1]], [c.bbox[2], c.bbox[3]]); }
  if (!pts.length) return { w: -170, e: 190, s: -58, n: 78 };
  let w = Math.min(...pts.map((p) => p[0])), e = Math.max(...pts.map((p) => p[0]));
  let s = Math.min(...pts.map((p) => p[1])), n = Math.max(...pts.map((p) => p[1]));
  const mx = Math.max(2, (e - w) * 0.25), my = Math.max(1.5, (n - s) * 0.25);
  return { w: w - mx, e: e + mx, s: s - my, n: n + my };
}

function placesOf(el) {
  return (el.places || []).filter((p) => p && isFinite(p.lon) && isFinite(p.lat));
}
function routePoints(el) {
  const r = el.route;
  if (!r) return [];
  const byName = new Map(placesOf(el).map((p) => [String(p.name || '').toLowerCase(), p]));
  return (r.points || []).map((pt) => (Array.isArray(pt) ? pt : byName.get(String(pt).toLowerCase()) ? [byName.get(String(pt).toLowerCase()).lon, byName.get(String(pt).toLowerCase()).lat] : null)).filter(Boolean);
}

// A projector for a canvas of cw x ch px: lon/lat -> px
function projector(el, cw, ch) {
  const v = viewOf(el);
  const [x0, y0] = merc([v.w, v.s]), [x1, y1] = merc([v.e, v.n]);
  const k = Math.min(cw / Math.max(1e-6, x1 - x0), ch / Math.max(1e-6, y1 - y0));
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const f = (ll) => { const [x, y] = merc(ll); return [cw / 2 + (x - cx) * k, ch / 2 - (y - cy) * k]; };
  f.view = v; f.k = k;
  return f;
}

function palette(look) {
  const dark = /night|blueprint/.test(look.background || '');
  if (look.background === 'blueprint') return { sea: '#0b2a4a', land: '#14406b', border: 'rgba(232,241,255,0.55)', grid: 'rgba(232,241,255,0.12)', hi: look.accent, label: '#e8f1ff', dark };
  if (dark) return { sea: '#081221', land: '#18263b', border: 'rgba(90,209,255,0.45)', grid: 'rgba(255,255,255,0.06)', hi: look.accent, label: '#e9eef7', dark };
  return { sea: '#b9cac8', land: look.paper || '#efe6d2', border: 'rgba(40,30,20,0.45)', grid: 'rgba(40,30,20,0.10)', hi: look.accent, label: look.ink || '#1d1a16', dark };
}

// The static map picture (sea, land, borders, highlighted countries and their names), with a paper margin
function buildMap(el, pxW, look) {
  const cw = Math.max(64, Math.round(pxW)), ch = Math.max(40, Math.round(pxW * (el.aspect ? 1 / el.aspect : 0.62)));
  const pad = el.frame === 'none' ? 0 : Math.round(cw * 0.022);
  const canvas = createCanvas(cw + pad * 2, ch + pad * 2);
  const g = canvas.getContext('2d');
  const pal = palette(look);
  if (pad) { g.fillStyle = pal.dark ? '#0d0f14' : (look.paper || '#f4f1ea'); g.fillRect(0, 0, canvas.width, canvas.height); }
  g.save(); g.translate(pad, pad);
  g.beginPath(); g.rect(0, 0, cw, ch); g.clip();
  g.fillStyle = pal.sea; g.fillRect(0, 0, cw, ch);
  const P = projector(el, cw, ch), v = P.view;
  // grid
  const step = (v.e - v.w) > 120 ? 30 : (v.e - v.w) > 40 ? 10 : (v.e - v.w) > 12 ? 5 : 1;
  g.strokeStyle = pal.grid; g.lineWidth = Math.max(1, cw / 900);
  for (let lon = Math.ceil(v.w / step) * step; lon <= v.e; lon += step) { const a = P([lon, Math.max(-85, v.s - 5)]), b = P([lon, Math.min(85, v.n + 5)]); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
  for (let lat = Math.ceil(v.s / step) * step; lat <= v.n; lat += step) { const a = P([v.w - 5, lat]), b = P([v.e + 5, lat]); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
  // countries
  const hi = new Set([].concat(el.highlight || []).map((n) => findCountry(n)).filter(Boolean));
  const vis = (c) => !(c.bbox[2] < v.w - 10 || c.bbox[0] > v.e + 10 || c.bbox[3] < v.s - 10 || c.bbox[1] > v.n + 10);
  const pathOf = (c) => {
    g.beginPath();
    for (const poly of c.polys) for (const ring of poly) {
      ring.forEach((ll, i) => { const [x, y] = P(ll); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.closePath();
    }
  };
  const list = (countries || []).filter(vis);
  g.lineJoin = 'round';
  for (const c of list) {
    pathOf(c);
    g.fillStyle = pal.land; g.fill('evenodd');
    if (hi.has(c)) { g.save(); g.globalAlpha = 0.55; g.fillStyle = pal.hi; g.fill('evenodd'); g.restore(); }
    g.strokeStyle = pal.border; g.lineWidth = Math.max(1, cw / 1100) * (hi.has(c) ? 2 : 1); g.stroke();
  }
  // names of highlighted countries
  const px = Math.round(cw * 0.032);
  for (const c of hi) {
    const [x, y] = P(c.label);
    const name = (el.labelLanguage === 'hi' && c.nameHi) ? c.nameHi : c.name;
    g.font = fonts.font('display', px, '700');
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = px * 0.25; g.strokeStyle = pal.dark ? 'rgba(0,0,0,0.7)' : 'rgba(255,255,255,0.75)'; g.strokeText(name.toUpperCase(), x, y);
    g.fillStyle = pal.label; g.fillText(name.toUpperCase(), x, y);
  }
  g.restore();
  // inner shadow line
  if (pad) { g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1; g.strokeRect(pad + 0.5, pad + 0.5, cw - 1, ch - 1); }
  return { canvas, cw: canvas.width, pad, P: (ll) => { const [x, y] = P(ll); return [x + pad, y + pad]; }, pal, missing: !list.length && !(countries || []).length };
}

// Draw places and the route on top of the base map at scene time t (into a canvas the size of the base)
function drawOverlay(g, el, base, t, resolveAt, look) {
  const W = base.canvas.width;
  const at = (v, d = 0) => { try { return resolveAt(v ?? d); } catch (_) { return d; } };
  // route: draws itself over its duration, with a moving head
  const pts = routePoints(el).map((ll) => base.P(ll));
  if (pts.length >= 2) {
    const r = el.route || {};
    const t0 = at(r.at, 0.6), dur = r.dur || 2.5;
    const k = clamp((t - t0) / dur);
    if (k > 0) {
      const lens = []; let total = 0;
      for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); lens.push(d); total += d; }
      let left = total * ease('inOut', k);
      g.save();
      g.strokeStyle = r.color || look.accent || '#c8442f'; g.lineWidth = W * 0.006; g.lineCap = 'round';
      if (r.dashed !== false) g.setLineDash([W * 0.016, W * 0.011]);
      g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
      let head = pts[0];
      for (let i = 1; i < pts.length && left > 0; i++) {
        const f = Math.min(1, left / lens[i - 1]);
        head = [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
        g.lineTo(head[0], head[1]); left -= lens[i - 1];
      }
      g.stroke(); g.setLineDash([]);
      g.fillStyle = r.color || look.accent || '#c8442f';
      g.beginPath(); g.arc(head[0], head[1], W * 0.009, 0, Math.PI * 2); g.fill();
      g.restore();
    }
  }
  // places: pop in at their time, with a pulsing ring and a label
  const px = Math.round(W * 0.026);
  for (const p of placesOf(el)) {
    const t0 = at(p.at, 0.3);
    const k = clamp((t - t0) / 0.45);
    if (k <= 0) continue;
    const [x, y] = base.P([p.lon, p.lat]);
    const s = ease('back', k), rr = W * 0.009 * s;
    g.save();
    const pulse = ((t - t0) * 0.9) % 1;
    g.strokeStyle = p.color || look.accent || '#c8442f'; g.lineWidth = W * 0.0025; g.globalAlpha = (1 - pulse) * 0.8;
    g.beginPath(); g.arc(x, y, rr * (1 + pulse * 2.6), 0, Math.PI * 2); g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = p.color || look.accent || '#c8442f';
    g.beginPath(); g.arc(x, y, rr, 0, Math.PI * 2); g.fill();
    g.lineWidth = W * 0.002; g.strokeStyle = '#fff'; g.stroke();
    if (p.name && p.label !== false) {
      g.globalAlpha = clamp(k * 1.5);
      g.font = fonts.font('sans', px, '700');
      const tw = g.measureText(p.name).width;
      const right = x + tw + px * 2 < W - base.pad;
      const lx = right ? x + rr + px * 0.5 : x - rr - px * 0.5 - tw;
      g.fillStyle = base.pal.dark ? 'rgba(0,0,0,0.65)' : 'rgba(255,255,255,0.85)';
      g.fillRect(lx - px * 0.3, y - px * 0.72, tw + px * 0.6, px * 1.44);
      g.fillStyle = base.pal.dark ? '#fff' : '#111';
      g.textBaseline = 'middle'; g.textAlign = 'left';
      g.fillText(p.name, lx, y + px * 0.04);
    }
    g.restore();
  }
}

module.exports = { load, status, useData, parse, buildMap, drawOverlay, projector, findCountry, viewOf, FILE };
