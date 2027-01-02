/* Documentary Studio - single-page frontend (no build step). */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STAGES = ["story", "voice", "images", "scene", "review", "render", "done"];
const MOTION_STAGES = ["plan", "voice", "preview", "render", "done"]; // Motion Graphics films
const stagesOf = (p) => (p && p.kind === "motion" ? MOTION_STAGES : STAGES);
let LOOKS = { auto: "Auto (the AI picks per subject)" };
const IDEA_COLS = [["idea", "📋 Queue · autopilot order"], ["research", "🔍 Research (queued)"], ["production", "🎞 In production"], ["scheduled", "⏰ Ready / scheduled"], ["published", "✅ Published"]];
let META = null;
let pollTimer = null;

// ------------------------------------------------------------ helpers
async function api(path, opts = {}) {
  const o = { method: opts.method || "GET", headers: {} };
  if (opts.body instanceof FormData) o.body = opts.body;
  else if (opts.body !== undefined) { o.body = JSON.stringify(opts.body); o.headers["content-type"] = "application/json"; }
  const r = await fetch(path, o);
  if (r.status === 401) { renderLogin(); throw new Error("Please log in"); }
  const ct = r.headers.get("content-type") || "";
  const data = ct.includes("json") ? await r.json() : await r.blob();
  if (!r.ok) throw new Error((data && data.error) || `HTTP ${r.status}`);
  return data;
}
function toast(msg, bad = false) {
  const d = document.createElement("div");
  d.textContent = msg; if (bad) d.className = "bad";
  $("#toast").appendChild(d);
  setTimeout(() => d.remove(), bad ? 7000 : 3500);
}
async function act(btn, fn) {
  const old = btn && btn.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spin"></span> ${old}`; }
  try { return await fn(); } catch (e) { toast(e.message, true); }
  finally { if (btn) { btn.disabled = false; btn.innerHTML = old; } }
}
const fmtSize = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + " GB" : b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : b > 1e3 ? Math.round(b / 1e3) + " KB" : b + " B";
const ago = (t) => { const s = Date.now() / 1000 - t; return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + "m ago" : s < 86400 ? Math.round(s / 3600) + "h ago" : Math.round(s / 86400) + "d ago"; };
const ext = (p) => (p.split(".").pop() || "").toLowerCase();
const isImg = (p) => ["png", "jpg", "jpeg", "webp", "gif", "svg"].includes(ext(p));
const isVid = (p) => ["mp4", "mov", "webm"].includes(ext(p));
const isAud = (p) => ["m4a", "mp3", "wav", "aac", "ogg"].includes(ext(p));
const isText = (p) => ["md", "txt", "py", "json", "srt", "csv", "yaml", "yml", "toml", "log", "html", "css", "js"].includes(ext(p));
const rawUrl = (pid, path, dl) => `/api/projects/${pid}/raw?path=${encodeURIComponent(path)}${dl ? "&dl=1" : ""}&t=${Date.now()}`;
// Downloads go in 4 MB pieces: the hosting refuses one big response ("413 Request Entity Too Large" for films over ~100 MB)
async function downloadInPieces(a) {
  const u = new URL(a.href, location.href);
  const file = u.searchParams.get("path") || "";
  const pid = (u.pathname.match(/\/projects\/(\d+)\//) || [])[1];
  const name = file.split("/").pop() || "file";
  const label = a.textContent, PIECE = 2 * 1024 * 1024;
  let writer = null;
  if (window.showSaveFilePicker) {
    try { writer = await (await window.showSaveFilePicker({ suggestedName: name })).createWritable(); }
    catch (e) { if (e && e.name === "AbortError") return; writer = null; }
  }
  const parts = [];
  a.classList.add("busy");
  try {
    let start = 0, total = null;
    while (total === null || start < total) {
      let r, buf, tries = 0;
      for (;;) {
        try {
          r = await fetch(`/api/projects/${pid}/part?path=${encodeURIComponent(file)}&start=${start}&len=${PIECE}&t=${Date.now()}`, { cache: "no-store" });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          buf = await r.arrayBuffer();
          if (+r.headers.get("content-length") && buf.byteLength < +r.headers.get("content-length")) throw new Error("piece cut off");
          break;
        } catch (e) { if (++tries >= 5) throw e; await new Promise((ok) => setTimeout(ok, 1500 * tries)); }
      }
      total = +r.headers.get("x-file-size") || (start + buf.byteLength);
      if (!buf.byteLength) break;
      if (writer) await writer.write(buf); else parts.push(buf);
      start += buf.byteLength;
      a.textContent = `⬇ ${Math.min(100, Math.round((start / total) * 100))}% of ${(total / 1048576).toFixed(0)} MB`;
    }
    if (writer) await writer.close();
    else {
      const url = URL.createObjectURL(new Blob(parts, { type: name.endsWith(".mp4") ? "video/mp4" : "application/octet-stream" }));
      const x = document.createElement("a"); x.href = url; x.download = name; document.body.appendChild(x); x.click(); x.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    toast(`Downloaded ${name}`);
  } catch (e) { if (writer) try { await writer.abort(); } catch (_) {} toast(`Download failed: ${e.message}`, true); }
  finally { a.textContent = label; a.classList.remove("busy"); }
}
async function streamPiece() {
  try { const h = await (await fetch("/api/health", { cache: "no-store" })).json(); if (h.piece_kb) return h.piece_kb * 1024; } catch (_) {}
  return 2 * 1024 * 1024;
}
function setStreamPiece(bytes) { api("/api/stream-piece", { method: "POST", body: { kb: Math.floor(bytes / 1024) } }).catch(() => {}); }
// a video that won't load: find the piece size the hosting allows (largest that is not refused), tell the server, retry
async function fixVideo(v, pid, path) {
  if (v.dataset.fixing) return showVideoCheck(v, pid, path);
  v.dataset.fixing = "1";
  let piece = await streamPiece(), ok = false;
  const u = `/api/projects/${pid}/raw?path=${encodeURIComponent(path)}`;
  for (let i = 0; i < 4; i++) {
    let st = 0, got = 0, want = 0;
    try { const r = await fetch(u, { headers: { range: `bytes=0-${piece - 1}` }, cache: "no-store" }); st = r.status; want = +r.headers.get("content-length") || 0; got = (await r.arrayBuffer()).byteLength; } catch (_) { /* cut */ }
    if ((st === 206 || st === 200) && (!want || got >= want)) { ok = true; break; }
    if (piece <= 512 * 1024) break;
    piece = Math.floor(piece / 2);
  }
  if (!ok) return showVideoCheck(v, pid, path);
  if (piece !== await streamPiece()) { setStreamPiece(piece); await new Promise((r) => setTimeout(r, 600)); v.src = rawUrl(pid, path); return; }
  showVideoCheck(v, pid, path); // pieces arrive fine: the video itself is the problem
}
// what is wrong with this video: shown under the player (screenshot it for help)
async function showVideoCheck(v, pid, path) {
  let box = v.parentElement.querySelector(".vcheck");
  if (!box) { box = document.createElement("div"); box.className = "vcheck"; v.insertAdjacentElement("afterend", box); }
  const me = v.error ? `player error ${v.error.code}${v.error.message ? `: ${v.error.message}` : ""}` : "";
  box.innerHTML = `<div class="hint"><span class="spin"></span> Checking the video…</div>`;
  try {
    const c = await api(`/api/projects/${pid}/video-check?path=${encodeURIComponent(path)}`);
    // what the browser really receives for the same bytes (through the hosting)
    const sha = async (buf) => [...new Uint8Array(await crypto.subtle.digest("SHA-1", buf))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
    const recv = [];
    for (const b of c.bytes || []) {
      try {
        const r = await fetch(`/api/projects/${pid}/raw?path=${encodeURIComponent(path)}&t=${Date.now()}`, { headers: { range: `bytes=${b.at}-${b.at + 65535}` }, cache: "no-store" });
        const buf = await r.arrayBuffer();
        const head = new TextDecoder("latin1").decode(new Uint8Array(buf.slice(0, 12)));
        recv.push(`@${b.at}: HTTP ${r.status} ${r.headers.get("content-type") || "?"}${r.headers.get("content-encoding") ? ` enc=${r.headers.get("content-encoding")}` : ""} ${buf.byteLength} B ${(await sha(buf)) === b.sha ? "✓ same bytes" : `✗ DIFFERENT bytes (starts “${head.replace(/[^\x20-\x7e]/g, ".")}”)`}`);
      } catch (e) { recv.push(`@${b.at}: ${e.message}`); }
    }
    const bad = c.error || c.readable === false || !c.complete || !c.faststart || recv.some((x) => !x.includes("✓"));
    box.innerHTML = `<div class="hint ${bad ? "warn" : ""}"><b>Video check</b> ${me ? `· ${esc(me)}` : ""}<br>
      ${esc(c.path || "")} · ${c.size_mb ?? "?"} MB · ${esc(c.duration || "?")} · pieces ${c.piece_kb} KB<br>
      ${c.error ? esc(c.error) : `readable: ${c.readable ? "yes" : `NO (${esc(c.read_error || "")})`} · complete file: ${c.complete ? "yes" : "NO (render stopped part-way?)"} · index at start: ${c.faststart ? "yes" : "NO"}<br>boxes: ${esc(c.boxes || "")}<br>${(c.streams || []).map(esc).join("<br>")}<br><b>Received by the browser</b><br>${recv.map(esc).join("<br>")}`}</div>`;
  } catch (e) { box.innerHTML = `<div class="hint warn">Video check failed: ${esc(e.message)} ${me ? `· ${esc(me)}` : ""}</div>`; }
}
document.addEventListener("click", (e) => {
  const a = e.target.closest && e.target.closest('a[href*="/raw?"][href*="dl=1"]');
  if (!a || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  if (!a.classList.contains("busy")) downloadInPieces(a);
});
const statusLabel = (s) => ({ awaiting_approval: "needs approval", new: "not started" }[s] || s);

function md(src) {
  const lines = String(src || "").replace(/\r/g, "").split("\n");
  let html = "", i = 0;
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/g, "$1<i>$2</i>").replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) { let c = []; i++; while (i < lines.length && !/^```/.test(lines[i])) c.push(lines[i++]); i++; html += `<pre class="live">${esc(c.join("\n"))}</pre>`; continue; }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows = []; while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const body = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
      html += "<table>" + body.map((r, k) => "<tr>" + cells(r).map((c) => k === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`).join("") + "</tr>").join("") + "</table>";
      continue;
    }
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { html += `<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`; i++; continue; }
    if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l); let items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ""));
      html += `<${ordered ? "ol" : "ul"}>` + items.map((x) => `<li>${inline(x)}</li>`).join("") + `</${ordered ? "ol" : "ul"}>`; continue;
    }
    if (!l.trim()) { i++; continue; }
    let para = [l]; i++;
    while (i < lines.length && lines[i].trim() && !/^(#|```|\s*[-*]\s|\s*\d+\.\s|\s*\|)/.test(lines[i])) para.push(lines[i++]);
    html += `<p>${inline(para.join(" "))}</p>`;
  }
  return html;
}

function modal(html, onMount) {
  const root = $("#modal-root");
  root.innerHTML = `<div class="modal-bg"><div class="modal">${html}</div></div>`;
  const bg = $(".modal-bg", root);
  const close = () => (root.innerHTML = "");
  bg.addEventListener("mousedown", (e) => { if (e.target === bg) close(); });
  $$("[data-close]", root).forEach((b) => (b.onclick = close));
  if (onMount) onMount($(".modal", root), close);
  return close;
}

// ------------------------------------------------------------ shell + routing
function renderLogin() {
  stopPoll();
  $("#app").innerHTML = `<div class="login"><form class="card" id="lf">
    <div class="brand" style="padding:0 0 18px"><div class="reel"></div><div><b>Documentary Studio</b><small>cinematic films</small></div></div>
    <label>Password</label><input type="password" id="pw" autofocus>
    <button class="primary" style="width:100%;margin-top:16px;justify-content:center">Log in</button>
    <div class="hint" style="text-align:center;margin-top:14px"><a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a></div></form></div>`;
  $("#lf").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("/api/login", { method: "POST", body: { password: $("#pw").value } }); route(); }
    catch (err) { toast(err.message, true); }
  };
}

function shell(active, inner) {
  const nav = [["films", "#/", "🎞", "Films"], ["ideas", "#/ideas", "🗂", "Ideas & calendar"], ["settings", "#/settings", "⚙", "Settings"]];
  $("#app").innerHTML = `<div class="shell"><aside class="side">
    <div class="brand"><div class="reel"></div><div><b>Documentary<br>Studio</b><small>documentary films</small></div></div>
    <nav class="nav">${nav.map(([k, h, ic, t]) => `<a href="${h}" class="${k === active ? "on" : ""}"><span>${ic}</span>${t}</a>`).join("")}</nav>
    <div class="foot"><a href="#" id="logout">Log out</a></div>
  </aside><main class="main" id="main">${inner}</main></div>`;
  $("#logout").onclick = async (e) => { e.preventDefault(); await api("/api/logout", { method: "POST" }); renderLogin(); };
  return $("#main");
}

function stopPoll() { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }

async function route() {
  stopPoll();
  $("#modal-root").innerHTML = "";
  try {
    const h = await api("/api/health");
    if (!h.logged_in) return renderLogin();
    if (!META) { META = await api("/api/meta"); LOOKS = { auto: "Auto (the AI picks per subject)", ...(META.looks || {}) }; }
  } catch (e) { return; }
  const hash = location.hash.replace(/^#/, "") || "/";
  const [path] = hash.split("?");
  let m;
  if ((m = path.match(/^\/films\/(\d+)/))) return viewProject(+m[1]);
  if (path === "/ideas") return viewIdeas();
  if (path === "/settings" || path.startsWith("/settings/")) return viewSettings(path.split("/")[2] || "overview");
  return viewFilms();
}
window.addEventListener("hashchange", route);

// ------------------------------------------------------------ films dashboard
function miniSteps(stage, kind) {
  const L = stagesOf({ kind }), ci = L.indexOf(stage);
  return `<div class="mini-steps">${L.slice(0, L.length - 1).map((s, i) => `<i class="${i < ci || stage === "done" ? "done" : i === ci ? "cur" : ""}" title="${s}"></i>`).join("")}</div>`;
}

// Films dashboard: three tabs, each with its own list and New button
//   Documentaries: long narrated films (16:9) · Shorts: 9:16 Motion Graphics Shorts (and older vertical films)
//   Motion Graphics: long animated explainers (16:9)
const groupOf = (p) => (p.aspect === "9:16" ? "shorts" : p.kind === "motion" ? "motion" : "docs");
const FILM_TABS = [
  ["docs", "🎬 Documentaries", "Narrated films with photos and video: story → voice → images → scene → review → render, with your approval at each key step.", "＋ New documentary"],
  ["shorts", "📱 Shorts", "Vertical 9:16 Motion Graphics Shorts, 30-55 s: script → voice → scene previews → render. Schedule them in Settings → Shorts.", "＋ New Short"],
  ["motion", "🎨 Motion Graphics", "Long animated explainers (16:9): numbers, charts, formulas and icons with a narration voice.", "＋ New Motion Graphics video"],
];
function filmsTab() { const q = new URLSearchParams(location.hash.split("?")[1] || "").get("tab"); if (FILM_TABS.some(([k]) => k === q)) return q; try { return localStorage.getItem("filmsTab") || "docs"; } catch (_) { return "docs"; } }
function filmCard(p) {
  return `<div class="card film" data-id="${p.id}">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:start"><h3>${esc(p.title)}</h3><span class="pill ${p.running ? "running" : p.status}">${statusLabel(p.running ? "running" : p.status)}</span></div>
      <div class="topic">${esc(p.topic || "")}</div>${miniSteps(p.stage, p.kind)}
      <div class="hint" style="display:flex;justify-content:space-between;gap:6px"><span>Stage: <b style="color:var(--text)">${p.stage}</b> · ${p.duration_s}s${p.kind === "motion" ? ` · ${esc((p.motion || {}).category || "")}` : ` · ${esc(p.look)}`}</span><span>${CHANNELS && CHANNELS.length > 1 ? `<span class="tag" title="Channel">📺 ${esc(chName(p.channel_id))}</span> ` : ""}${p.kind !== "motion" && p.aspect === "9:16" ? '<span class="tag">older type</span> ' : ""}${p.language && p.language !== "English" ? `<span class="tag">${esc(p.language)}</span> ` : ""}${p.autopilot ? '<span class="tag" title="Made by Autopilot">🛫</span> ' : ""}${p.usage && p.usage.calls ? `💰 ${costLabel(p.usage)} · ` : ""}${p.eta && p.stage !== "done" && p.status !== "done" && p.status !== "new" ? `⏱ ≈ ${fmtDur(p.eta.left_s)} left · ` : ""}${ago(p.updated)}</span></div>
      ${p.youtube && p.youtube.youtube_id ? `<div class="hint" style="color:var(--green);margin-top:6px">▶ youtu.be/${esc(p.youtube.youtube_id)}</div>` : p.youtube && p.youtube.publish_at ? `<div class="hint" style="margin-top:6px">🗓 scheduled ${esc(new Date(p.youtube.publish_at).toLocaleString())}</div>` : ""}
    </div>`;
}
function filmsChannel() { const q = new URLSearchParams(location.hash.split("?")[1] || "").get("channel"); if (q) return q; try { return localStorage.getItem("filmsChannel") || "all"; } catch (_) { return "all"; } }
async function viewFilms() {
  const tab = filmsTab();
  await loadChannels();
  let chSel = filmsChannel();
  if (chSel !== "all" && !CHANNELS.some((c) => c.id === chSel)) chSel = "all";
  const multi = CHANNELS.length > 1;
  const main = shell("films", `<div class="top"><div class="grow"><h1>Films</h1></div><input id="f-q" class="sm" placeholder="🔎 Search" style="max-width:200px"><button class="primary" id="new"></button></div>
    ${multi ? `<div class="chrow" id="chrow"></div>` : ""}
    <div class="ftabs" id="ftabs">${FILM_TABS.map(([k, t]) => `<button data-k="${k}" class="${k === tab ? "on" : ""}">${t} <span class="n" data-n="${k}"></span></button>`).join("")}</div>
    <div class="sub" id="ftab-sub" style="margin:6px 0 14px"></div><div id="body"><div class="spin"></div></div>`);
  const all = await api("/api/projects");
  const inCh = (p) => chSel === "all" || (p.channel_id || "main") === chSel;
  // channels as chips with their counts (needs you in yellow)
  if (multi) {
    const cnt = (f) => all.filter(f).length;
    $("#chrow").innerHTML = [["all", "All channels"], ...CHANNELS.map((c) => [c.id, c.name])].map(([id, name]) => {
      const mine = (p) => id === "all" || (p.channel_id || "main") === id;
      const need = cnt((p) => mine(p) && (p.status === "awaiting_approval" || p.status === "error"));
      return `<button class="chip ${id === chSel ? "on" : ""}" data-ch="${esc(id)}">📺 ${esc(name)} <span class="n">${cnt(mine)}</span>${need ? ` <span class="need">${need}</span>` : ""}</button>`;
    }).join("");
    $$("#chrow .chip").forEach((b) => (b.onclick = () => { try { localStorage.setItem("filmsChannel", b.dataset.ch); } catch (_) {} location.hash = `#/?tab=${filmsTab()}&channel=${b.dataset.ch}`; }));
  }
  const list = all.filter(inCh);
  // sections, in the order you act on them
  const future = (p) => p.youtube && p.youtube.publish_at && Date.parse(p.youtube.publish_at) > Date.now();
  const SECTIONS = [
    ["needs", "✋ Needs you", (p) => p.status === "awaiting_approval" || (p.status === "error" && !p.running)],
    ["working", "⚙️ Working now", (p) => p.running],
    ["scheduled", "🗓 Scheduled on YouTube", (p) => future(p)],
    ["ready", "✅ Finished, not on YouTube yet", (p) => (p.status === "done" || p.stage === "done") && !(p.youtube && p.youtube.youtube_id)],
    ["published", "▶ On YouTube", (p) => p.youtube && p.youtube.youtube_id],
    ["paused", "⏸ Paused or not started", () => true],
  ];
  const draw = (k) => {
    try { localStorage.setItem("filmsTab", k); } catch (_) {}
    const [, , sub, btn] = FILM_TABS.find((x) => x[0] === k);
    $$("#ftabs button").forEach((b) => b.classList.toggle("on", b.dataset.k === k));
    $("#ftab-sub").textContent = sub;
    $("#new").textContent = btn;
    const pre = chSel !== "all" ? { channel_id: chSel } : {};
    $("#new").onclick = () => (k === "docs" ? newFilmModal(pre) : motionFilmModal({ ...pre, motion_format: k === "shorts" ? "short" : "long" }));
    const q = ($("#f-q").value || "").trim().toLowerCase();
    const rows = list.filter((p) => groupOf(p) === k && (!q || `${p.title} ${p.topic || ""}`.toLowerCase().includes(q))).sort((a, b) => (b.updated || 0) - (a.updated || 0));
    const n = (f) => rows.filter(f).length;
    const body = $("#body");
    if (!rows.length) {
      body.innerHTML = `<div class="card empty"><h2>${q ? "Nothing matches your search" : `No ${k === "docs" ? "documentaries" : k === "shorts" ? "Shorts" : "Motion Graphics videos"} yet`}</h2><p class="hint">${esc(sub)}</p><button class="primary" id="new2">${btn}</button>${all.length ? "" : ' <a class="btn" href="#/settings" style="margin-left:6px">Set up an AI provider first</a>'}</div>`;
      $("#new2").onclick = () => $("#new").click();
      return;
    }
    const used = new Set(), groups = SECTIONS.map(([id, title, f]) => { const g = rows.filter((p) => !used.has(p.id) && f(p)); g.forEach((p) => used.add(p.id)); return [id, title, g]; }).filter(([, , g]) => g.length);
    const FOLD = 6;
    body.innerHTML = `<div class="stats">
        <div class="card stat"><b style="color:#f2c66d">${n(SECTIONS[0][2])}</b><span>Need you</span></div>
        <div class="card stat"><b>${n((p) => p.running)}</b><span>Working now</span></div>
        <div class="card stat"><b>${n(future)}</b><span>Scheduled</span></div>
        <div class="card stat"><b style="color:var(--green)">${n((p) => p.youtube && p.youtube.youtube_id)}</b><span>On YouTube</span></div></div>
      ${groups.map(([id, title, g]) => `<h3 class="fsec">${title} <span class="n">${g.length}</span></h3><div class="grid" data-sec="${id}">${g.slice(0, id === "published" || id === "paused" ? FOLD : 99).map(filmCard).join("")}</div>${(id === "published" || id === "paused") && g.length > FOLD ? `<button class="sm ghost more" data-more="${id}">Show all ${g.length}</button>` : ""}`).join("")}`;
    const bind = () => $$(".film", body).forEach((c) => (c.onclick = () => (location.hash = `#/films/${c.dataset.id}`)));
    bind();
    $$("[data-more]", body).forEach((b) => (b.onclick = () => { const g = groups.find(([id]) => id === b.dataset.more)[2]; $(`[data-sec="${b.dataset.more}"]`, body).innerHTML = g.map(filmCard).join(""); b.remove(); bind(); }));
  };
  for (const [k] of FILM_TABS) $(`[data-n="${k}"]`).textContent = list.filter((p) => groupOf(p) === k).length || "";
  $$("#ftabs button").forEach((b) => (b.onclick = () => draw(b.dataset.k)));
  let qt; $("#f-q").oninput = () => { clearTimeout(qt); qt = setTimeout(() => draw(filmsTab()), 200); };
  draw(tab);
}

// ------------------------------------------------------------ cost counter helpers
const usd = (x) => (!x ? "$0" : x < 0.01 ? "<$0.01" : "$" + (x < 10 ? x.toFixed(2) : x.toFixed(1)));
const toks = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(n || 0));
const totalToks = (u) => (u.in || 0) + (u.out || 0) + (u.cache_read || 0) + (u.cache_write || 0);
const costLabel = (u) => (u && u.calls ? `${usd(u.cost)}${u.unpriced_calls ? "+" : ""}` : "");
const VOICE_LABEL = { aiawaaz: "AI Awaaz", elevenlabs: "ElevenLabs", openai: "OpenAI", edge: "Microsoft Edge" };
function voiceLine(v, label) {
  const parts = Object.entries(v || {}).map(([k, x]) => `${VOICE_LABEL[k] || k}: ${toks(typeof x === "number" ? x : x.chars)} characters`);
  return parts.length ? `<div class="hint" style="margin-top:6px">🎙 ${label}: ${esc(parts.join(" · "))}</div>` : "";
}
function usageTable(byModel) {
  const rows = Object.entries(byModel || {}).sort((a, b) => b[1].cost - a[1].cost);
  if (!rows.length) return `<div class="hint">No AI calls yet.</div>`;
  return `<table class="usage"><tr><th>Model</th><th>Calls</th><th>Input</th><th>Cached</th><th>Output</th><th>Cost</th></tr>${rows.map(([k, u]) => {
    const [pr, ...m] = k.split(":");
    return `<tr><td>${esc(m.join(":") || "?")}<div class="hint">${esc((META.providers[pr] || {}).label || pr)}</div></td><td>${u.calls}</td><td>${toks(u.in)}</td><td>${toks(u.cache_read + u.cache_write)}</td><td>${toks(u.out)}</td>
      <td><b>${usd(u.cost)}</b>${u.unpriced_calls ? `<div class="hint">+ ${u.unpriced_calls} calls with no price</div>` : ""}</td></tr>`; }).join("")}</table>`;
}

function providerOptions(sel, allowDefault = true) {
  return (allowDefault ? `<option value="">Priority list (from Settings)</option>` : "") +
    Object.entries(META.providers).map(([k, v]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(v.label)}</option>`).join("");
}

// per-film model dropdown: lists the models of the chosen provider (or the default one)
function filmModelCombo(provId, modelId, root) {
  delete LISTS[modelId];
  const load = async (fresh) => (await api(`/api/llm/models/${$(`#${provId}`).value || "default"}${fresh ? "?fresh=1" : ""}`)).models;
  const loaders = { [modelId]: load };
  wireCombos(root, loaders);
  loadCombo(modelId, loaders);
  $(`#${provId}`).addEventListener("change", () => { delete LISTS[modelId]; loadCombo(modelId, loaders); });
}

// ------------------------------------------------------------ film language + format pickers
const FILM_LANGS = [["English", "English"], ["Hindi", "हिंदी · Hindi"], ["Hinglish", "Hinglish · Hindi + English mix"]];
function languageOptions(sel) {
  const def = (META && META.channel_language) || "English";
  return `<option value="">Channel default (${esc(def)})</option>` +
    FILM_LANGS.map(([v, t]) => `<option value="${v}" ${v === sel ? "selected" : ""}>${t}</option>`).join("") +
    (sel && !FILM_LANGS.some(([v]) => v === sel) ? `<option value="${esc(sel)}" selected>${esc(sel)}</option>` : "");
}
const FORMATS = [["16:9", "Long video · 16:9 landscape"], ["1:1", "Square · 1:1"]]; // Shorts are Motion Graphics Shorts (Films → Shorts)
const formatOptions = (sel) => FORMATS.map(([v, t]) => `<option value="${v}" ${v === sel ? "selected" : ""}>${t}</option>`).join("");
const LENGTHS_LONG = [[60, "60 s"], [90, "90 s"], [120, "2 min"], [180, "3 min"], [300, "5 min"], [480, "8 min (explainer)"], [600, "10 min"], [720, "12 min"], [900, "15 min"], [1200, "20 min"]];
const LENGTHS_SHORT = [[20, "20 s"], [30, "30 s"], [45, "45 s"], [60, "60 s"], [90, "90 s"], [120, "2 min"], [180, "3 min (Shorts max)"]];
const fmtLen = (sec) => (sec >= 120 ? `${Math.round(sec / 6) / 10} minutes` : `${sec} seconds`);
const lengthOptions = (aspect, sel) => (aspect === "9:16" ? LENGTHS_SHORT : LENGTHS_LONG).map(([v, t]) => `<option value="${v}" ${v === sel ? "selected" : ""}>${t}</option>`).join("");

function newFilmModal(prefill = {}) {
  if (prefill.film_type === "motion" || prefill.kind === "motion" || prefill.film_type === "short") return motionFilmModal({ ...prefill, motion_format: prefill.film_type === "short" ? "short" : prefill.motion_format });
  if (prefill.aspect === "9:16") return motionFilmModal({ ...prefill, motion_format: "short" });
  modal(`<h2>${prefill.aspect === "9:16" ? "New YouTube Short" : "New film"}</h2>
    <div class="hint" style="margin-top:-6px">Documentary with narration over photos and video. <a href="#" id="f-to-motion">Make a Motion Graphics explainer instead →</a></div>
    ${chPicker("f-ch", prefill.channel_id || "main", (c) => c.main || c.makes.documentary)}
    <label>Title</label><input id="f-title" value="${esc(prefill.title || "")}" placeholder="The Wright Brothers: 12 Seconds">
    <label>Topic & angle</label><textarea id="f-topic" placeholder="What is the story? What should the viewer feel or learn?">${esc(prefill.notes || "")}</textarea>
    <label>Extra brief (optional)</label><textarea id="f-brief" style="min-height:60px" placeholder="Must-include facts, sources to use, tone, things to avoid…"></textarea>
    <div class="row"><div><label>Video type</label><select id="f-aspect">${formatOptions(prefill.aspect || "16:9")}</select></div>
      <div><label>Length</label><select id="f-dur">${lengthOptions(prefill.aspect || "16:9", prefill.aspect === "9:16" ? 60 : 480)}</select></div></div>
    <div class="hint" id="f-short-hint" style="display:${prefill.aspect === "9:16" ? "" : "none"}">Vertical 1080×1920 for the Shorts feed: fast hook, big text, one photo per scene. YouTube counts vertical videos up to 3 minutes as Shorts; 45–60 s usually performs best.</div>
    <label>Language of the film</label><select id="f-lang">${languageOptions("")}</select>
    <div class="hint" id="f-eta"></div>
    <label>Pictures</label><select id="f-pics"><option value="both">Both: whole-script picture pool + line by line (recommended)</option><option value="script">Whole script: one picture pool for all subjects of the script</option><option value="line">Line by line: a specific search for every line</option></select>
    <label>Look</label><select id="f-look">${Object.entries(LOOKS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
    <div class="row"><div><label>AI provider</label><select id="f-prov">${providerOptions("")}</select></div>${combo("f-model", "Model", "", { load: true, empty: "(provider default)", ph: "exact model id" })}</div>
    <label style="display:flex;gap:8px;align-items:center;margin-top:14px"><input type="checkbox" id="f-auto" checked style="width:auto"> Start the agent right away</label>
    <div class="actions"><button data-close>Cancel</button><button class="primary" id="f-go">Create film</button></div>`, (m, close) => {
    filmModelCombo("f-prov", "f-model", m);
    $("#f-to-motion", m).onclick = (e) => { e.preventDefault(); motionFilmModal({ ...prefill, title: $("#f-title", m).value, notes: $("#f-topic", m).value }); };
    const showEta = async () => {
      try {
        const e = await api(`/api/eta?duration=${$("#f-dur", m).value}`);
        $("#f-eta", m).innerHTML = `⏱ About <b>${fmtDur(e.total_s)}</b> of agent work, plus the time you take for the 3 approvals` + (e.learned_from ? ` (based on your last ${Math.min(e.learned_from, 10)} films).` : ` (rough first guess; it gets more accurate after each film you finish).`);
      } catch (_) { /* estimate is optional */ }
    };
    $("#f-aspect", m).onchange = () => {
      const a = $("#f-aspect", m).value;
      $("#f-dur", m).innerHTML = lengthOptions(a, a === "9:16" ? 60 : 480);
      $("#f-short-hint", m).style.display = a === "9:16" ? "" : "none";
      showEta();
    };
    $("#f-dur", m).onchange = showEta; showEta();
    $("#f-go", m).onclick = (e) => act(e.target, async () => {
      const p = await api("/api/projects", { method: "POST", body: {
        channel_id: $("#f-ch", m).value, title: $("#f-title", m).value, topic: $("#f-topic", m).value || $("#f-title", m).value, brief: $("#f-brief", m).value,
        duration_s: +$("#f-dur", m).value, aspect: $("#f-aspect", m).value, language: $("#f-lang", m).value, look: $("#f-look", m).value,
        provider: $("#f-prov", m).value, model: $("#f-model", m).value, picture_strategy: $("#f-pics", m).value, autostart: $("#f-auto", m).checked, idea_id: prefill.id || null } });
      close(); location.hash = `#/films/${p.id}`;
    });
  });
}

// ------------------------------------------------------------ channels (Settings → Channels)
let CHANNELS = null;
async function loadChannels(force) { if (!CHANNELS || force) { try { CHANNELS = await api("/api/channels"); } catch (_) { CHANNELS = [{ id: "main", name: "Main channel", main: true, makes: { documentary: true, motion: true, shorts: true } }]; } } return CHANNELS; }
const chName = (id) => ((CHANNELS || []).find((c) => c.id === (id || "main")) || { name: "Main channel" }).name;
const chq = (id) => (id && id !== "main" ? `?channel=${encodeURIComponent(id)}` : "");
// a channel picker; only shown when there is more than one channel. filter(c) limits the list (e.g. channels that make Shorts)
function chPicker(id, sel, filter = () => true, label = "Channel") {
  const list = (CHANNELS || []).filter(filter);
  if (list.length < 2) return `<input type="hidden" id="${id}" value="${esc(list[0] ? list[0].id : "main")}">`;
  return `<div><label for="${id}">${label}</label><select id="${id}">${list.map((c) => `<option value="${esc(c.id)}" ${c.id === sel ? "selected" : ""}>📺 ${esc(c.name)}</option>`).join("")}</select></div>`;
}

// ------------------------------------------------------------ Motion Graphics: new film
const MOTION_CATS = [["money", "Money & personal finance (concepts only, no advice)"], ["science", "Science"], ["history", "History"], ["facts", "Facts & how things work"], ["tech", "Technology"], ["health", "Health (general information)"], ["general", "General knowledge"], ["news", "News (always waits for your approval)"]];
async function motionFilmModal(prefill = {}) {
  await loadChannels();
  let ms = { language: "Hinglish", theme: "", themes: ["classic"], theme_colors: {} };
  try { ms = await api("/api/motion/settings"); } catch (_) { /* older server */ }
  const themeOpts = (sel) => `<option value="">Vary between films</option>` + ms.themes.map((t) => `<option value="${t}" ${t === sel ? "selected" : ""}>${esc((ms.theme_colors[t] || {}).name || (t === "channel" ? "Channel colours" : t))}</option>`).join("");
  const cats = ms.categories ? MOTION_CATS.filter(([k]) => ms.categories.includes(k)) : MOTION_CATS;
  modal(`<h2>${prefill.motion_format === "short" ? "📱 New Short" : "🎨 New Motion Graphics video"}</h2>
    <div class="hint" style="margin-top:-6px">An animated explainer: big numbers, charts, formulas, icons, a narration voice and music. Numbers are calculated by the app, facts need sources, and you approve the script and the scene previews.</div>
    ${chPicker("m-ch", prefill.channel_id || "main", (c) => c.main || c.makes[prefill.motion_format === "long" ? "motion" : "shorts"])}
    <label>Title</label><input id="m-title" value="${esc(prefill.title || "")}" placeholder="Mehngai aapke ₹100 ko kaise chhota karti hai">
    <label>Topic & angle</label><textarea id="m-topic" placeholder="What should the viewer understand at the end?">${esc(prefill.notes || prefill.topic || "")}</textarea>
    <div class="row"><div><label>Category</label><select id="m-cat">${cats.map(([k, t]) => `<option value="${k}" ${k === (prefill.motion_category || "facts") ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div><label>Format</label><select id="m-fmt"><option value="short">YouTube Short · 9:16, 30-55 s</option><option value="long" ${prefill.motion_format === "long" ? "selected" : ""}>Long video · 16:9</option></select></div></div>
    <div class="row"><div><label>Length</label><select id="m-dur"></select></div>
      <div><label>Language of the video</label><select id="m-lang">${["Hinglish", "Hindi", "English"].map((l) => `<option ${l === (ms.language || "Hinglish") ? "selected" : ""}>${l}</option>`).join("")}</select><div class="hint">Only the script, voice, on-screen text and subtitles; the app stays in English.</div></div></div>
    <div class="row"><div><label>Theme</label><select id="m-theme">${themeOpts(ms.theme || "")}</select></div>
      <div><label>Tone (optional)</label><input id="m-tone" placeholder="friendly, curious, a bit funny"></div></div>
    <label style="display:flex;gap:8px;align-items:center;margin-top:14px"><input type="checkbox" id="m-auto" checked style="width:auto"> Start right away</label>
    <div class="actions"><button data-close>Cancel</button><button class="primary" id="m-go">Create</button></div>`, (m, close) => {
    const lens = () => ($("#m-fmt", m).value === "long" ? [["auto", "Auto: as long as the topic needs (3-10 min)"], [120, "2 min"], [180, "3 min"], [240, "4 min"], [360, "6 min"], [480, "8 min"]] : [["auto", "Auto: as long as the topic needs (25-55 s)"], [30, "30 s"], [40, "40 s"], [50, "50 s"]]);
    const fill = () => { $("#m-dur", m).innerHTML = lens().map(([v, t], i) => `<option value="${v}" ${i === 0 ? "selected" : ""}>${t}</option>`).join(""); };
    fill(); $("#m-fmt", m).onchange = fill;
    $("#m-go", m).onclick = (e) => act(e.target, async () => {
      const p = await api("/api/projects", { method: "POST", body: { kind: "motion", channel_id: $("#m-ch", m).value, title: $("#m-title", m).value, topic: $("#m-topic", m).value || $("#m-title", m).value,
        category: $("#m-cat", m).value, format: $("#m-fmt", m).value, duration_s: $("#m-dur", m).value === "auto" ? "auto" : +$("#m-dur", m).value, language: $("#m-lang", m).value, theme: $("#m-theme", m).value, tone: $("#m-tone", m).value,
        autostart: $("#m-auto", m).checked, idea_id: prefill.id || null } });
      close(); location.hash = `#/films/${p.id}`;
    });
  });
}

// ------------------------------------------------------------ project view
const PV = { pid: null, after: 0, files: [], tab: "files", selected: null, project: null, lastFileRefresh: 0 };

async function viewProject(pid) {
  const qTab = new URLSearchParams(location.hash.split("?")[1] || "").get("tab");
  Object.assign(PV, { pid, after: 0, loaded: false, unseen: 0, selected: null, tab: qTab || (PV.pid === pid ? PV.tab : null) });
  const main = shell("films", `<div class="spin"></div>`);
  let p;
  try { p = await api(`/api/projects/${pid}`); } catch (e) { main.innerHTML = `<div class="empty">Film not found. <a href="#/">Back</a></div>`; return; }
  PV.project = p;
  const motion = p.kind === "motion";
  if (!PV.tab || (PV.tab === "scenes" && !motion) || (PV.tab === "pictures" && motion)) PV.tab = motion ? "scenes" : "files";
  main.innerHTML = `
    <div class="top"><a href="#/?tab=${groupOf(p)}" class="btn ghost">←</a><div class="grow"><h1 id="p-title" style="margin:0">${esc(p.title)}</h1><div class="sub" id="p-sub"></div></div>
      <span id="p-pill"></span><span id="p-actions"></span>
      <button class="ghost" id="p-more" title="More">⋯</button></div>
    <div class="stepper" id="stepper"></div><div class="eta hint" id="eta"></div>
    <div class="proj">
      <section class="card"><div id="approval"></div>
        <h3 style="display:flex;justify-content:space-between;align-items:center">Agent <span style="display:flex;gap:10px;align-items:center"><span class="hint" id="p-model"></span><select id="feed-order" class="sm" title="Order of the activity log"><option value="new">Newest first</option><option value="old">Oldest first</option></select><label class="follow" title="Keep showing the newest entry as the agent works"><input type="checkbox" id="feed-follow"> Follow</label><button class="sm ghost" id="clear-log" title="Clear this film's activity log. The agent's memory and the files stay.">🧹 Clear log</button></span></h3>
        <div id="live-top"></div><div class="feed-wrap"><div class="feed" id="feed"></div><button class="sm feed-new" id="feed-new" style="display:none"></button></div><div id="live"></div>
        <div class="composer"><textarea id="msg" placeholder="${motion ? "Notes for this film… (to change scenes use the Scenes tab; to rewrite the script, request changes when it asks for approval)" : "Message the agent… (Ctrl+Enter to send)"}"></textarea><button class="primary" id="send">Send</button></div>
      </section>
      <section class="card"><div class="tabs" id="tabs">
        ${(motion ? [["scenes", "🎨 Scenes"], ["preview", "Preview"], ["publish", "Publish to YouTube"], ["files", "Files"], ["details", "Details"]] : [["files", "Files"], ["pictures", "🖼 Pictures"], ["preview", "Preview"], ["publish", "Publish to YouTube"], ["details", "Details"]]).map(([k, t]) => `<button data-t="${k}">${t}</button>`).join("")}
        </div><div id="tab"></div></section>
    </div>`;
  $("#send").onclick = sendMsg;
  $("#msg").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) sendMsg(); });
  try { $("#feed-follow").checked = localStorage.getItem("feedFollow") === "1"; } catch (_) {}
  $("#feed-order").value = newestFirst() ? "new" : "old";
  $("#feed-order").onchange = (e) => {
    try { localStorage.setItem("feedOrder", e.target.value); } catch (_) {}
    PV.after = 0; PV.loaded = false; PV.unseen = 0; $("#feed").innerHTML = ""; $("#feed-new").style.display = "none"; poll();
  };
  $("#feed-follow").onchange = (e) => { try { localStorage.setItem("feedFollow", e.target.checked ? "1" : "0"); } catch (_) {} if (e.target.checked) { goNewest($("#feed")); PV.unseen = 0; $("#feed-new").style.display = "none"; } };
  $("#feed-new").onclick = () => { goNewest($("#feed")); PV.unseen = 0; $("#feed-new").style.display = "none"; };
  $("#feed").addEventListener("scroll", () => { if (atNewest($("#feed"))) { PV.unseen = 0; $("#feed-new").style.display = "none"; } });
  $("#clear-log").onclick = (e) => act(e.target, async () => {
    if (!confirm("Clear this film's activity log? The agent's memory and the film's files are kept.")) return;
    await api(`/api/projects/${p.id}/events`, { method: "DELETE" });
    $("#feed").innerHTML = `<div class="ev system">Log cleared.</div>`;
  });
  $("#p-more").onclick = moreMenu;
  $$("#tabs button").forEach((b) => (b.onclick = () => { PV.tab = b.dataset.t; renderTab(); }));
  renderHeader(p);
  renderTab();
  poll();
}

function renderHeader(p) {
  PV.project = p;
  const st = p.running ? "running" : p.status;
  $("#p-pill").innerHTML = `<span class="pill ${st}">${statusLabel(st)}</span>`;
  $("#p-sub").innerHTML = esc(`${p.topic || ""}`.slice(0, 160)) + (p.usage && p.usage.calls
    ? ` <span class="cost-chip" title="AI cost so far (estimate). Breakdown: Details tab.">💰 ${costLabel(p.usage)} · ${toks(totalToks(p.usage))} tokens</span>` : "");
  $("#p-model").textContent = `${p.provider || "priority list"}${p.model ? " · " + p.model : ""}`;
  const acts = $("#p-actions");
  if (p.kind === "motion") {
    if (p.running) acts.innerHTML = `<button class="danger" id="b-stop">■ Stop</button>`;
    else if (p.status === "awaiting_approval") acts.innerHTML = "";
    else if (p.status === "done" || p.stage === "done") acts.innerHTML = `<span class="hint">✓ Finished</span> <button class="sm" id="b-mrender" title="Draws the film again from the Scenes tab (only changed scenes are redrawn)">🎬 Render again</button>`;
    else acts.innerHTML = `<button class="primary" id="b-start">${p.status === "new" || (p.status === "idle" && p.stage === "plan") ? "▶ Start" : "▶ Resume"}</button>${["preview", "render"].includes(p.stage) ? ' <button class="sm" id="b-mrender">🎬 Render film</button>' : ""}`;
    const mr = $("#b-mrender");
    if (mr) mr.onclick = (e) => act(e.target, async () => { await api(`/api/projects/${p.id}/motion/render`, { method: "POST" }); toast("Rendering in the background"); renderHeader(await api(`/api/projects/${p.id}`)); });
  } else if (p.running) acts.innerHTML = `<button class="danger" id="b-stop">■ Stop</button>`;
  else if (p.status === "awaiting_approval") acts.innerHTML = "";
  else if (p.status === "done" || p.stage === "done") acts.innerHTML = `<span class="hint" title="To change something, write it to the agent below, e.g. &quot;make the intro shorter&quot;. That restarts it for the change.">✓ Finished</span>
    <button class="sm" id="b-fixvis" title="Check every narration line against the pictures on screen and replace the ones that don't show what is being said; then render again">🖼 Fix visuals</button>
    <button class="sm" id="b-longer" title="Expand the script into a longer explainer (chapters, background, why and how), then redo voice, visuals and render">📖 Make it explain more</button>`;
  else acts.innerHTML = `<button class="primary" id="b-start">${p.status === "new" ? "▶ Start agent" : "▶ Resume"}</button>`;
  const IMPROVE = {
    "b-fixvis": "Improve the visuals of this film: run review_visuals, and for every line it marks as unrelated or generic find the picture, map or diagram that shows exactly what that line says (search line by line), show it on that line, run review_visuals again until the lines match, then render the draft and the final video again.",
    "b-longer": `Turn this into a fuller explainer of about ${fmtLen(Math.max(480, p.duration_s || 0))}: expand the script chapter by chapter with the background, the why and how of each key moment, evidence, numbers made easy to picture, and the consequences (no padding). Update beats.md, ask me to approve, then redo the voice for the changed lines, add matching visuals (run review_visuals) and render again.`,
  };
  for (const [id, text] of Object.entries(IMPROVE)) {
    const b = $("#" + id);
    if (b) b.onclick = (e) => act(e.target, async () => {
      if (id === "b-longer" && (p.duration_s || 0) < 480) await api(`/api/projects/${p.id}`, { method: "PATCH", body: { duration_s: 480 } });
      await api(`/api/projects/${p.id}/message`, { method: "POST", body: { text } }); toast("The agent is on it");
    });
  }
  const b1 = $("#b-start"), b2 = $("#b-stop");
  if (b1) b1.onclick = (e) => act(e.target, async () => { renderHeader(await api(`/api/projects/${p.id}/start`, { method: "POST" })); });
  if (b2) b2.onclick = (e) => act(e.target, async () => { await api(`/api/projects/${p.id}/stop`, { method: "POST" }); toast("Stopping…"); });
  const SL = stagesOf(p), ci = SL.indexOf(p.stage);
  $("#stepper").innerHTML = SL.map((s, i) => `<div class="st ${i < ci || p.stage === "done" ? "done" : i === ci ? "cur" : ""}"><i></i>${s}</div>`).join("");
  $("#eta").innerHTML = etaText(p);
  renderApproval(p);
}

function fileThumb(pid, f) {
  if (isImg(f)) return `<button class="thumb" data-open="${esc(f)}" title="${esc(f)}"><img loading="lazy" src="${rawUrl(pid, f)}"></button>`;
  return `<button class="thumb" data-open="${esc(f)}">${isVid(f) ? "▶ " : isAud(f) ? "♪ " : "📄 "}${esc(f.split("/").pop())}</button>`;
}

function renderApproval(p) {
  const box = $("#approval");
  if (!p.pending || p.status !== "awaiting_approval") { box.innerHTML = ""; box.dataset.key = ""; return; }
  const key = p.pending.tool_call_id;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const files = p.pending.files || [];
  const pics = p.pending.kind === "pictures", scenesAsk = p.pending.kind === "motion_preview";
  if (pics && PV.tab !== "pictures") { PV.tab = "pictures"; renderTab(); } // show the storyboard right away
  if (scenesAsk && PV.tab !== "scenes") { PV.tab = "scenes"; renderTab(); }
  box.innerHTML = `<div class="approval"><h3>✋ ${esc(p.pending.title)}</h3><div class="md">${md(p.pending.summary)}</div>
    ${pics ? `<button class="sm" id="ap-pics" style="margin:6px 0">🖼 Open the Pictures tab</button>` : ""}${scenesAsk ? `<button class="sm" id="ap-scenes" style="margin:6px 0">🎨 Open the Scenes tab</button>` : ""}${p.pending.manual ? `<div class="hint warn">News film: this always waits for you, also under Autopilot.</div>` : ""}
    ${files.length ? `<div class="files thumbs">${files.map((f) => fileThumb(p.id, f)).join("")}</div>` : ""}
    <textarea id="fb" placeholder="Notes or requested changes (optional for approval)"></textarea>
    <div style="display:flex;gap:8px"><button class="primary" id="ap-yes">✓ Approve & continue</button><button id="ap-no">Request changes</button></div></div>`;
  $$("[data-open]", box).forEach((b) => (b.onclick = () => openFile(b.dataset.open)));
  if ($("#ap-pics")) $("#ap-pics").onclick = () => { PV.tab = "pictures"; renderTab(); };
  if ($("#ap-scenes")) $("#ap-scenes").onclick = () => { PV.tab = "scenes"; renderTab(); };
  $("#ap-yes").onclick = (e) => act(e.target, async () => { await api(`/api/projects/${p.id}/approve`, { method: "POST", body: { approved: true, feedback: $("#fb").value } }); box.innerHTML = ""; box.dataset.key = ""; });
  $("#ap-no").onclick = (e) => act(e.target, async () => {
    if (!$("#fb").value.trim()) { $("#fb").focus(); throw new Error("Describe the changes you want"); }
    await api(`/api/projects/${p.id}/approve`, { method: "POST", body: { approved: false, feedback: $("#fb").value } }); box.innerHTML = ""; box.dataset.key = "";
  });
}

// "≈ 14 min" style durations for the time estimate
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  if (sec < 90) return `${Math.max(1, Math.round(sec / 60))} min`;
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + " min" : ""}`.trim();
}
function etaText(p) {
  const e = p.eta;
  if (!e) return "";
  const basis = e.learned_from ? `based on your last ${Math.min(e.learned_from, 10)} film${e.learned_from === 1 ? "" : "s"}` : "first rough guess; it learns from your finished films";
  if (p.stage === "done" || p.status === "done") return e.done_s ? `<span title="Agent working time, not counting your approvals">⏱ made in ${fmtDur(e.done_s)} of agent work</span>` : "";
  const lead = p.status === "awaiting_approval" ? "waiting for your approval, then" : p.running || p.status === "running" ? "" : "when started,";
  return `<span title="Agent working time still needed (${basis}). Time you take for approvals is extra.">⏱ ${lead} ≈ ${fmtDur(e.left_s)} left</span>`;
}

// time of a log entry: "18:26:03", with the date in front when it isn't today
function evTime(ev) {
  if (!ev.created) return "";
  const d = new Date(ev.created * 1000), today = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const day = d.toDateString() === today.toDateString() ? "" : d.toLocaleDateString([], { day: "numeric", month: "short" }) + " ";
  return `<span class="ev-time" title="${esc(d.toLocaleString())}">${day}${time}</span>`;
}
function eventHtml(ev) {
  // put the time stamp inside the entry's first tag
  return eventBody(ev).replace(/^(<div[^>]*>)/, `$1${evTime(ev)}`);
}
function eventBody(ev) {
  const t = esc(ev.text || "");
  switch (ev.kind) {
    case "assistant": return `<div class="ev assistant md">${md(ev.text)}</div>`;
    case "user": return `<div class="ev user">${t}</div>`;
    case "tool": return `<div class="ev tool" data-tool="${ev.id}"><b>${esc(ev.meta?.name || "tool")}</b> ${t.length > 220 ? t.slice(0, 220) + "…" : t}<pre class="out">…</pre></div>`;
    case "tool_result": return null;
    case "waiting": return null;
    case "image": return `<div class="ev image"><div class="hint">Agent reviewed ${t}</div><img loading="lazy" src="${rawUrl(PV.pid, ev.text)}" data-open="${t}"></div>`;
    case "stage": return `<div class="ev stage">— ${t} stage —</div>`;
    case "approval": return `<div class="ev system">✋ Asked for approval: ${t}</div>`;
    case "error": return `<div class="ev error">${t}</div>`;
    case "done": return `<div class="ev done md"><b>🎬 Film finished</b>${md(ev.text)}</div>`;
    default: return `<div class="ev system">${t}</div>`;
  }
}

// Activity log order: newest entry on top (default) or at the bottom
function newestFirst() { try { return localStorage.getItem("feedOrder") !== "old"; } catch (_) { return true; } }
function atNewest(f) { return newestFirst() ? f.scrollTop < 40 : f.scrollHeight - f.scrollTop - f.clientHeight < 40; }
function goNewest(f) { f.scrollTop = newestFirst() ? 0 : f.scrollHeight; }

async function poll() {
  if (location.hash !== `#/films/${PV.pid}`) return;
  try {
    const d = await api(`/api/projects/${PV.pid}/events?after=${PV.after}`);
    const feed = $("#feed");
    if (!feed) return;
    const first = !PV.loaded; // on opening a film, jump to the latest entry once
    const follow = (() => { try { return localStorage.getItem("feedFollow") === "1"; } catch (_) { return false; } })();
    const nf = newestFirst();
    feed.classList.toggle("nf", nf);
    const atBottom = atNewest(feed); // "at the newest end" (top or bottom, depending on the order)
    const keepFrom = feed.scrollHeight - feed.scrollTop; // to keep the reader's place when entries are added on top
    let added = 0;
    let lastTool = nf ? $(".ev.tool", feed) : $$(".ev.tool", feed).pop();
    for (const ev of d.events) {
      PV.after = ev.id;
      if (ev.kind === "tool_result") {
        if (lastTool) $(".out", lastTool).textContent = ev.text;
        continue;
      }
      const h = eventHtml(ev);
      if (!h) continue;
      feed.insertAdjacentHTML(nf ? "afterbegin" : "beforeend", h); added++;
      if (ev.kind === "tool") lastTool = nf ? feed.firstElementChild : feed.lastElementChild;
    }
    if (nf && added && !atBottom && !first) feed.scrollTop = feed.scrollHeight - keepFrom;
    $$(".ev.tool", feed).forEach((el) => (el.onclick = () => el.classList.toggle("open")));
    $$(".ev.image img", feed).forEach((el) => (el.onclick = () => openFile(el.dataset.open)));
    if (first || (follow && atBottom && added)) goNewest(feed);
    else if (added && !atBottom) { PV.unseen = (PV.unseen || 0) + added; } // the reader is scrolled up: leave them there
    PV.loaded = true;
    const pill = $("#feed-new");
    if (pill) {
      if (atBottom && !added) PV.unseen = 0;
      pill.style.display = PV.unseen ? "" : "none";
      pill.textContent = `${nf ? "↑" : "↓"} ${PV.unseen} new`;
      pill.classList.toggle("top", nf);
    }
    const prev = PV.project;
    renderHeader(d.project);
    const L = d.live;
    // live progress (e.g. the render): newest line first when the log is newest-first, shown above the log
    const liveLines = nf ? L.lines.slice(-14).reverse() : L.lines.slice(-14);
    const liveHtml = L.running && (L.current || L.lines.length)
      ? `<div class="live"><div class="now">${L.current ? "● " + esc(L.current) : ""}</div>${esc(liveLines.join("\n"))}</div>` : "";
    $("#live-top").innerHTML = nf ? liveHtml : "";
    $("#live").innerHTML = nf ? "" : liveHtml;
    const changed = d.events.some((e) => ["tool_result", "done", "system"].includes(e.kind));
    if (changed && Date.now() - PV.lastFileRefresh > 4000 && ["files", "preview"].includes(PV.tab)) { PV.lastFileRefresh = Date.now(); refreshFiles(); }
    if (prev && prev.status !== d.project.status && PV.tab === "publish") renderTab();
  } catch (e) { /* transient */ }
  const fast = PV.project && (PV.project.running || PV.project.status === "running");
  pollTimer = setTimeout(poll, fast ? 1500 : 4000);
}

async function sendMsg() {
  const t = $("#msg").value.trim();
  if (!t) return;
  $("#msg").value = "";
  try { await api(`/api/projects/${PV.pid}/message`, { method: "POST", body: { text: t } }); } catch (e) { toast(e.message, true); }
}

function moreMenu() {
  const p = PV.project;
  modal(`<h2>${esc(p.title)}</h2>
    <p class="hint">Workspace folder on the server: <code>projects/${esc(p.slug)}</code></p>
    <div style="display:flex;flex-direction:column;gap:8px;margin-top:14px">
      <button id="m-clearlog">🧹 Clear activity log</button>
      <button id="m-reset">↺ Clear agent memory (keep files)</button>
      <button class="danger" id="m-del">🗑 Delete film (keep files on server)</button>
      <button class="danger" id="m-delall">🗑 Delete film and all its files</button></div>
    <div class="actions"><button data-close>Close</button></div>`, (m, close) => {
    $("#m-clearlog", m).onclick = (e) => act(e.target, async () => { if (!confirm("Clear this film's activity log? Memory and files are kept.")) return; await api(`/api/projects/${p.id}/events`, { method: "DELETE" }); close(); viewProject(p.id); });
    $("#m-reset", m).onclick = (e) => act(e.target, async () => { if (!confirm("The agent will forget the conversation. Files stay. Continue?")) return; await api(`/api/projects/${p.id}/reset`, { method: "POST" }); close(); viewProject(p.id); });
    const del = (files) => act(null, async () => {
      if (!confirm(files ? "Delete this film AND all its rendered files? This cannot be undone." : "Delete this film from the app?")) return;
      await api(`/api/projects/${p.id}${files ? "?files=1" : ""}`, { method: "DELETE" }); close(); location.hash = "#/";
    });
    $("#m-del", m).onclick = () => del(false);
    $("#m-delall", m).onclick = () => del(true);
  });
}

// ---------- tabs
function renderTab() {
  $$("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === PV.tab));
  const el = $("#tab");
  if (PV.tab === "files") return tabFiles(el);
  if (PV.tab === "preview") return tabPreview(el);
  if (PV.tab === "pictures") return tabPictures(el);
  if (PV.tab === "scenes") return tabScenes(el);
  if (PV.tab === "publish") return tabPublish(el);
  return tabDetails(el);
}

// ------------------------------------------------------------ Motion Graphics: the scene editor
const MS = { state: null, scenes: null, dirty: false, timer: null };
const TEMPLATE_HELP = { hook: "Opening line + big visual", quantity: "Count of icons that changes", line_chart: "A line that goes up or down", bar_compare: "2-4 bars side by side", formula: "72 ÷ 6 = 12", timeline: "3-6 dates", fact_card: "One big number with its source", list: "3-5 points", before_after: "Then vs now", closing: "Takeaway + call to action" };
async function tabScenes(el, keep) {
  clearTimeout(MS.timer);
  const pid = PV.pid;
  if (!keep || !MS.state) el.innerHTML = `<div class="spin"></div>`;
  let st;
  try { st = await api(`/api/projects/${pid}/motion`); } catch (e) { el.innerHTML = `<p class="hint warn">${esc(e.message)}</p>`; return; }
  if (PV.tab !== "scenes" || PV.pid !== pid) return;
  MS.state = st;
  if (!keep || !MS.dirty) { MS.scenes = st.plan ? JSON.parse(JSON.stringify(st.plan.scenes)) : null; MS.dirty = false; }
  const job = st.job;
  const busy = st.running || (job && /^(queued|running)$/.test(job.state));
  if (!st.plan) {
    el.innerHTML = `<div class="empty"><h3>No script yet</h3><p class="hint">${st.running ? "The AI is writing the scenes…" : "Press Start to write the script."}</p></div>`;
    if (st.running) MS.timer = setTimeout(() => PV.tab === "scenes" && tabScenes(el, true), 4000);
    return;
  }
  const themeName = (t) => (st.theme_colors[t] || {}).name || t;
  el.innerHTML = `<div class="ms-bar">
      <label>Theme <select id="ms-theme">${st.themes.map((t) => `<option value="${t}" ${t === st.plan.theme ? "selected" : ""}>${esc(themeName(t))}</option>`).join("")}</select></label>
      <button class="sm" id="ms-save" ${busy ? "disabled" : ""}>💾 Save changes</button>
      <button class="sm" id="ms-stills" ${busy ? "disabled" : ""} title="Draw a picture of every scene as it is now">🖼 Refresh previews</button>
      <button class="sm primary" id="ms-render" ${busy ? "disabled" : ""} title="Voice again if the words changed, then draw the film (unchanged scenes are reused)">🎬 Render film</button>
      <span class="hint">${st.plan.language} · ${st.plan.format === "long" ? "long video" : "Short"} · ${esc(st.plan.category || "")}${st.total ? ` · ${st.total.toFixed(1)} s` : ""}${st.voiced ? "" : " · voice not recorded for these words yet"}</span></div>
    ${job ? `<div class="ms-job ${esc(job.state)}">${job.state === "running" || job.state === "queued" ? `<div class="bar"><i style="width:${Math.round((job.progress || 0) * 100)}%"></i></div>` : ""}Render: <b>${esc(job.state)}</b> · ${esc(job.step || "")}${job.error ? ` · <span class="warn">${esc(job.error)}</span>` : ""}</div>` : ""}
    ${busy ? `<p class="hint">The film is being worked on; editing is possible again when it stops or finishes.</p>` : `<p class="hint">Edit words, numbers and templates, change the order, then <b>Save</b>. Changed words are voiced again; changed pictures only redraw their scene. Each preview shows the end of its scene.</p>`}
    <div id="ms-list"></div>`;
  drawSceneCards(el, busy);
  $("#ms-theme", el).onchange = () => { MS.theme = $("#ms-theme", el).value; MS.dirty = true; };
  const save = async () => { const body = { scenes: collectScenes(el) }; if (MS.theme) body.theme = MS.theme; const r = await api(`/api/projects/${pid}/motion`, { method: "PUT", body }); MS.dirty = false; MS.theme = null; return r; };
  $("#ms-save", el).onclick = (e) => act(e.target, async () => { await save(); await api(`/api/projects/${pid}/motion/stills`, { method: "POST" }); toast("Saved"); tabScenes(el); });
  $("#ms-stills", el).onclick = (e) => act(e.target, async () => { if (MS.dirty) await save(); await api(`/api/projects/${pid}/motion/stills`, { method: "POST" }); tabScenes(el); });
  $("#ms-render", el).onclick = (e) => act(e.target, async () => { if (MS.dirty) await save(); await api(`/api/projects/${pid}/motion/render`, { method: "POST" }); toast("Rendering in the background: you can leave this page"); tabScenes(el, true); });
  if (busy) MS.timer = setTimeout(() => PV.tab === "scenes" && PV.pid === pid && tabScenes(el, true), 3000);
}

function fieldInput(name, def, v) {
  const id = `f-${name}`;
  if (def.type === "enum") return `<label>${name}<select data-f="${name}"><option value=""></option>${def.values.map((x) => `<option ${x === v ? "selected" : ""}>${x}</option>`).join("")}</select></label>`;
  if (def.type === "icon") return `<label>${name}<select data-f="${name}"><option value=""></option>${MS.state.icons.map((x) => `<option ${x === v ? "selected" : ""}>${x}</option>`).join("")}</select></label>`;
  if (def.type === "bool") return `<label class="check"><input type="checkbox" data-f="${name}" data-t="bool" ${v ? "checked" : ""}> ${name}</label>`;
  if (def.type === "number") return `<label>${name}<input data-f="${name}" data-t="number" value="${v == null ? "" : esc(v)}"></label>`;
  if (def.type === "text" || def.type === "numtext" || def.type === "example") return `<label>${name}${def.max ? ` <span class="hint">max ${def.max}</span>` : ""}<input data-f="${name}" data-t="${def.type}" value="${v == null ? "" : esc(v === true ? "true" : v)}" ${def.max ? `maxlength="${def.max}"` : ""}></label>`;
  return `<label class="wide">${name} <span class="hint">(JSON)</span><textarea data-f="${name}" data-t="json" rows="3">${v == null ? "" : esc(JSON.stringify(v))}</textarea></label>`;
}
function drawSceneCards(el, busy) {
  const st = MS.state, list = $("#ms-list", el);
  list.innerHTML = MS.scenes.map((sc, i) => {
    const defs = st.schema[sc.template] || {};
    const still = st.stills[i];
    return `<div class="ms-card" data-i="${i}">
      <div class="ms-pic">${still ? `<img loading="lazy" src="${rawUrl(PV.pid, still)}&v=${st.stills_at}">` : '<div class="hint">no preview yet</div>'}<div class="ms-num">${i + 1}${st.durations ? ` · ${st.durations[i].toFixed(1)} s` : ""}</div></div>
      <div class="ms-body">
        <div class="ms-head"><select data-k="template" ${busy ? "disabled" : ""}>${Object.keys(st.schema).map((t) => `<option value="${t}" ${t === sc.template ? "selected" : ""}>${t} · ${TEMPLATE_HELP[t] || ""}</option>`).join("")}</select>
          <span class="grow"></span><button class="sm ghost" data-a="up" title="Move up" ${i === 0 || busy ? "disabled" : ""}>▲</button><button class="sm ghost" data-a="down" title="Move down" ${i === MS.scenes.length - 1 || busy ? "disabled" : ""}>▼</button>
          <button class="sm ghost" data-a="dup" title="Duplicate" ${busy ? "disabled" : ""}>⧉</button><button class="sm ghost" data-a="del" title="Delete" ${busy || MS.scenes.length <= 2 ? "disabled" : ""}>✕</button>
          <button class="sm" data-a="clip" title="Draw this scene as a clip to watch it" ${busy ? "disabled" : ""}>▶ Scene</button></div>
        <label class="wide">Narration <span class="hint">(subtitles)</span><textarea data-k="narration" rows="2">${esc(sc.narration || "")}</textarea></label>
        ${sc.voice != null || st.plan.language === "Hinglish" ? `<label class="wide">Voice text <span class="hint">(what the voice says, in Devanagari)</span><textarea data-k="voice" rows="2">${esc(sc.voice || "")}</textarea></label>` : ""}
        <div class="ms-fields">${Object.entries(defs).map(([k, d]) => fieldInput(k, d, (sc.data || {})[k])).join("")}</div>
        ${(sc.sources || []).length ? `<div class="hint">Sources: ${sc.sources.map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc((x.url.split("/")[2] || x.url))}</a>`).join(" · ")}</div>` : ""}
        ${(sc.flags || []).length ? `<div class="hint warn">⚑ ${sc.flags.map(esc).join(" · ")}</div>` : ""}
      </div></div>`;
  }).join("");
  $$(".ms-card", list).forEach((card) => {
    const i = +card.dataset.i;
    card.addEventListener("input", () => { MS.dirty = true; });
    $("[data-k=template]", card).onchange = (e) => { MS.scenes = collectScenes(el); MS.scenes[i].template = e.target.value; MS.dirty = true; drawSceneCards(el, busy); };
    $$("[data-a]", card).forEach((b) => (b.onclick = (e) => {
      const a = b.dataset.a;
      if (a === "clip") return act(e.target, async () => {
        if (MS.dirty) { toast("Save your changes first", true); return; }
        const r = await api(`/api/projects/${PV.pid}/motion/scene/${i}/render`, { method: "POST" });
        modal(`<h2>Scene ${i + 1}</h2><video controls autoplay style="width:100%;max-height:70vh;background:#000" src="${rawUrl(PV.pid, r.clip)}"></video><div class="hint">No sound here: the voice and music are added to the whole film.</div><div class="actions"><button data-close>Close</button></div>`);
      });
      MS.scenes = collectScenes(el);
      if (a === "up" && i > 0) [MS.scenes[i - 1], MS.scenes[i]] = [MS.scenes[i], MS.scenes[i - 1]];
      if (a === "down" && i < MS.scenes.length - 1) [MS.scenes[i + 1], MS.scenes[i]] = [MS.scenes[i], MS.scenes[i + 1]];
      if (a === "dup") MS.scenes.splice(i + 1, 0, JSON.parse(JSON.stringify(MS.scenes[i])));
      if (a === "del" && confirm(`Delete scene ${i + 1}?`)) MS.scenes.splice(i, 1);
      MS.dirty = true;
      MS.state.stills = MS.scenes.map(() => null); MS.state.durations = null; // pictures no longer match the order
      drawSceneCards(el, busy);
    }));
  });
}
function collectScenes(el) {
  const out = [];
  $$(".ms-card", el).forEach((card) => {
    const i = +card.dataset.i, base = MS.scenes[i] || {};
    const sc = { ...base, template: $("[data-k=template]", card).value, narration: $("[data-k=narration]", card).value, data: {} };
    const v = $("[data-k=voice]", card); if (v) sc.voice = v.value;
    const defs = MS.state.schema[sc.template] || {};
    $$("[data-f]", card).forEach((inp) => {
      const k = inp.dataset.f, t = inp.dataset.t;
      if (!defs[k]) return;
      let val;
      if (t === "bool") val = inp.checked || undefined;
      else if (t === "json") { const raw = inp.value.trim(); if (!raw) return; try { val = JSON.parse(raw); } catch (_) { throw new Error(`Scene ${i + 1}, ${k}: not valid JSON`); } }
      else if (t === "number") { if (inp.value.trim() === "") return; val = Number(inp.value); }
      else if (t === "numtext") { const x = inp.value.trim(); if (!x) return; val = /^-?\d+(\.\d+)?$/.test(x) ? Number(x) : x; }
      else if (t === "example") { const x = inp.value.trim(); if (!x) return; val = x === "true" ? true : x; }
      else { const x = inp.value; if (x === "") return; val = x; }
      if (val !== undefined) sc.data[k] = val;
    });
    out.push(sc);
  });
  return out;
}

async function refreshFiles() {
  try { PV.files = await api(`/api/projects/${PV.pid}/files`); } catch (e) { return; }
  if (PV.tab === "files") drawTree();
  if (PV.tab === "preview") tabPreview($("#tab"));
}

function tabFiles(el) {
  el.innerHTML = `<div class="tree" id="tree"><div class="hint" style="padding:10px">Loading…</div></div>
    <div class="drop" id="drop">⬆ Drop your own photos, voice recording or music here (or click). They go to <code>uploads/</code> and the agent is told about them.<input type="file" id="up" multiple hidden></div>
    <div class="viewer" id="viewer"></div>`;
  const drop = $("#drop"), up = $("#up");
  drop.onclick = () => up.click();
  up.onchange = () => uploadFiles(up.files);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); uploadFiles(e.dataTransfer.files); };
  refreshFiles();
  if (PV.selected) openFile(PV.selected, true);
}

async function uploadFiles(list) {
  if (!list.length) return;
  const fd = new FormData();
  [...list].forEach((f) => fd.append("files", f));
  fd.append("dir", "uploads");
  try { const r = await api(`/api/projects/${PV.pid}/upload`, { method: "POST", body: fd }); toast(`Uploaded ${r.saved.length} file(s)`); refreshFiles(); }
  catch (e) { toast(e.message, true); }
}

function drawTree() {
  const tree = $("#tree");
  if (!tree) return;
  if (!PV.files.length) { tree.innerHTML = `<div class="hint" style="padding:12px">No files yet. The agent creates them as it works.</div>`; return; }
  const groups = {};
  PV.files.forEach((f) => { const d = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "."; (groups[d] = groups[d] || []).push(f); });
  tree.innerHTML = Object.keys(groups).sort().map((d) => `<div class="dir">${esc(d === "." ? "workspace" : d)}</div>` +
    groups[d].map((f) => `<div class="f ${f.path === PV.selected ? "on" : ""}" data-p="${esc(f.path)}"><span>${esc(f.path.split("/").pop())}</span><span>${fmtSize(f.size)}</span></div>`).join("")).join("");
  $$(".f", tree).forEach((x) => (x.onclick = () => openFile(x.dataset.p)));
}

async function openFile(path, noTabSwitch) {
  if (PV.tab !== "files" && !noTabSwitch) { PV.selected = path; PV.tab = "files"; renderTab(); return; }
  PV.selected = path;
  $$("#tree .f").forEach((x) => x.classList.toggle("on", x.dataset.p === path));
  const v = $("#viewer");
  if (!v) return;
  const head = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><code>${esc(path)}</code><a class="btn sm" href="${rawUrl(PV.pid, path, true)}">⬇ Download</a></div>`;
  if (isImg(path)) v.innerHTML = head + `<img src="${rawUrl(PV.pid, path)}">`;
  else if (isVid(path)) v.innerHTML = head + `<video controls preload="metadata" playsinline src="${rawUrl(PV.pid, path)}"></video>`;
  else if (isAud(path)) v.innerHTML = head + `<audio controls src="${rawUrl(PV.pid, path)}"></audio>`;
  else if (isText(path)) {
    const blob = await api(rawUrl(PV.pid, path)).catch(() => null);
    const text = blob instanceof Blob ? await blob.text() : JSON.stringify(blob, null, 2);
    v.innerHTML = head + `<textarea class="code" id="ed" spellcheck="false">${esc(text)}</textarea>
      <div style="display:flex;gap:8px;margin-top:8px"><button class="primary sm" id="save">Save</button><button class="sm" id="tell">Save & tell the agent</button>
      ${ext(path) === "md" ? '<button class="sm ghost" id="prev">Preview</button>' : ""}</div><div id="mdprev" class="md"></div>`;
    const save = async (tell) => {
      await api(`/api/projects/${PV.pid}/file`, { method: "PUT", body: { path, content: $("#ed").value } });
      if (tell) await api(`/api/projects/${PV.pid}/message`, { method: "POST", body: { text: `I edited ${path} myself. Re-read it and use my version.` } });
      toast("Saved");
    };
    $("#save").onclick = (e) => act(e.target, () => save(false));
    $("#tell").onclick = (e) => act(e.target, () => save(true));
    if ($("#prev")) $("#prev").onclick = () => ($("#mdprev").innerHTML = md($("#ed").value));
  } else v.innerHTML = head + `<div class="hint">No preview for this file type.</div>`;
}

function tabPreview(el) {
  const p = PV.project;
  const vids = PV.files.filter((f) => isVid(f.path)).sort((a, b) => b.mtime - a.mtime);
  const stills = PV.files.filter((f) => isImg(f.path) && !f.path.startsWith("uploads/") && /still|contact|strip|review|frame|preview|out\//i.test(f.path)).sort((a, b) => b.mtime - a.mtime).slice(0, 24);
  if (!PV.files.length) { refreshFiles(); }
  const main0 = p.final_video || (vids[0] && vids[0].path);
  const bigOf = (f) => { const x = PV.files.find((y) => y.path === f); return x && x.size > (window.PV_BIG_MB || 450) * 1048576; };
  const pvName = (f) => f.replace(/\.mp4$/i, "") + ".preview.mp4";
  const hasPv = (f) => { const a = PV.files.find((y) => y.path === f), b = PV.files.find((y) => y.path === pvName(f)); return a && b && b.mtime >= a.mtime; };
  const main = main0 && bigOf(main0) && hasPv(main0) ? pvName(main0) : main0;
  const renderBar = p.kind === "motion" ? "" : `<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;flex-wrap:wrap"><button class="sm" id="r-draft" ${p.running ? "disabled" : ""}>Render 30 s draft</button><button class="sm" id="r-final" ${p.running ? "disabled" : ""}>Render final film</button><span class="hint">Renders film.json as it is now, without the agent.</span></div>`;
  const bigNote = main0 && bigOf(main0) ? (main !== main0
    ? `<div class="hint" style="margin-bottom:6px">Showing a lighter 720p copy: the full film (${(PV.files.find((y) => y.path === main0).size / 1048576).toFixed(0)} MB) is over your hosting's 500 MB limit for playing in the browser. ⬇ MP4 downloads the full-quality film.</div>`
    : `<div class="hint warn" id="pv-big" style="margin-bottom:6px">This film is ${(PV.files.find((y) => y.path === main0).size / 1048576).toFixed(0)} MB, over your hosting's 500 MB limit for playing in the browser. <span id="pv-copy">Making a lighter 720p copy…</span></div>`) : "";
  el.innerHTML = renderBar + bigNote + (main ? `<div class="viewer" style="margin:0"><video controls preload="metadata" playsinline id="pv" src="${rawUrl(p.id, main)}"></video>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px"><code>${esc(main)}</code>
      <span><button class="sm ghost" id="pv-check">🔍 Check video</button> <a class="btn sm" href="${rawUrl(p.id, main0, true)}">⬇ MP4</a> ${p.final_srt ? `<a class="btn sm" href="${rawUrl(p.id, p.final_srt, true)}">⬇ SRT</a>` : ""}</span></div></div>`
    : `<div class="empty" style="padding:30px">No video rendered yet. Drafts and the final film show up here.</div>`);
  if (vids.length > 1) el.innerHTML += `<h3 style="margin-top:18px">All renders</h3><div class="chips">${vids.map((v) => `<span class="chip" data-v="${esc(v.path)}">${esc(v.path)} · ${ago(v.mtime)}</span>`).join("")}</div>`;
  if (stills.length) el.innerHTML += `<h3 style="margin-top:18px">Review stills</h3><div class="thumbs">${stills.map((s) => fileThumb(p.id, s.path)).join("")}</div>`;
  $$("[data-v]", el).forEach((c) => (c.onclick = () => { $("#pv").dataset.path = c.dataset.v; delete $("#pv").dataset.fixing; $("#pv").src = rawUrl(p.id, c.dataset.v); }));
  if ($("#pv-big", el)) {
    const pid = p.id, src = main0;
    const poll = async (startIt) => {
      if (PV.tab !== "preview" || PV.pid !== pid) return;
      try {
        const j = startIt ? await api(`/api/projects/${pid}/preview-copy`, { method: "POST", body: { path: src } }) : (await api(`/api/projects/${pid}/preview-copy?path=${encodeURIComponent(src)}`)).job;
        if (j && j.error) { $("#pv-copy").textContent = `Could not make the copy: ${j.error}`; return; }
        if (j && j.running) { $("#pv-copy").textContent = `Making a lighter 720p copy… ${j.pct || 0}%`; setTimeout(() => poll(false), 4000); return; }
        await refreshFiles(); if (PV.tab === "preview" && PV.pid === pid) tabPreview($("#tab"));
      } catch (e) { $("#pv-copy").textContent = e.message; }
    };
    poll(true);
  }
  if ($("#pv-check")) $("#pv-check").onclick = () => showVideoCheck($("#pv"), p.id, $("#pv").dataset.path);
  if ($("#pv")) { $("#pv").dataset.path = main; $("#pv").addEventListener("error", () => fixVideo($("#pv"), p.id, $("#pv").dataset.path)); }
  const manual = (q) => (e) => act(e.target, async () => { await api(`/api/projects/${p.id}/render`, { method: "POST", body: { quality: q } }); toast("Rendering… progress shows in the Agent panel"); });
  if ($("#r-draft", el)) $("#r-draft", el).onclick = manual("draft");
  if ($("#r-final", el)) $("#r-final", el).onclick = manual("final");
  $$("[data-open]", el).forEach((b) => (b.onclick = () => openFile(b.dataset.open)));
}

async function tabPublish(el) {
  let designed = [];
  try { const fl = await api(`/api/projects/${PV.pid}/files`); designed = (Array.isArray(fl) ? fl : fl.files || []).map((f) => f.path || f).filter((f) => /^out\/thumb_\d\.png$/.test(f)).sort(); } catch (_) {}
  const p = PV.project;
  el.innerHTML = `<div class="spin"></div>`;
  const [m, settings] = await Promise.all([api(`/api/projects/${p.id}/metadata`), api("/api/settings")]);
  const yt = settings.youtube_status;
  const u = m.upload || {};
  const localDT = (iso) => { if (!iso) return ""; const d = new Date(iso); const z = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`; };
  el.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
      <div class="hint">${yt.connected ? `Connected to <b style="color:var(--text)">${esc(yt.channel || "your channel")}</b>` : `YouTube not connected. <a href="#/settings">Connect it in Settings</a>`}</div>
      <button class="primary" id="gen">✨ Generate with AI</button></div>
    <div class="seo-card" id="seo-card"><div class="hint">Checking SEO…</div></div>
    ${(m.title_options || []).length ? `<label>Title options (click to use) — best first</label><div class="title-opts">${m.title_options.map((o) => { const t = typeof o === "string" ? { title: o } : o;
      return `<button type="button" class="topt" data-title="${esc(t.title)}"><span>${esc(t.title)}</span>${t.score ? `<b class="score s${t.score >= 8 ? "hi" : t.score >= 6 ? "mid" : "lo"}">${t.score}/10</b>` : ""}${t.why ? `<small>${esc(t.why)}</small>` : ""}</button>`; }).join("")}</div>` : ""}
    <label>Title <span class="hint" id="tlen"></span></label><input id="m-title" maxlength="100" value="${esc(m.title || "")}">
    <label>Description</label><textarea id="m-desc" style="min-height:220px">${esc(m.description || "")}</textarea>
    <label>Tags (comma separated)</label><input id="m-tags" value="${esc((m.tags || []).join(", "))}">
    ${(m.chapters || []).length ? `<label>Chapters</label><pre class="live" style="max-height:none">${esc(m.chapters.map((c) => `${c.time} ${c.label}`).join("\n"))}</pre>` : ""}
    <div class="box upset"><h3 style="margin-top:0">Upload settings</h3>
    <div class="row"><div><label>Visibility</label><select id="m-priv">${[["private", "Private"], ["unlisted", "Unlisted"], ["public", "Public"]].map(([v, t]) => `<option value="${v}" ${v === u.privacy ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div><label>Schedule publish (your local time)</label><input type="datetime-local" id="m-at" value="${localDT(m.publish_at)}"></div></div>
    <div class="hint">When scheduled, the video uploads as private and YouTube makes it public at that time.</div>
    <div class="row"><div><label>Audience (required by YouTube)</label><select id="m-kids"><option value="false" ${!u.made_for_kids ? "selected" : ""}>No, it's not made for kids</option><option value="true" ${u.made_for_kids ? "selected" : ""}>Yes, it's made for kids</option></select></div>
      <div><label>Altered or synthetic content</label><select id="m-synth"><option value="false" ${!u.synthetic_media ? "selected" : ""}>No</option><option value="true" ${u.synthetic_media ? "selected" : ""}>Yes, it contains realistic altered/AI content</option></select></div></div>
    <div class="hint">Made for kids turns off comments, notifications and personalised ads. Say <b>Yes</b> to altered content if the film shows realistic AI-made people, places or events, uses AI-generated music, or clones someone else's voice. A narrator voice that isn't a real person's, photos from archives, and the app's own music don't need it. Saying Yes doesn't limit reach or earnings.</div>
    <div class="row"><div><label>Category</label><select id="m-cat">${Object.entries(META.categories).map(([k, v]) => `<option value="${k}" ${k === String(u.category_id || "27") ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <div><label>Language</label><input id="m-lang" value="${esc(m.language || "")}" placeholder="auto (from the film)"></div></div>
    <div class="row"><div><label>Playlist</label><div class="combo"><select id="m-pl"><option value="">(none)</option>${u.playlist_id ? `<option value="${esc(u.playlist_id)}" selected>${esc(u.playlist_id)}</option>` : ""}</select><button type="button" class="sm ghost" id="m-plload" title="Load your playlists">↻</button></div></div>
      <div><label>Licence</label><select id="m-lic"><option value="youtube" ${u.license !== "creativeCommon" ? "selected" : ""}>Standard YouTube licence</option><option value="creativeCommon" ${u.license === "creativeCommon" ? "selected" : ""}>Creative Commons (attribution)</option></select></div></div>
    <div class="row"><div><label>Recording date (optional)</label><input type="date" id="m-rec" value="${esc(String(u.recording_date || "").slice(0, 10))}"></div><div></div></div>
    <div class="checks">
      <label class="chk"><input type="checkbox" id="m-notify" ${u.notify_subscribers ? "checked" : ""}> Notify subscribers</label>
      <label class="chk"><input type="checkbox" id="m-embed" ${u.embeddable ? "checked" : ""}> Allow embedding on other sites</label>
      <label class="chk"><input type="checkbox" id="m-stats" ${u.public_stats ? "checked" : ""}> Show the like count publicly</label></div>
    <div class="btnrow"><button type="button" class="sm" id="m-defaults">Save these as my defaults for new films</button></div>
    <div class="hint">YouTube doesn't let apps set comments, age restriction, paid promotion or end screens; set those in YouTube Studio after the upload.</div>
    </div>
    ${m.pinned_comment || (m.hashtags || []).length ? `<div class="seo-extra">
      ${m.pinned_comment ? `<label>Pinned comment (post it yourself after upload and pin it: questions get people commenting)</label>
        <div class="copyrow"><input id="m-pin" value="${esc(m.pinned_comment)}" readonly><button type="button" class="sm" data-copy="#m-pin">Copy</button></div>` : ""}
      ${(m.hashtags || []).length ? `<div class="hint">Hashtags: ${m.hashtags.map((h) => esc(String(h).startsWith("#") ? h : "#" + h)).join(" ")} (also at the end of the description)</div>` : ""}
    </div>` : ""}
    <hr><h3 style="display:flex;justify-content:space-between;align-items:center">Thumbnail <button class="sm" id="t-design" title="The AI picks the best photos and writes short, clickable text">✨ Design 3 thumbnails</button></h3>
    ${designed.length ? `<div class="thumb-pick">${designed.map((f) => `<button class="tp ${f === m.thumbnail_path ? "on" : ""}" data-use="${esc(f)}" title="Use this one"><img src="${rawUrl(p.id, f)}?v=${Date.now()}"><span>${f === m.thumbnail_path ? "✓ Selected" : "Use this"}</span></button>`).join("")}</div>` : ""}
    ${(m.thumbnail_ideas || []).length && !designed.length ? `<div class="md" style="color:var(--muted)"><ul>${m.thumbnail_ideas.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>` : ""}
    <div style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap">
      <div style="width:240px">${m.thumbnail_path ? `<img src="${rawUrl(p.id, m.thumbnail_path)}" style="width:100%;border-radius:8px;border:1px solid var(--line)">` : `<div class="thumb">no thumbnail</div>`}</div>
      <div style="display:flex;flex-direction:column;gap:8px"><div style="display:flex;gap:6px"><input id="t-sec" type="number" step="0.1" min="0" value="3" style="width:90px"><button class="sm" id="t-grab">Grab frame at seconds</button></div>
        <button class="sm" id="t-up">⬆ Upload my own (1280×720 JPG/PNG)</button><input type="file" id="t-file" accept="image/png,image/jpeg" hidden>
        ${m.youtube_id ? `<button class="sm" id="m-thumbyt" title="Send the selected thumbnail to the video already on YouTube">⬆ Set thumbnail on YouTube</button>` : ""}
        <div class="hint">Custom thumbnails need a verified YouTube channel: verify once at <a href="https://www.youtube.com/verify" target="_blank" rel="noopener">youtube.com/verify</a>.</div></div></div>
    <hr>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button id="m-save">Save</button>
      <button class="primary" id="m-upload" ${!p.final_video || !yt.connected ? "disabled" : ""}>⬆ Upload to YouTube</button>
      ${false ? `<button id="m-shorts" title="Cut 1-2 YouTube Shorts from this film's best moments (same voice and pictures)">✂ Make Shorts</button>` : ""}
      ${(p.shorts || []).length ? `<span class="hint">Shorts: ${(p.shorts || []).map((x) => `<a href="#/films/${x}">#${x}</a>`).join(", ")}</span>` : ""}
      ${p.short_of ? `<span class="hint">Short cut from <a href="#/films/${p.short_of}">film #${p.short_of}</a></span>` : ""}
      ${!p.final_video ? '<span class="hint">Available once the film is finished.</span>' : ""}</div>
    <div id="upstat"></div>`;
  const tl = () => ($("#tlen").textContent = `${$("#m-title").value.length}/100`); tl(); $("#m-title").oninput = tl;
  $$("[data-title]", el).forEach((c) => (c.onclick = () => { $("#m-title").value = c.dataset.title; tl(); }));
  $$("[data-copy]", el).forEach((b) => (b.onclick = async () => { const i = $(b.dataset.copy); i.select(); try { await navigator.clipboard.writeText(i.value); } catch (_) { document.execCommand("copy"); } toast("Copied"); }));
  const collect = () => ({ title: $("#m-title").value, description: $("#m-desc").value,
    tags: $("#m-tags").value.split(",").map((s) => s.trim()).filter(Boolean), category_id: $("#m-cat").value,
    privacy: $("#m-priv").value, language: $("#m-lang").value, publish_at: $("#m-at").value ? new Date($("#m-at").value).toISOString().replace(/\.\d+Z$/, "Z") : "",
    ...uploadOpts() });
  const uploadOpts = () => ({ category_id: $("#m-cat").value, privacy: $("#m-priv").value, made_for_kids: $("#m-kids").value === "true", synthetic_media: $("#m-synth").value === "true",
    license: $("#m-lic").value, playlist_id: $("#m-pl").value, recording_date: $("#m-rec").value, notify_subscribers: $("#m-notify").checked,
    embeddable: $("#m-embed").checked, public_stats: $("#m-stats").checked });
  const save = () => api(`/api/projects/${p.id}/metadata`, { method: "PUT", body: collect() });
  $("#m-save").onclick = (e) => act(e.target, async () => { await save(); toast("Saved"); });
  $("#m-defaults").onclick = (e) => act(e.target, async () => { await api("/api/youtube/defaults", { method: "PUT", body: uploadOpts() }); toast("Saved as your defaults for new films"); });
  const loadPl = async (quiet) => {
    try {
      const list = await api("/api/youtube/playlists"), sel = $("#m-pl"), cur = sel.value;
      sel.innerHTML = `<option value="">(none)</option>` + list.map((x) => `<option value="${esc(x.id)}" ${x.id === cur ? "selected" : ""}>${esc(x.title)}${x.privacy && x.privacy !== "public" ? ` (${x.privacy})` : ""}</option>`).join("");
      if (cur && !list.some((x) => x.id === cur)) sel.add(new Option(cur, cur, true, true));
    } catch (err) { if (!quiet) toast(err.message); }
  };
  $("#m-plload").onclick = (e) => act(e.target, () => loadPl(false));
  if (yt.connected) loadPl(true);
  $("#m-thumbyt") && ($("#m-thumbyt").onclick = (e) => act(e.target, async () => { await save(); await api(`/api/projects/${p.id}/youtube-thumbnail`, { method: "POST" }); toast("Thumbnail set on YouTube"); tabPublish(el); }));
  $("#gen").onclick = (e) => act(e.target, async () => { await api(`/api/projects/${p.id}/metadata/generate`, { method: "POST" }); toast("Metadata generated"); tabPublish(el); });
  $("#t-grab").onclick = (e) => act(e.target, async () => { await save(); await api(`/api/projects/${p.id}/thumbnail`, { method: "POST", body: { seconds: +$("#t-sec").value } }); tabPublish(el); });
  $("#t-design").onclick = (e) => act(e.target, async () => { await save(); toast("Designing thumbnails… (about 20 s)"); await api(`/api/projects/${p.id}/thumbnails/design`, { method: "POST" }); tabPublish(el); });
  $$("[data-use]", el).forEach((b) => (b.onclick = (e) => act(b, async () => { await api(`/api/projects/${p.id}/thumbnail`, { method: "POST", body: { path: b.dataset.use } }); tabPublish(el); })));
  $("#t-up").onclick = () => $("#t-file").click();
  $("#t-file").onchange = () => act(null, async () => { await save(); const fd = new FormData(); fd.append("file", $("#t-file").files[0]); await api(`/api/projects/${p.id}/thumbnail`, { method: "POST", body: fd }); tabPublish(el); });
  if ($("#m-shorts")) $("#m-shorts").onclick = (e) => act(e.target, async () => {
    const n = prompt("How many Shorts? (1-3)", "1"); if (!n) return;
    await api(`/api/projects/${p.id}/shorts`, { method: "POST", body: { count: +n || 1 } });
    toast("Making Shorts: they appear in Films in a few minutes");
  });
  $("#m-upload").onclick = (e) => act(e.target, async () => {
    const d = collect();
    if (!d.title) throw new Error("Add a title first");
    if (!confirm(`Upload "${d.title}" to ${yt.channel || "YouTube"} as ${d.publish_at ? "scheduled for " + new Date(d.publish_at).toLocaleString() : d.privacy}?`)) return;
    await save(); await api(`/api/projects/${p.id}/youtube-upload`, { method: "POST" }); watchUpload(p.id);
  });
  if (m.upload_status && m.upload_status !== "done") watchUpload(p.id); else showUpload(m);
  showSeo(p, el);
}

async function showSeo(p, el) {
  const box = $("#seo-card");
  if (!box) return;
  let r;
  try { r = await api(`/api/projects/${p.id}/seo`); } catch (e) { box.innerHTML = `<div class="hint">SEO check failed: ${esc(e.message)}</div>`; return; }
  const cls = r.score >= 80 ? "hi" : r.score >= 55 ? "mid" : "lo";
  const pv = r.preview || {};
  box.innerHTML = `<div class="seo-head"><div class="seo-score ${cls}"><b>${r.score}</b><span>SEO</span></div>
      <div><b>${r.score >= 80 ? "Ready for YouTube search" : r.score >= 55 ? "Good, a few things to improve" : "Needs work before uploading"}</b>
      <div class="hint">Uploads are optimised automatically: anything still missing is written for you, and characters or tag lengths YouTube would reject are fixed. Language: <b>${esc(r.language)}</b>${Object.keys(pv.localizations || {}).length ? `, also titled in <b>${Object.keys(pv.localizations).join(", ")}</b>` : ""}.</div></div>
      <button class="sm primary" id="seo-fix">✨ Fix SEO automatically</button></div>
    <ul class="seo-list">${r.checks.map((c) => `<li class="${c.ok ? "ok" : "no"}"><span>${c.ok ? "✓" : "✗"}</span><div>${esc(c.msg)}${c.tip ? `<div class="hint">${esc(c.tip)}</div>` : ""}</div></li>`).join("")}</ul>
    <details class="seo-preview"><summary>Exactly what will be uploaded</summary>
      <label>Title</label><div class="pv">${esc(pv.title || "")}</div>
      <label>Description</label><pre class="pv">${esc(pv.description || "")}</pre>
      <label>Tags (${(pv.tags || []).length})</label><div class="pv">${esc((pv.tags || []).join(", "))}</div>
      ${Object.entries(pv.localizations || {}).map(([k, v]) => `<label>Title in ${esc(k)}</label><div class="pv">${esc(v.title)}</div>`).join("")}
      ${(pv.fixes || []).length ? `<div class="hint">Fixed automatically on upload: ${esc(pv.fixes.join(", "))}</div>` : ""}
    </details>`;
  $("#seo-fix").onclick = (e) => act(e.target, async () => { toast("Improving SEO… (about 20 s)"); await api(`/api/projects/${p.id}/seo/fix`, { method: "POST" }); toast("SEO improved"); tabPublish(el); });
}

function showUpload(m) {
  const box = $("#upstat");
  if (!box || !m.upload_status) return;
  box.innerHTML = `<div class="card" style="margin-top:12px;background:#17140f">
    <div style="display:flex;justify-content:space-between"><b>YouTube upload: ${esc(m.upload_status)}</b><span>${m.upload_progress || 0}%</span></div>
    <div class="progress"><i style="width:${m.upload_progress || 0}%"></i></div>
    ${m.youtube_id ? `<a href="https://youtu.be/${esc(m.youtube_id)}" target="_blank">▶ youtu.be/${esc(m.youtube_id)}</a> · <a href="https://studio.youtube.com/video/${esc(m.youtube_id)}/edit" target="_blank">Open in YouTube Studio</a>` : ""}
    ${m.upload_error ? `<div class="ev error" style="margin-top:8px">${esc(m.upload_error)}</div>` : ""}</div>`;
}

async function watchUpload(pid) {
  const m = await api(`/api/projects/${pid}/metadata`).catch(() => null);
  if (!m || PV.tab !== "publish" || PV.pid !== pid) return;
  showUpload(m);
  if (m.upload_status && !/^(done|error)/.test(m.upload_status)) setTimeout(() => watchUpload(pid), 2000);
}

// ---------- Pictures: the picture on screen for every narration line; confirm, replace (search / upload / auto)
const SB = { filter: "all", marks: {}, busy: new Set() };
async function tabPictures(el, keepScroll) {
  const pid = PV.pid;
  const y = keepScroll ? (el.querySelector(".sb-list") || {}).scrollTop : 0;
  if (!(PV.files || []).length) refreshFiles();
  if (!keepScroll) el.innerHTML = `<div class="spin"></div>`;
  let sb;
  try { sb = await api(`/api/projects/${pid}/storyboard`); } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (PV.tab !== "pictures" || PV.pid !== pid) return;
  PV.sb = sb;
  if (!sb.ready || !sb.lines.length) {
    el.innerHTML = `${sb.strategies ? sbPlanBar(sb) : ""}<div class="empty">No scenes yet. The pictures for every narration line appear here once the agent has built film.json (Scene stage).</div>${sbConfirmToggle(sb)}`;
    bindConfirmToggle(el); bindPlanBar(el, sb, pid); return;
  }
  const weakOf = (l) => !l.manual && l.score !== undefined && l.score !== null && l.score < 2;
  const none = (l) => !l.pics.some((x) => x.src || x.type === "map") || !!l.gap; // no picture, or the same one for too long
  const weak = sb.lines.filter(weakOf).length, empty = sb.lines.filter(none).length, missing = sb.lines.filter((l) => l.pics.some((x) => !x.exists)).length;
  const shown = sb.lines.filter((l) => SB.filter === "weak" ? weakOf(l) || none(l) || l.pics.some((x) => !x.exists) : SB.filter === "marked" ? SB.marks[l.id] : true);
  const marked = Object.keys(SB.marks).filter((k) => SB.marks[k]);
  const state = sb.approved ? `<span class="pill done">✓ Confirmed</span>` : sb.waiting ? `<span class="pill awaiting_approval">✋ Waiting for you</span>` : `<span class="pill idle">Not confirmed</span>`;
  el.innerHTML = `<div class="sb-head">
      <div class="grow"><b>${sb.lines.length} lines</b> ${state}
        <div class="hint">${weak ? `<span class="warn">${weak} weak match${weak > 1 ? "es" : ""}</span> · ` : sb.reviewed_at ? "AI check: all lines match · " : "Not checked by the AI yet · "}${empty ? `<span class="warn">${empty} with no picture or the same one too long</span> · ` : ""}${missing ? `<span class="warn">${missing} missing file${missing > 1 ? "s" : ""}</span> · ` : ""}Click a picture to replace it.</div></div>
      <select id="sb-filter" class="sm"><option value="all">All lines</option><option value="weak">Needs attention</option><option value="marked">Marked for the agent</option></select>
      <button class="sm" id="sb-auto" ${weak + empty ? "" : "disabled"} title="For each weak or empty line: search Commons/Openverse, let the AI pick the best match and place it">✨ Auto-fix ${weak + empty || ""} line${weak + empty === 1 ? "" : "s"}</button>
      <button class="sm" id="sb-agent" ${marked.length ? "" : "disabled"} title="Send the marked lines and your notes to the agent">🤖 Ask agent (${marked.length})</button>
      <button class="sm ghost" id="sb-ref" title="Reload (after the agent changed pictures)">↻</button>
      <button class="sm primary" id="sb-ok">${sb.approved ? "✓ Confirmed" : "✓ Confirm pictures"}</button></div>
    ${sbPlanBar(sb)}
    <div class="sb-list">${shown.map((l) => sbRow(pid, l)).join("") || `<div class="empty">Nothing here.</div>`}</div>${sbConfirmToggle(sb)}`;
  $("#sb-filter", el).value = SB.filter;
  $("#sb-ref", el).onclick = () => tabPictures(el, true);
  $("#sb-filter", el).onchange = (e) => { SB.filter = e.target.value; tabPictures(el); };
  const list = $(".sb-list", el); if (keepScroll) list.scrollTop = y;
  const lineOf = (id) => sb.lines.find((l) => l.id === id);
  $$("[data-rep]", el).forEach((b) => (b.onclick = () => { const [id, ref] = b.dataset.rep.split("|"); replaceModal(pid, lineOf(id), ref === "" ? null : ref); }));
  $$("[data-add]", el).forEach((b) => (b.onclick = () => replaceModal(pid, lineOf(b.dataset.add), null)));
  $$("[data-autoline]", el).forEach((b) => (b.onclick = (e) => act(e.target, async () => { const r = await sbAuto(pid, b.dataset.autoline); toast(`${b.dataset.autoline}: ${r.title}`); tabPictures(el, true); })));
  $$("[data-mark]", el).forEach((c) => (c.onchange = () => { const id = c.dataset.mark; SB.marks[id] = c.checked ? (SB.marks[id] || " ") : null; const n = $(`[data-note="${id}"]`, el); n.style.display = c.checked ? "" : "none"; if (c.checked) n.focus(); const k = Object.keys(SB.marks).filter((x) => SB.marks[x]).length; $("#sb-agent", el).disabled = !k; $("#sb-agent", el).textContent = `🤖 Ask agent (${k})`; }));
  $$("[data-note]", el).forEach((t) => (t.oninput = () => { SB.marks[t.dataset.note] = t.value || " "; }));
  $$("[data-view]", el).forEach((im) => (im.onclick = () => window.open(rawUrl(pid, im.dataset.view), "_blank")));
  $("#sb-auto", el).onclick = (e) => act(e.target, async () => {
    const todo = sb.lines.filter((l) => weakOf(l) || none(l));
    let ok = 0, fail = 0;
    for (const l of todo) {
      if (PV.pid !== pid) return;
      e.target.innerHTML = `<span class="spin"></span> ${ok + fail + 1}/${todo.length}`;
      try { await sbAuto(pid, l.id); ok++; } catch (err) { fail++; toast(`${l.id}: ${err.message}`, true); }
    }
    toast(`Auto-fix: ${ok} replaced${fail ? `, ${fail} failed` : ""}. Check them, then confirm.`);
    tabPictures(el, true);
  });
  $("#sb-agent", el).onclick = (e) => act(e.target, async () => {
    const notes = Object.keys(SB.marks).filter((k) => SB.marks[k]).map((k) => ({ line: k, note: String(SB.marks[k]).trim() }));
    await api(`/api/projects/${pid}/storyboard/ask-agent`, { method: "POST", body: { notes } });
    SB.marks = {}; toast("Sent to the agent"); tabPictures(el, true);
  });
  $("#sb-ok", el).onclick = (e) => act(e.target, async () => {
    if (missing && !confirm(`${missing} line(s) point to a missing file. Confirm anyway?`)) return;
    await api(`/api/projects/${pid}/storyboard/approve`, { method: "POST" });
    toast(sb.waiting ? "Pictures confirmed: the agent continues" : "Pictures confirmed"); tabPictures(el, true);
  });
  bindConfirmToggle(el); bindPlanBar(el, sb, pid);
}
function sbPlanBar(sb) {
  const j = sb.job, pl = sb.plan;
  const status = j && j.running ? `<span class="spin"></span> ${esc(j.msg)}`
    : j && j.error ? `<span class="warn">Pool failed: ${esc(j.error)}</span>`
    : pl ? `Pool: <b>${pl.pictures}</b> pictures for ${pl.subjects} subjects${pl.gaps ? ` · <span class="warn">${pl.gaps} line(s) without one</span>` : ""}` : "No whole-script pool yet";
  return `<div class="sb-plan"><label>Pictures chosen by</label><select id="sb-strat" class="sm">${Object.entries(sb.strategies || {}).map(([k, t]) => `<option value="${k}" ${k === sb.strategy ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
    <span class="hint grow">${status}</span>
    <button class="sm" id="sb-plan" ${j && j.running ? "disabled" : ""} title="Read the whole script, list its subjects and download several pictures for each (picture_plan.json, shots.md)">📚 ${pl ? "Rebuild" : "Build"} pool from whole script</button></div>`;
}
function bindPlanBar(el, sb, pid) {
  const s = $("#sb-strat", el);
  if (s) s.onchange = () => act(null, async () => { await api(`/api/projects/${pid}`, { method: "PATCH", body: { picture_strategy: s.value } }); toast(`Pictures: ${s.options[s.selectedIndex].text}`); });
  const b = $("#sb-plan", el);
  if (b) b.onclick = (e) => act(e.target, async () => { await api(`/api/projects/${pid}/picture-plan`, { method: "POST" }); toast("Building the picture pool (a few minutes)…"); tabPictures(el, true); });
  clearTimeout(SB.poll);
  if (sb.job && sb.job.running) SB.poll = setTimeout(() => { if (PV.tab === "pictures" && PV.pid === pid) tabPictures(el, true); }, 4000);
}
function sbConfirmToggle(sb) {
  return `<label class="hint sb-toggle"><input type="checkbox" id="sb-confirm" ${sb.confirm ? "checked" : ""}> Ask me to confirm the pictures before the agent renders (all films)</label>`;
}
function bindConfirmToggle(el) {
  const c = $("#sb-confirm", el);
  if (c) c.onchange = () => act(null, async () => { await api("/api/storyboard/settings", { method: "PUT", body: { confirm: c.checked } }); toast(c.checked ? "The agent will ask you to confirm pictures" : "Pictures won't need confirmation"); });
}
async function sbAuto(pid, line) { return api(`/api/projects/${pid}/storyboard/auto`, { method: "POST", body: { line } }); }
function sbRow(pid, l) {
  const sc = l.manual ? ["ok", "✓ you picked"] : l.score === 2 ? ["ok", "✓ matches"] : l.score === 1 ? ["mid", "~ generic"] : l.score === 0 ? ["bad", "✗ no match"] : ["", "not checked"];
  const pics = l.pics.filter((x) => x.src || x.type === "map");
  const mm = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const pic = (x) => {
    const tip = esc(`${x.type}${x.ref === "bg" ? " (whole scene)" : ""}: ${x.desc || x.src || ""}${x.lines > 1 ? ` · on ${x.lines} lines` : ""}`);
    if (x.type === "map") return `<div class="sb-pic map" title="${tip}"><span>🗺</span><small>${esc(x.desc)}</small></div>`;
    const media = !x.exists ? `<span class="miss">missing<br>${esc(x.src.split("/").pop())}</span>` : x.video ? `<video src="${rawUrl(pid, x.src)}#t=1" preload="metadata" muted></video><i>▶</i>` : `<img loading="lazy" src="/api/projects/${pid}/raw?path=${encodeURIComponent(x.src)}" data-view="${esc(x.src)}">`;
    return `<div class="sb-pic ${x.ref === "bg" ? "bg" : ""}" title="${tip}">${media}<button class="sm" data-rep="${esc(l.id)}|${x.ref}">Replace</button>${x.ref === "bg" ? `<em>background</em>` : x.lines > 1 ? `<em>${x.lines} lines</em>` : ""}</div>`;
  };
  return `<div class="sb-row ${sc[0] === "bad" || !pics.length ? "weak" : ""}">
    <div class="sb-txt"><div class="sb-meta"><b>${esc(l.id)}</b> <span class="hint">${mm(l.at)} · scene ${esc(l.scene)}</span> <span class="sb-score ${sc[0]}">${sc[1]}</span>${l.gap && pics.length ? ` <span class="sb-score mid" title="Viewers see the same picture for too long">⏱ ${esc(l.gap)}</span>` : ""}</div>
      <div class="sb-line">${esc(l.text)}</div>${(l.subjects || []).length ? `<div class="hint">📚 ${l.subjects.map(esc).join(" · ")}</div>` : ""}${l.why && !l.manual && l.score < 2 ? `<div class="hint">AI: ${esc(l.why)}${l.search ? ` · try “${esc(l.search)}”` : ""}</div>` : ""}
      <div class="sb-acts"><button class="sm" data-autoline="${esc(l.id)}">✨ Auto</button><button class="sm" data-add="${esc(l.id)}">＋ Add picture</button>
        <label class="hint"><input type="checkbox" data-mark="${esc(l.id)}" ${SB.marks[l.id] ? "checked" : ""}> mark for agent</label></div>
      <input class="sm" data-note="${esc(l.id)}" placeholder="What should this line show? (for the agent)" value="${esc(String(SB.marks[l.id] || "").trim())}" style="display:${SB.marks[l.id] ? "" : "none"}"></div>
    <div class="sb-pics">${pics.map(pic).join("") || `<div class="sb-pic none">no picture<button class="sm" data-add="${esc(l.id)}">＋ Add</button></div>`}</div></div>`;
}
function replaceModal(pid, l, ref) {
  const cur = ref !== null ? l.pics.find((x) => String(x.ref) === String(ref)) : null;
  const own = (PV.files || []).filter((f) => /^(images|videos|uploads)\//.test(f.path) && (isImg(f.path) || isVid(f.path))).map((f) => f.path);
  modal(`<h2>${cur ? "Replace picture" : "Add a picture"} · ${esc(l.id)}</h2>
    <div class="md" style="margin-bottom:8px">“${esc(l.text)}”</div>
    ${cur && cur.ref === "bg" ? `<div class="hint warn">This is the scene's background: it changes for every line of scene ${esc(l.scene)}. To change only this line, close and use “＋ Add picture”.</div>` : cur && cur.lines > 1 ? `<div class="hint">This picture is on screen for ${cur.lines} lines; replacing it changes all of them.</div>` : ""}
    <div class="tabs sm" id="rp-tabs"><button data-k="search" class="on">🔎 Search free pictures</button><button data-k="pool">📚 Pool</button><button data-k="upload">⬆ Upload</button><button data-k="own">📁 This film's files (${own.length})</button></div>
    <div id="rp-search"><div style="display:flex;gap:6px"><input id="rp-q" value="${esc(l.search || "")}" placeholder="What should the picture show? (English works best)"><button class="primary" id="rp-go">Search</button></div>
      <div class="hint">Wikimedia Commons and Openverse, free licences only (credits are added automatically).</div><div class="rp-grid" id="rp-res"></div></div>
    <div id="rp-pool" style="display:none"><div class="hint">Pictures downloaded from the whole script, this line's subjects first.</div><div id="rp-poolres"><div class="spin"></div></div></div>
    <div id="rp-upload" style="display:none"><input type="file" id="rp-file" accept="image/*,video/mp4,video/webm,video/quicktime"><div class="hint">Use pictures you have the rights to. Saved to images/.</div><button class="primary" id="rp-up" style="margin-top:8px">Upload & use</button></div>
    <div id="rp-own" style="display:none"><div class="rp-grid">${own.map((f) => `<button class="rp-c" data-own="${esc(f)}" title="${esc(f)}">${isImg(f) ? `<img loading="lazy" src="/api/projects/${pid}/raw?path=${encodeURIComponent(f)}">` : `<span>▶ ${esc(f.split("/").pop())}</span>`}</button>`).join("") || `<div class="hint">No pictures in this film yet.</div>`}</div></div>
    <div class="actions"><button data-close>Close</button></div>`, (m, close) => {
    const done = async (body, btn) => act(btn, async () => {
      await api(`/api/projects/${pid}/storyboard/place`, { method: "POST", body: { line: l.id, sceneIdx: l.sceneIdx, ref, ...body } });
      close(); toast(`Picture placed on ${l.id}`); refreshFiles(); tabPictures($("#tab"), true);
    });
    $$("#rp-tabs button", m).forEach((b) => (b.onclick = () => { $$("#rp-tabs button", m).forEach((x) => x.classList.toggle("on", x === b)); ["search", "pool", "upload", "own"].forEach((k) => ($(`#rp-${k}`, m).style.display = k === b.dataset.k ? "" : "none")); }));
    const go = (e) => act(e && e.target, async () => {
      const q = $("#rp-q", m).value.trim(); if (!q) { $("#rp-q", m).focus(); return; }
      const res = $("#rp-res", m); res.innerHTML = `<div class="spin"></div>`;
      const items = await api(`/api/projects/${pid}/image-search?q=${encodeURIComponent(q)}`);
      res.innerHTML = items.map((x, i) => `<button class="rp-c" data-i="${i}" title="${esc(`${x.title}\n${x.license} · ${x.author || ""}\n${x.w}×${x.h}${x.desc ? "\n" + x.desc : ""}`)}"><img loading="lazy" referrerpolicy="no-referrer" src="${esc(x.thumb)}"><small>${esc(x.source === "commons" ? "Commons" : "Openverse")} · ${esc(x.license)}</small></button>`).join("") || `<div class="hint">Nothing found. Try simpler words: a name, a place, a year.</div>`;
      $$("[data-i]", res).forEach((b) => (b.onclick = () => { const x = items[+b.dataset.i]; done({ pick: { source: x.source, id: x.id } }, b); }));
    });
    $("#rp-go", m).onclick = go;
    $("#rp-q", m).addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    if (!$("#rp-q", m).value) $("#rp-q", m).value = String(l.text).split(/\s+/).slice(0, 8).join(" ");
    else go();
    $("#rp-up", m).onclick = (e) => act(e.target, async () => {
      const f = $("#rp-file", m).files[0]; if (!f) throw new Error("Choose a file");
      const fd = new FormData(); fd.append("files", f); fd.append("dir", isVid(f.name) ? "videos" : "images");
      const up = await api(`/api/projects/${pid}/upload`, { method: "POST", body: fd });
      await done({ src: up.saved[0] });
    });
    $$("[data-own]", m).forEach((b) => (b.onclick = () => done({ src: b.dataset.own }, b)));
    api(`/api/projects/${pid}/picture-pool?line=${encodeURIComponent(l.id)}`).then((pool) => {
      const card = (f) => `<button class="rp-c" data-pool="${esc(f.file)}" title="${esc(`${f.subject}\n${f.title}\n${f.license}`)}"><img loading="lazy" src="/api/projects/${pid}/raw?path=${encodeURIComponent(f.file)}"><small>${esc(f.subject)}</small></button>`;
      $("#rp-poolres", m).innerHTML = !pool.mine.length && !pool.other.length ? `<div class="hint">No pool yet. Close this and use “📚 Build pool from whole script”.</div>`
        : `${pool.mine.length ? `<h4 style="margin:8px 0 0">This line's subjects</h4><div class="rp-grid">${pool.mine.map(card).join("")}</div>` : `<div class="hint">No pool pictures for this line's subjects.</div>`}
           ${pool.other.length ? `<h4 style="margin:12px 0 0">Rest of the film</h4><div class="rp-grid">${pool.other.map(card).join("")}</div>` : ""}`;
      $$("[data-pool]", m).forEach((b) => (b.onclick = () => done({ src: b.dataset.pool }, b)));
    }).catch(() => { $("#rp-poolres", m).innerHTML = `<div class="hint">Could not load the pool.</div>`; });
  });
}

function tabDetails(el) {
  const p = PV.project;
  el.innerHTML = `<label>Title</label><input id="d-title" value="${esc(p.title)}">
    <label>Topic & angle</label><textarea id="d-topic">${esc(p.topic || "")}</textarea>
    <label>Brief</label><textarea id="d-brief">${esc(p.brief || "")}</textarea>
    <div class="row"><div><label>Length (seconds)</label><input type="number" id="d-dur" value="${p.duration_s}"></div>
      <div><label>Video type</label><select id="d-aspect">${formatOptions(p.aspect || "16:9")}</select></div></div>
    <label>Language of the film</label><select id="d-lang">${languageOptions(p.language || "")}</select>
    <label>Look</label><select id="d-look">${Object.entries(LOOKS).map(([k, v]) => `<option value="${k}" ${k === p.look ? "selected" : ""}>${v}</option>`).join("")}</select>
    <div class="row"><div><label>AI provider</label><select id="d-prov">${providerOptions(p.provider || "")}</select></div>${combo("d-model", "Model", p.model || "", { load: true, empty: "(provider default)", ph: "exact model id" })}</div>
    <div class="hint">You can switch the AI model mid-film, e.g. a cheaper model for rendering steps. Changes to the brief apply the next time the agent starts.</div>
    <div class="row"><div><label>Final video path</label><input id="d-fv" value="${esc(p.final_video || "")}" placeholder="film/out/final.mp4"></div><div><label>Captions (SRT) path</label><input id="d-fs" value="${esc(p.final_srt || "")}"></div></div>
    <button class="primary" id="d-save" style="margin-top:16px">Save details</button>
    <div class="box" style="margin-top:22px"><h3>AI cost for this film: ${usd((p.usage || {}).cost)}</h3>
      ${usageTable((p.usage || {}).by_model)}${voiceLine(p.voice_usage, "Voice for this film")}
      <div class="hint">Estimated from token counts and the prices in Settings → AI models (OpenRouter reports the exact charge). Free tiers count as $0.</div></div>`;
  filmModelCombo("d-prov", "d-model", el);
  $("#d-save").onclick = (e) => act(e.target, async () => {
    const r = await api(`/api/projects/${p.id}`, { method: "PATCH", body: { title: $("#d-title").value, topic: $("#d-topic").value, brief: $("#d-brief").value,
      duration_s: +$("#d-dur").value, aspect: $("#d-aspect").value, language: $("#d-lang").value, look: $("#d-look").value, provider: $("#d-prov").value || null, model: $("#d-model").value || null,
      final_video: $("#d-fv").value || null, final_srt: $("#d-fs").value || null } });
    renderHeader(r); $("#p-title").textContent = r.title; toast("Saved");
  });
}

// ------------------------------------------------------------ ideas + calendar
const CAL = { y: new Date().getFullYear(), m: new Date().getMonth() };

async function viewIdeas() {
  const main = shell("ideas", `<div class="top"><div class="grow"><h1>Ideas & calendar</h1><div class="sub">Your topic pipeline: the <b>Queue</b> is what autopilot makes next, in order (drag to reorder). Cards move to the next column by themselves as their film is made, scheduled and published.</div></div>
    <button id="bs">✨ Brainstorm ideas</button><button class="primary" id="add">＋ Add idea</button></div>

    <div class="kb-bar"><input id="kb-q" class="sm" placeholder="🔎 Search ideas" style="max-width:240px"><select id="kb-ch" class="sm" style="width:auto;display:none"></select><span class="grow"></span><span class="hint" id="kb-sum"></span><button class="sm" id="kb-tidy" title="Put every card in the right column and fix the queue order">🧹 Tidy up</button></div>
    <div class="kanban" id="kb"></div><hr>
    <div class="top" style="margin-bottom:12px"><h2 class="grow" id="cal-title" style="margin:0"></h2><button class="sm" id="cp">‹</button><button class="sm" id="ct">Today</button><button class="sm" id="cn">›</button></div>
    <div class="cal" id="cal"></div>
    <div class="cal-legend hint"><span class="evt plan">🤖 autopilot plan</span><span class="evt">📅 release date</span><span class="evt up">▶ YouTube scheduled</span><span class="evt pub">✓ published / finished</span> · double-click a day to plan an idea</div><hr>
    <section class="card trends"><div class="top" style="margin:0 0 8px"><div class="grow"><h2 style="margin:0">🔥 Trending now</h2><div class="hint">What people search and read today (Google Trends, Wikipedia, YouTube) and round anniversaries this week, turned into documentary ideas for your channel.</div></div></div>
      <div class="tr-ctl"><select id="tr-geo" class="sm">${[["IN", "India"], ["US", "United States"], ["GB", "United Kingdom"], ["CA", "Canada"], ["AU", "Australia"], ["PK", "Pakistan"], ["BD", "Bangladesh"], ["NP", "Nepal"], ["AE", "UAE"], ["SG", "Singapore"], ["DE", "Germany"], ["FR", "France"], ["JP", "Japan"], ["BR", "Brazil"]].map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select>
        <select id="tr-lang" class="sm"><option value="en">Wikipedia: English</option><option value="hi">Wikipedia: Hindi</option></select>
        <input id="tr-q" class="sm" placeholder="Theme (optional): e.g. space, Indian history, geopolitics, crime">
        <button class="primary sm" id="tr-go">🔎 Find trending ideas</button></div>
      <div id="tr-out"></div></section>`);
  $("#add").onclick = () => ideaModal({});
  initTrends();
  $("#bs").onclick = () => modal(`<h2>Brainstorm ideas</h2><label>Theme or direction (optional)</label><input id="b-theme" placeholder="e.g. forgotten engineering disasters, 1920s gangsters, space race">
    <label>How many</label><select id="b-n"><option>5</option><option selected>8</option><option>12</option></select>
    <div class="actions"><button data-close>Cancel</button><button class="primary" id="b-go">Generate</button></div>`, (m, close) => {
    $("#b-go", m).onclick = (e) => act(e.target, async () => { const r = await api("/api/ideas/brainstorm", { method: "POST", body: { theme: $("#b-theme", m).value, count: +$("#b-n", m).value } }); close(); toast(`${r.length} ideas added`); drawIdeas(); });
  });
  $("#cp").onclick = () => { CAL.m--; if (CAL.m < 0) { CAL.m = 11; CAL.y--; } drawCal(); };
  $("#cn").onclick = () => { CAL.m++; if (CAL.m > 11) { CAL.m = 0; CAL.y++; } drawCal(); };
  $("#ct").onclick = () => { CAL.y = new Date().getFullYear(); CAL.m = new Date().getMonth(); drawCal(); };
  drawIdeas();
}


// ---------- trending topics → documentary ideas
async function initTrends() {
  try { const pref = JSON.parse(localStorage.getItem("trendPrefs") || "{}"); if (pref.geo) $("#tr-geo").value = pref.geo; if (pref.lang) $("#tr-lang").value = pref.lang; if (pref.q) $("#tr-q").value = pref.q; } catch (_) {}
  const run = (refresh) => act($("#tr-go"), async () => {
    const geo = $("#tr-geo").value, lang = $("#tr-lang").value, q = $("#tr-q").value.trim();
    try { localStorage.setItem("trendPrefs", JSON.stringify({ geo, lang, q })); } catch (_) {}
    $("#tr-out").innerHTML = `<div class="hint"><span class="spin"></span> Reading today's trends and asking the AI which ones make good documentaries… (20–60 s)</div>`;
    try { drawTrends(await api(`/api/trends?geo=${geo}&lang=${lang}&q=${encodeURIComponent(q)}${refresh ? "&refresh=1" : ""}`)); }
    catch (e) { $("#tr-out").innerHTML = `<div class="hint warn">${esc(e.message)}</div>`; throw e; }
  });
  $("#tr-go").onclick = () => run(false);
  $("#tr-q").addEventListener("keydown", (e) => { if (e.key === "Enter") run(false); });
  window._trRefresh = () => run(true);
  try { const c = await api("/api/trends?cached=1"); if (c && c.ideas && $("#tr-out")) drawTrends(c); } catch (_) {}
}
function drawTrends(d) {
  const out = $("#tr-out"); if (!out) return;
  const age = Math.round((Date.now() - d.at) / 60000);
  const src = { google: "Google Trends", news: "Google News", wikipedia: "Wikipedia", anniversary: "Anniversary", youtube: "YouTube", theme: "Your theme" };
  const errs = Object.entries(d.errors || {}).filter(([k]) => k !== "youtube" || !/not connected/.test(d.errors.youtube));
  out.innerHTML = `<div class="hint" style="margin:4px 0 10px">${d.ideas.length} ideas · ${d.geo}${d.theme ? ` · “${esc(d.theme)}”` : ""} · ${age < 2 ? "just now" : `${age} min ago`} <a href="#" id="tr-ref">↻ refresh</a>${errs.length ? ` · <span class="warn">couldn't read ${errs.map(([k]) => k).join(", ")}</span>` : ""}${(d.errors || {}).youtube && /not connected/.test(d.errors.youtube) ? ` · connect YouTube in Settings to include YouTube trends` : ""}</div>
    <div class="tr-grid">${d.ideas.map((i, k) => `<div class="tr-card"><div class="tr-top"><span class="tr-score s${i.score >= 8 ? "hi" : i.score >= 6 ? "mid" : "lo"}">${i.score}/10</span><span class="tr-src">${esc(src[i.source] || i.source || "")}${i.lifespan ? ` · ${esc(i.lifespan)}` : ""}</span></div>
      <b>${esc(i.title)}</b><p>${esc(i.topic || "")}</p>
      ${i.why_now ? `<div class="hint">⏰ ${esc(i.why_now)}</div>` : ""}${i.visuals ? `<div class="hint">🖼 ${esc(i.visuals)}</div>` : ""}${i.hook ? `<div class="hint">🎣 “${esc(i.hook)}”</div>` : ""}
      <div class="tr-acts"><button class="sm" data-save="${k}">＋ Save idea</button><button class="sm primary" data-film="${k}">🎞 Make film</button></div></div>`).join("")}</div>
    <details class="tr-raw" open><summary>🔥 Trending right now</summary><div class="tr-cols">
      ${[["Google News (top stories)", (d.raw.news || []).map((x) => [x.title + (x.source ? ` · ${x.source}` : ""), x.url])], ["Google Trends", (d.raw.google || []).map((x) => [x.title + (x.traffic ? ` · ${x.traffic}` : ""), x.url])], ["Wikipedia most read", (d.raw.wikipedia || []).map((x) => [`${x.title} · ${(x.views || 0).toLocaleString()}`, x.url])],
         ["Anniversaries (7 days)", (d.raw.anniversaries || []).map((x) => [`${x.date.slice(5)} · ${x.years} yrs: ${x.title}`, x.url])], ["YouTube", (d.raw.youtube || []).map((x) => [`${x.title} — ${x.channel}`, x.url])]]
        .map(([t, rows]) => `<div><h4>${t}</h4>${rows.length ? `<ol>${rows.slice(0, 25).map(([a, u]) => `<li>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(a)}</a>` : esc(a)}</li>`).join("")}</ol>` : `<div class="hint">—</div>`}</div>`).join("")}</div></details>`;
  $("#tr-ref").onclick = (e) => { e.preventDefault(); window._trRefresh && window._trRefresh(); };
  const notes = (i) => [i.topic, i.why_now && `Why now: ${i.why_now}`, i.hook && `Hook idea (write it in the film's language): ${i.hook}`, i.visuals && `Visuals: ${i.visuals}`].filter(Boolean).join("\n");
  $$("[data-save]", out).forEach((b) => (b.onclick = () => act(b, async () => { const i = d.ideas[+b.dataset.save]; await api("/api/ideas", { method: "POST", body: { title: i.title, notes: notes(i) } }); b.textContent = "✓ Saved"; b.disabled = true; drawIdeas(); })));
  $$("[data-film]", out).forEach((b) => (b.onclick = () => { const i = d.ideas[+b.dataset.film]; newFilmModal({ title: i.title, notes: notes(i) }); }));
}

let IDEAS = [];
let IDEAS_CH = "all";
async function drawIdeas() {
  IDEAS = await api("/api/ideas");
  await loadChannels();
  const kb = $("#kb");
  if (!kb) return;
  const chs = $("#kb-ch");
  if (chs && CHANNELS.length > 1) {
    chs.style.display = "";
    chs.innerHTML = `<option value="all">📺 All channels</option>${CHANNELS.map((c) => `<option value="${esc(c.id)}" ${c.id === IDEAS_CH ? "selected" : ""}>📺 ${esc(c.name)}</option>`).join("")}`;
    chs.onchange = () => { IDEAS_CH = chs.value; drawIdeas(); };
  }
  const q = ($("#kb-q") || {}).value ? $("#kb-q").value.trim().toLowerCase() : "";
  const show = (i) => (!q || `${i.title} ${i.notes || ""}`.toLowerCase().includes(q)) && (IDEAS_CH === "all" || (i.channel_id || "main") === IDEAS_CH);
  const FILM = { running: "working", awaiting_approval: "needs you", idle: "paused", stopped: "paused", error: "problem", done: "finished", new: "starting" };
  const day = (s2) => { try { return new Date(s2.replace(" ", "T")).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) + (s2.length > 10 ? " " + s2.slice(11) : ""); } catch (_) { return s2; } };
  const firstLine = (n) => String(n || "").replace(/^\s*(Topic|Notes?):\s*/i, "").split("\n").find((l) => l.trim()) || "";
  const card = (i) => `<div class="idea${i.dup_of ? " dup" : ""}" draggable="true" data-id="${i.id}">
      ${i.queue ? `<div class="qn">#${i.queue.n}${i.queue.slot ? ` · 🤖 ${esc(day(i.queue.slot))}` : ""}</div>` : ""}
      <b>${i.auto === "trends" ? '<span title="Added from today\'s trends">🔥 </span>' : ""}${i.film_type === "motion" ? (i.motion_format === "short" ? "📱 " : "🎨 ") : ""}${esc(i.title)}</b>${CHANNELS && CHANNELS.length > 1 && (i.channel_id || "main") !== "main" ? `<div class="when">📺 ${esc(chName(i.channel_id))}</div>` : ""}${i.notes ? `<p>${esc(firstLine(i.notes).slice(0, 140))}</p>` : ""}
      ${i.publish_date ? `<div class="when">📅 ${esc(i.publish_date)}</div>` : ""}
      ${i.film ? `<div class="when film">🎞 #${i.film.id} · ${esc(FILM[i.film.status] || i.film.status)}${i.film.publish_at ? ` · ▶ ${esc(new Date(i.film.publish_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}` : ""}</div>` : ""}
      ${i.dup_of ? `<div class="when warn">⚠ similar to “${esc(i.dup_of.title.slice(0, 50))}”</div>` : ""}</div>`;
  kb.innerHTML = IDEA_COLS.map(([k, t]) => {
    const items = IDEAS.filter((i) => (i.status || "idea") === k);
    const shown = items.filter(show);
    return `<div class="col" data-col="${k}"><h4>${t}<span>${items.length}</span></h4>${shown.map(card).join("") || `<div class="hint empty">${k === "idea" ? "Empty: autopilot will use trending topics. Add ideas with ＋ or save one from Trending below." : "—"}</div>`}</div>`;
  }).join("");
  const queued = IDEAS.filter((i) => ["idea", "research", ""].includes(i.status || "idea"));
  if ($("#kb-sum")) $("#kb-sum").textContent = `${queued.length} queued · ${IDEAS.filter((i) => i.status === "production").length} in production · ${IDEAS.filter((i) => i.status === "scheduled").length} ready · ${IDEAS.filter((i) => i.status === "published").length} published`;
  let dragId = null;
  $$(".idea", kb).forEach((c) => {
    c.ondragstart = (e) => { dragId = c.dataset.id; e.dataTransfer.setData("text/plain", c.dataset.id); };
    c.onclick = () => ideaModal(IDEAS.find((i) => i.id == c.dataset.id));
  });
  $$(".col", kb).forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add("over"); };
    col.ondragleave = () => col.classList.remove("over");
    col.ondrop = async (e) => {
      e.preventDefault(); col.classList.remove("over");
      const id = e.dataTransfer.getData("text/plain") || dragId, to = col.dataset.col;
      const it = IDEAS.find((i) => i.id == id); if (!it) return;
      if ((it.status || "idea") !== to) await api(`/api/ideas/${id}`, { method: "PATCH", body: { status: to } });
      // in the queue columns, the drop position sets the order
      if (["idea", "research"].includes(to)) {
        const target = e.target.closest(".idea");
        const order = queued.map((i) => String(i.id)).filter((x) => x !== String(id));
        let at = target && target.dataset.id !== String(id) ? order.indexOf(target.dataset.id) : -1;
        if (at < 0) { const inCol = queued.filter((i) => (i.status || "idea") === to).map((i) => String(i.id)).filter((x) => x !== String(id)); at = inCol.length ? order.indexOf(inCol[inCol.length - 1]) + 1 : order.length; }
        order.splice(at, 0, String(id));
        await api("/api/ideas/reorder", { method: "POST", body: { ids: order.map(Number) } });
      }
      drawIdeas();
    };
  });
  if ($("#kb-q") && !$("#kb-q").dataset.on) { $("#kb-q").dataset.on = 1; $("#kb-q").oninput = () => drawIdeas(); }
  if ($("#kb-tidy") && !$("#kb-tidy").dataset.on) { $("#kb-tidy").dataset.on = 1; $("#kb-tidy").onclick = (e) => act(e.target, async () => { const r = await api("/api/ideas/tidy", { method: "POST" }); toast(r.changes.length ? `${r.changes.length} card(s) moved to the right column` : "Everything is already in place"); drawIdeas(); }); }
  drawCal();
}

function ideaModal(i) {
  const isNew = !i.id;
  modal(`<h2>${isNew ? "New idea" : "Edit idea"}</h2>${chPicker("i-ch", i.channel_id || (IDEAS_CH !== "all" ? IDEAS_CH : "main"))}<label>Title</label><input id="i-t" value="${esc(i.title || "")}">
    <label>Notes: hook, angle, sources, visuals</label><textarea id="i-n" style="min-height:120px">${esc(i.notes || "")}</textarea>
    <div class="row"><div><label>Status</label><select id="i-s">${IDEA_COLS.map(([k, t]) => `<option value="${k}" ${k === (i.status || "idea") ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div><label>Planned release date</label><input type="date" id="i-d" value="${esc(i.publish_date || "")}"></div></div>
    <div class="row"><div><label>Film type</label><select id="i-k"><option value="">As Autopilot is set</option><option value="documentary" ${i.film_type === "documentary" ? "selected" : ""}>🎬 Documentary</option><option value="motion" ${i.film_type === "motion" && i.motion_format !== "short" ? "selected" : ""}>🎨 Motion Graphics (long)</option><option value="short" ${i.film_type === "motion" && i.motion_format === "short" ? "selected" : ""}>📱 Short</option></select></div>
      <div class="i-mo"><label>Category</label><select id="i-mc">${MOTION_CATS.map(([k, t]) => `<option value="${k}" ${k === (i.motion_category || "facts") ? "selected" : ""}>${t}</option>`).join("")}</select></div>
</div>
    <div class="actions">${!isNew ? '<button class="danger" id="i-del" style="margin-right:auto">Delete</button>' : ""}
      ${!isNew && i.project_id ? `<a class="btn" href="#/films/${i.project_id}">Open film</a>` : ""}
      ${!isNew && !i.project_id ? '<button id="i-film">🎞 Make film</button>' : ""}
      <button data-close>Cancel</button><button class="primary" id="i-save">Save</button></div>`, (m, close) => {
    const moVis = () => $$(".i-mo", m).forEach((x) => (x.style.display = ["motion", "short"].includes($("#i-k", m).value) ? "" : "none")); moVis(); $("#i-k", m).onchange = moVis;
    const body = () => ({ channel_id: $("#i-ch", m).value, title: $("#i-t", m).value, notes: $("#i-n", m).value, status: $("#i-s", m).value, publish_date: $("#i-d", m).value || null, film_type: $("#i-k", m).value === "short" ? "motion" : $("#i-k", m).value || null, motion_category: $("#i-mc", m).value, motion_format: $("#i-k", m).value === "short" ? "short" : "long" });
    $("#i-save", m).onclick = (e) => act(e.target, async () => { await api(isNew ? "/api/ideas" : `/api/ideas/${i.id}`, { method: isNew ? "POST" : "PATCH", body: body() }); close(); drawIdeas(); });
    if ($("#i-del", m)) $("#i-del", m).onclick = () => act(null, async () => { if (!confirm("Delete this idea?")) return; await api(`/api/ideas/${i.id}`, { method: "DELETE" }); close(); drawIdeas(); });
    if ($("#i-film", m)) $("#i-film", m).onclick = async () => { await api(`/api/ideas/${i.id}`, { method: "PATCH", body: body() }); close(); newFilmModal({ ...i, ...body() }); };
  });
}

async function drawCal() {
  const cal = $("#cal");
  if (!cal) return;
  const data = await api("/api/calendar");
  const first = new Date(CAL.y, CAL.m, 1);
  $("#cal-title").textContent = first.toLocaleString(undefined, { month: "long", year: "numeric" });
  const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7));
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const byDay = {};
  data.ideas.forEach((i) => (byDay[i.publish_date] = byDay[i.publish_date] || []).push({ t: "📅 " + i.title, cls: i.status === "published" ? "pub" : "", go: () => ideaModal(IDEAS.find((x) => x.id === i.id) || i) }));
  (data.planned || []).forEach((x) => (byDay[x.day] = byDay[x.day] || []).push({ t: `🤖 ${x.time} ${x.title}`, cls: "plan", go: () => { const it = x.idea_id && IDEAS.find((i) => i.id === x.idea_id); if (it) ideaModal(it); else location.hash = "#/settings/autopilot"; } }));
  (data.finished || []).forEach((x) => (byDay[x.day] = byDay[x.day] || []).push({ t: `✓ ${x.title}`, cls: "pub", go: () => { location.hash = `#/films/${x.project_id}`; } }));
  data.uploads.forEach((u) => { const k = key(new Date(u.publish_at)); (byDay[k] = byDay[k] || []).push({ t: "▶ " + u.title, cls: "up", go: () => { PV.tab = "publish"; location.hash = `#/films/${u.project_id}`; } }); });
  const today = key(new Date());
  let html = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div class="dow">${d}</div>`).join("");
  const handlers = [];
  for (let n = 0; n < 42; n++) {
    const d = new Date(start); d.setDate(start.getDate() + n);
    const k = key(d);
    html += `<div class="day ${d.getMonth() !== CAL.m ? "other" : ""} ${k === today ? "today" : ""}" data-day="${k}"><div class="n">${d.getDate()}</div>${(byDay[k] || []).map((e) => { handlers.push(e.go); return `<div class="evt ${e.cls}" data-h="${handlers.length - 1}">${esc(e.t)}</div>`; }).join("")}</div>`;
  }
  cal.innerHTML = html;
  $$("[data-h]", cal).forEach((el) => (el.onclick = (ev) => { ev.stopPropagation(); handlers[+el.dataset.h](); }));
  $$(".day", cal).forEach((el) => (el.ondblclick = () => ideaModal({ publish_date: el.dataset.day })));
}


// ------------------------------------------------------------ dropdowns with "type my own" (voices, models, languages…)
const CUSTOM = "__custom";
const LANGUAGES = ["English", "Hindi", "Hinglish (Hindi + English)", "Bengali", "Marathi", "Tamil", "Telugu", "Kannada", "Malayalam", "Gujarati", "Punjabi", "Urdu", "Odia", "Assamese",
  "Spanish", "Portuguese", "French", "German", "Italian", "Arabic", "Indonesian", "Japanese", "Korean", "Russian", "Turkish"].map((x) => ({ id: x, name: x }));
const ELEVEN_MODELS = [["eleven_multilingual_v2", "Multilingual v2", "best quality, 29 languages (recommended)"], ["eleven_v3", "Eleven v3", "most expressive, supports [audio tags]"],
  ["eleven_turbo_v2_5", "Turbo v2.5", "fast, cheaper"], ["eleven_flash_v2_5", "Flash v2.5", "fastest, cheapest"]].map(([id, name, info]) => ({ id, name, info }));
const OPENAI_TTS_MODELS = [["gpt-4o-mini-tts", "gpt-4o-mini-tts", "follows voice direction (recommended)"], ["tts-1-hd", "tts-1-hd", "high quality, no direction"], ["tts-1", "tts-1", "fast, lower quality"]].map(([id, name, info]) => ({ id, name, info }));
const timezones = () => {
  let z = []; try { z = Intl.supportedValuesOf("timeZone"); } catch (_) {}
  for (const extra of ["Asia/Kolkata", "UTC"]) if (!z.includes(extra)) z.push(extra); // browsers differ on the canonical names
  return z.sort().map((x) => ({ id: x, name: x.replace(/_/g, " "), info: x === "Asia/Kolkata" || x === "Asia/Calcutta" ? "India (IST)" : "" }));
};
const LISTS = {}; // id -> options shown in that dropdown

// markup: a <select> plus a hidden text input that holds the real value (so saving code just reads the input)
function combo(id, label, value, opts = {}) {
  return `<div class="combo-wrap"><label for="${id}-sel">${label}</label>
    <div class="combo"><select id="${id}-sel" data-combo="${id}" ${opts.empty ? `data-empty="${esc(opts.empty)}"` : ""}></select>${opts.load ? `<button type="button" class="sm ghost" data-reload="${id}" title="Reload the list">↻</button>` : ""}</div>
    <input id="${id}" class="combo-custom" value="${esc(value || "")}" placeholder="${esc(opts.ph || "Type the exact ID")}" autocomplete="off" style="display:none" ${opts.attrs || ""}>
    <div class="hint" id="${id}-info">${opts.hint || ""}</div>${opts.hint ? `<template id="${id}-hint">${opts.hint}</template>` : ""}</div>`;
}

// fill a combo; keeps the current value even if it isn't in the list
function fillCombo(id, list, state = "") {
  const sel = $(`#${id}-sel`), inp = $(`#${id}`);
  if (!sel) return;
  if (list) LISTS[id] = list;
  list = LISTS[id] || [];
  const v = inp.value.trim();
  const known = list.some((o) => o.id === v);
  const label = (o) => (o.name && o.name !== o.id ? `${o.name}  ·  ${o.id}` : o.id) + (o.info ? `  —  ${o.info}` : "");
  sel.innerHTML = (v ? "" : `<option value="">${state === "loading" ? "Loading…" : esc(sel.dataset.empty || "— choose —")}</option>`) +
    (v && !known ? `<option value="${esc(v)}">${esc(v)} (current)</option>` : "") +
    list.map((o) => `<option value="${esc(o.id)}">${esc(label(o)).slice(0, 140)}</option>`).join("") +
    (state === "loading" && v ? `<option disabled>Loading list…</option>` : "") +
    (state && state !== "loading" ? `<option disabled>${esc(state).slice(0, 120)}</option>` : "") +
    `<option value="${CUSTOM}">✎ Type my own…</option>`;
  sel.value = v;
  comboInfo(id);
}

function comboInfo(id) {
  const box = $(`#${id}-info`);
  if (!box) return;
  const o = (LISTS[id] || []).find((x) => x.id === $(`#${id}`).value);
  const base = ($(`#${id}-hint`) || {}).innerHTML || "";
  box.innerHTML = o && o.preview ? `<a href="#" data-prev="${esc(o.preview)}">▶ Preview this voice</a>${base ? " · " + base : ""}` : base;
  const a = box.querySelector("[data-prev]");
  if (a) a.onclick = (e) => { e.preventDefault(); const au = window._prevAudio || (window._prevAudio = new Audio()); au.src = a.dataset.prev; au.play(); };
}

// wire every combo inside root; loaders[id] = async () => list (or throws)
function wireCombos(root, loaders = {}) {
  $$("[data-combo]", root).forEach((sel) => {
    const id = sel.dataset.combo, inp = $(`#${id}`);
    if (!LISTS[id]) fillCombo(id, []);
    else fillCombo(id);
    sel.onchange = () => {
      if (sel.value === CUSTOM) { inp.style.display = ""; inp.focus(); inp.select(); }
      else { inp.value = sel.value; inp.style.display = "none"; }
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      comboInfo(id);
    };
    inp.onchange = () => fillCombo(id);
  });
  $$("[data-reload]", root).forEach((b) => (b.onclick = () => loadCombo(b.dataset.reload, loaders, true, b)));
}

async function loadCombo(id, loaders, fresh = false, btn = null) {
  const fn = loaders[id];
  if (!fn || !$(`#${id}-sel`)) return;
  fillCombo(id, null, "loading");
  if (btn) btn.disabled = true;
  try { fillCombo(id, await fn(fresh)); }
  catch (e) { fillCombo(id, null, `Could not load: ${e.message}`); if (fresh) toast(e.message, true); }
  finally { if (btn) btn.disabled = false; }
}

// ------------------------------------------------------------ settings
const SETTINGS_SECTIONS = [
  ["overview", "Overview", "◎"], ["channel", "Channel", "📺"], ["ai", "AI models", "🤖"], ["voice", "Narration voice", "🎙"],
  ["youtube", "YouTube", "▶"], ["channels", "Channels", "📺"], ["motion", "Motion graphics", "🎨"], ["telegram", "Telegram", "✈"], ["autopilot", "Autopilot", "🛫"], ["shorts", "Shorts", "📱"], ["research", "Research", "🔎"], ["system", "System", "⚙"],
];

// ---------- Autopilot: films on a schedule (topic → film → approvals → YouTube), its own save button
const MB = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${Math.round(b / 1048576)} MB`);
const KIND = { final: "Finished films", pictures: "Pictures and clips", voice: "Voice audio", thumbnails: "Thumbnails", preview_copy: "720p preview copies", telegram_copy: "Telegram copies", draft: "Draft renders", render_part: "Render pieces", cache: "Render caches", temp: "Temporary files", other_video: "Other videos", other: "Other film files", orphan_folders: "Folders of deleted films", test_files: "Test files" };
async function sysUse(box) {
  box.innerHTML = '<div class="spin"></div>';
  const s = await api("/api/system");
  const m = s.memory, d = s.disk;
  box.innerHTML = `<div class="kv">
      <div>This app process</div><div><b>${s.process.rss_mb} MB</b> memory (${s.process.heap_mb} MB data) · running ${s.process.uptime_min} min</div>
      <div>Held in memory</div><div>${m.films} films · ${m.messages.toLocaleString()} agent messages (${MB(m.message_chars)}) · ${m.events.toLocaleString()} log lines (${MB(m.event_chars)})</div>
      <div>Disk (data folder)</div><div><b>${MB(d.total)}</b></div></div>
    <table class="tbl" style="margin-top:10px"><tr><th>What</th><th>Size</th><th>Can be cleaned</th></tr>
      ${Object.entries(d.by_kind).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(KIND[k] || k)}</td><td>${MB(v)}</td><td>${d.cleanable.by_kind[k] ? `<label><input type="checkbox" data-ck="${k}" checked> ${MB(d.cleanable.by_kind[k])}</label>` : ""}</td></tr>`).join("")}
    </table>
    <p class="hint">${Object.keys(d.cleanable.by_kind).map((k) => `<b>${esc(KIND[k] || k)}</b>: ${esc(d.cleanable.what[k] || "")}`).join(" · ")}</p>
    ${d.cleanable.bytes ? `<button id="sys-clean" class="danger">🧹 Delete the ticked files (${MB(d.cleanable.bytes)})</button>` : '<p class="hint">Nothing to clean.</p>'}
    <h4 style="margin-top:14px">Biggest films</h4><table class="tbl">${d.films.slice(0, 8).map((f) => `<tr><td>${f.id ? `<a href="#/films/${f.id}">#${f.id}</a>` : ""} ${esc(f.title)}</td><td>${esc(f.status)}</td><td>${MB(f.bytes)}</td></tr>`).join("")}</table>
    <h4 style="margin-top:14px">Background work</h4><ul class="hint">${s.background.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  if ($("#sys-clean")) $("#sys-clean").onclick = (e) => act(e.target, async () => {
    const kinds = $$("[data-ck]", box).filter((c) => c.checked).map((c) => c.dataset.ck);
    if (!kinds.length || !confirm(`Delete these files for good?\n${kinds.map((k) => KIND[k] || k).join(", ")}\n\nFinished films, pictures and voices are not touched.`)) return;
    const r = await api("/api/system/clean", { method: "POST", body: { kinds } });
    toast(`Deleted ${r.files} files, ${MB(r.bytes)} freed`);
    sysUse(box);
  });
}
let AP_CH = "main", SH_CH = "main";
async function autopilotPane(box) {
  let st;
  await loadChannels();
  if (!(CHANNELS || []).some((c) => c.id === AP_CH && (c.main || c.makes.documentary || c.makes.motion))) AP_CH = "main";
  try { st = await api(`/api/autopilot${chq(AP_CH)}`); } catch (e) { box.innerHTML = `<p class="hint warn">${esc(e.message)} (restart the app after updating)</p>`; return; }
  const s = st.settings, D = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const field = (id, label, value, opts = {}) => `<div><label for="${id}">${label}</label><input id="${id}" ${opts.type ? `type="${opts.type}"` : ""} value="${esc(value == null ? "" : value)}" placeholder="${esc(opts.ph || "")}" autocomplete="off"></div>`;
  const dot = $('.snav a[data-sec="autopilot"] .sdot'); if (dot) dot.className = `sdot ${s.enabled ? "ok" : "todo"}`;
  const apChans = (CHANNELS || []).filter((c) => c.main || c.makes.documentary || c.makes.motion);
  box.innerHTML = `${apChans.length > 1 ? `<div class="ch-tabs">${apChans.map((c) => `<button class="sm ${c.id === AP_CH ? "primary" : ""}" data-apch="${esc(c.id)}">📺 ${esc(c.name)}</button>`).join("")}</div>` : ""}
    <h2>Autopilot${apChans.length > 1 ? ` · ${esc(chName(AP_CH))}` : ""} ${s.enabled ? '<span class="pill done">ON</span>' : '<span class="pill idle">OFF</span>'}</h2>
    <p class="hint">Makes films by itself: at the times below it picks a topic (your saved ideas first, then today's trends), makes the film, answers the agent's approval questions, and uploads the finished film to YouTube. Telegram keeps you posted, and you can step in at any time. It also restarts a film that stopped on an error (up to ${s.resumes} times).</p>
    ${st.next && s.enabled ? `<p>Next film: <b>${esc(st.next.slot)}</b> (${esc(st.tz)})</p>` : ""}
    ${st.queue ? `<div class="box ap-queue"><h3>📋 Topic queue: what autopilot makes next</h3><ol>${st.queue.rows.map((r) => `<li>${r.slot ? `<b>${esc(r.slot.slice(5))}</b> · ` : ""}${r.idea ? `${esc(r.idea.title)}` : r.trend ? '<i class="hint">a trending topic, chosen at that time</i>' : '<i class="warn">nothing: add ideas</i>'}</li>`).join("") || "<li class='hint'>(empty)</li>"}</ol>
      <div class="hint">${esc(st.queue.note)} The queue is the <b>Idea</b> and <b>Research</b> columns on the <a href="#/ideas">Ideas</a> board, oldest first; ideas in other columns are skipped.</div></div>` : ""}${st.last_error ? `<p class="hint warn">⚠️ ${esc(st.last_error.message)}</p>` : ""}
    <div class="btnrow"><button class="${s.enabled ? "" : "primary"}" id="ap-tog">${s.enabled ? "⏸ Turn off" : "▶ Turn on"}</button><button id="ap-run">🎬 Make one now</button></div>
    <label>Days</label><div class="ap-days">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label class="check"><input type="checkbox" value="${d}" ${s.days.includes(d) ? "checked" : ""}> ${D[d]}</label>`).join("")}</div>
    <div class="row">${field("ap-times", "Times (24 h, comma separated)", s.times.join(", "), { ph: "10:00, 18:00" })}${field("ap-per", "Films per day", s.per_day, { type: "number" })}${field("ap-tz", "Time zone", s.tz || st.tz, { ph: "Asia/Kolkata" })}</div>
    <div class="row"><div><label for="ap-src">Topics from</label><select id="ap-src"><option value="both">My saved ideas first, then trends</option><option value="ideas">Only my saved ideas</option><option value="trends">Only today's trends</option></select></div>
      ${field("ap-theme", "Theme for trends (optional)", s.theme, { ph: "e.g. Indian history, space, AI" })}
      <div><label for="ap-kind">Film type</label><select id="ap-kind"><option value="documentary">Documentaries</option><option value="motion">Motion Graphics long videos</option><option value="alternate">Take turns: documentary, then Motion Graphics</option></select>
        <div class="ap-mo"><label for="ap-mcat" style="margin-top:8px">Motion Graphics category</label><select id="ap-mcat">${MOTION_CATS.filter(([k]) => k !== "news").map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></div>
        <div class="hint">An idea can set its own type (Ideas → edit idea). News films always wait for your approval. Shorts have their own schedule: <a href="#/settings/shorts">Settings → Shorts</a>.</div></div>
      <div><label for="ap-fmt">Documentary format</label><select id="ap-fmt"><option value="480">Documentary · 8 min</option><option value="600">Documentary · 10 min</option><option value="300">Documentary · 5 min</option></select></div></div>
    <div class="row"><div><label for="ap-apr">Approvals</label><select id="ap-apr"><option value="auto">Approve everything automatically, after an AI quality check</option><option value="story">I approve the story (by itself after the hours below)</option></select><div class="hint">The AI check reads each step (script, beats, pictures) and sends the agent back to fix real problems, such as the wrong language, missing parts or wrong facts, up to 2 times. Films you start yourself always wait for you.</div></div>
      ${field("ap-wait", "Approve the story by itself after (hours)", s.story_wait_h, { type: "number" })}
      <div><label for="ap-up">Upload to YouTube when finished</label><select id="ap-up"><option value="schedule">Yes, scheduled: goes public at the time below (one film a day)</option><option value="private">Yes, as private (I publish it)</option><option value="unlisted">Yes, unlisted</option><option value="public">Yes, public</option><option value="off">No, I upload myself</option></select><label for="ap-ptime" style="margin-top:8px">Publish time (scheduled)</label><input id="ap-ptime" type="time" style="max-width:130px"></div></div>
    <div class="btnrow"><button class="primary" id="ap-save">Save autopilot</button></div>
    <h3>Recent autopilot films</h3>${st.runs.map((r) => `<div><a href="#/films/${r.pid}">#${r.pid} ${esc(r.title)}</a> <span class="pill ${esc(r.status)}">${esc(r.status)}</span> <span class="hint">${r.kind === "motion" ? "🎨 " : ""}${esc(r.why === "manual" ? "Make one now" : r.why)}</span></div>`).join("") || '<p class="hint">None yet.</p>'}
    <p class="hint" style="margin-top:14px">📱 Also in Telegram: the bot's <b>Studio</b> menu button opens this app inside Telegram (needs your https address), and /autopilot shows the status.</p>`;
  $("#ap-src").value = s.source; $("#ap-apr").value = s.approve; $("#ap-up").value = s.upload; $("#ap-ptime").value = s.publish_time || "18:30";
  $("#ap-kind").value = s.film_type || "documentary"; $("#ap-mcat").value = s.motion_category || "facts";
  const moVis = () => { $(".ap-mo").style.display = $("#ap-kind").value === "documentary" ? "none" : ""; }; moVis(); $("#ap-kind").onchange = moVis;
  $("#ap-fmt").value = String(s.duration_s); if (!$("#ap-fmt").value) $("#ap-fmt").value = "480";
  const body = () => { return { days: $$(".ap-days input").filter((c) => c.checked).map((c) => +c.value), times: $("#ap-times").value, per_day: +$("#ap-per").value, tz: $("#ap-tz").value.trim(),
    source: $("#ap-src").value, theme: $("#ap-theme").value.trim(), duration_s: +$("#ap-fmt").value, aspect: "16:9", approve: $("#ap-apr").value, story_wait_h: +$("#ap-wait").value, upload: $("#ap-up").value, publish_time: $("#ap-ptime").value || "18:30",
    film_type: $("#ap-kind").value, motion_category: $("#ap-mcat").value }; };
  $$("[data-apch]", box).forEach((b) => (b.onclick = () => { AP_CH = b.dataset.apch; autopilotPane(box); }));
  $("#ap-save").onclick = (e) => act(e.target, async () => { await api(`/api/autopilot${chq(AP_CH)}`, { method: "PUT", body: body() }); toast("Autopilot saved"); autopilotPane(box); });
  $("#ap-tog").onclick = (e) => act(e.target, async () => { await api(`/api/autopilot${chq(AP_CH)}`, { method: "PUT", body: { ...body(), enabled: !s.enabled } }); toast(s.enabled ? "Autopilot off" : "Autopilot on"); autopilotPane(box); });
  $("#ap-run").onclick = (e) => act(e.target, async () => { const p = await api(`/api/autopilot/run${chq(AP_CH)}`, { method: "POST" }); toast(`Autopilot started #${p.id}`); location.hash = `#/films/${p.id}`; });
}

// Settings → Channels: every YouTube channel with its niche, what it makes, language, look, voice, alerts and login
async function channelsPane(box) {
  const list = await loadChannels(true);
  const MK = [["documentary", "🎬 Documentaries"], ["motion", "🎨 Long Motion Graphics"], ["shorts", "📱 Shorts"]];
  box.innerHTML = `<h2>Channels</h2>
    <p class="hint">Each channel has its own niche, ideas queue, autopilot schedule (Settings → Autopilot / Shorts, pick the channel at the top), language, look, narration voice, Telegram alerts and YouTube login. Films and ideas belong to one channel. The same Telegram bot is used for all of them; messages say which channel.</p>
    ${list.map((c) => `<div class="box ch-card">
      <div class="ch-head"><h3>📺 ${esc(c.name)}${c.main ? ' <span class="hint">(main)</span>' : ""}</h3>
        <span>${c.youtube.connected ? `<span class="pill done">YouTube: ${esc(c.youtube.channel || "connected")}</span>` : '<span class="pill stopped">YouTube not connected</span>'}</span></div>
      <div class="hint">${esc(c.niche || (c.main ? "Your existing channel (name, language and style come from Settings → Channel)." : "No niche written yet."))}</div>
      <div class="hint">Makes: ${MK.filter(([k]) => c.makes[k]).map(([, t]) => t).join(" · ") || "nothing"} · ${esc(c.language || "channel language")} · ${c.films} film${c.films === 1 ? "" : "s"} · ${c.ideas} idea${c.ideas === 1 ? "" : "s"} waiting</div>
      <div class="hint">🔥 Trending topics: ${c.autofill && c.autofill.enabled ? `on: keeps at least ${c.autofill.keep} ideas in each queue, topped up from today's trends every few hours` : "off (edit the channel to turn it on)"}</div>
      <div class="btnrow"><button class="sm" data-ched="${esc(c.id)}">✎ Edit</button>
        ${c.main ? "" : c.youtube.connected ? `<button class="sm" data-chdis="${esc(c.id)}">Disconnect YouTube</button>` : `<button class="sm primary" data-chcon="${esc(c.id)}">Connect YouTube</button>`}
        ${c.main || c.makes.documentary || c.makes.motion ? `<a class="btn sm" href="#/settings/autopilot" data-chap="${esc(c.id)}">🛫 Films autopilot</a>` : ""}${c.main || c.makes.shorts ? `<a class="btn sm" href="#/settings/shorts" data-chsh="${esc(c.id)}">📱 Shorts schedule</a>` : ""}
        <a class="btn sm" href="#/?channel=${esc(c.id)}">Films</a><button class="sm" data-chfill="${esc(c.id)}" title="Add trending topics in this channel's niche to its queue now">🔥 Fill queue now</button>
        ${c.main ? "" : `<button class="sm danger" data-chdel="${esc(c.id)}">Remove</button>`}</div></div>`).join("")}
    <div class="btnrow"><button class="primary" id="ch-add">＋ Add a channel</button></div>`;
  $("#ch-add", box).onclick = () => channelModal(null, box);
  $$("[data-ched]", box).forEach((b) => (b.onclick = () => channelModal(list.find((c) => c.id === b.dataset.ched), box)));
  $$("[data-chcon]", box).forEach((b) => (b.onclick = (e) => act(e.target, async () => { const r = await api(`/api/youtube/connect?account=${encodeURIComponent(b.dataset.chcon)}`); location.href = r.url; })));
  $$("[data-chdis]", box).forEach((b) => (b.onclick = (e) => act(e.target, async () => { if (!confirm("Disconnect this channel's YouTube?")) return; await api("/api/youtube/disconnect", { method: "POST", body: { account: b.dataset.chdis } }); channelsPane(box); })));
  $$("[data-chap]", box).forEach((a) => (a.onclick = () => { AP_CH = a.dataset.chap; }));
  $$("[data-chfill]", box).forEach((b) => (b.onclick = (e) => act(e.target, async () => {
    e.target.innerHTML = '<span class="spin"></span> Reading trends…';
    const r = await api(`/api/channels/${encodeURIComponent(b.dataset.chfill)}/fill`, { method: "POST" });
    const errs = r.lines.filter((x) => x.error).map((x) => x.error);
    toast(r.added ? `Added ${r.added} trending idea${r.added > 1 ? "s" : ""} to the queue` : errs.length ? errs[0] : "The queue already has enough ideas", !r.added && errs.length);
    channelsPane(box);
  })));
  $$("[data-chsh]", box).forEach((a) => (a.onclick = () => { SH_CH = a.dataset.chsh; }));
  $$("[data-chdel]", box).forEach((b) => (b.onclick = (e) => act(e.target, async () => {
    const c = list.find((x) => x.id === b.dataset.chdel);
    if (!confirm(`Remove the channel "${c.name}"? Its ${c.films} film(s) and ${c.ideas} idea(s) move to the main channel (nothing is deleted), and its YouTube login is forgotten.`)) return;
    await api(`/api/channels/${encodeURIComponent(c.id)}`, { method: "DELETE" }); toast("Channel removed"); channelsPane(box);
  })));
}
async function channelModal(c, box) {
  const isNew = !c;
  c = c || { name: "", niche: "", makes: { documentary: false, motion: true, shorts: true }, language: "Hinglish", theme: "", brand: null, voice: null, alerts: "important" };
  let ms = { themes: [], theme_colors: {} };
  try { ms = await api("/api/motion/settings"); } catch (_) {}
  const br = c.brand || {}, base = ms.theme_colors.classic || {};
  const COLS = [["y", "Main colour"], ["ink", "Text / dark"], ["paper", "Light background"], ["red", "Bad / warning"], ["good", "Good"], ["mint", "Soft accent"]];
  const v = c.voice || {};
  modal(`<h2>${isNew ? "Add a channel" : `Edit ${esc(c.name)}`}</h2>
    ${c.main ? `<p class="hint">The main channel's name, language and style are in Settings → Channel. Here you set what it makes, its look, voice and alerts.</p>` : `<label>Name</label><input id="c-name" value="${esc(c.name)}" placeholder="Paisa Explained">
    <label>Niche (what the channel is about)</label><textarea id="c-niche" placeholder="Everyday money and the Indian economy explained with real calculations; concepts only, no investment advice">${esc(c.niche || "")}</textarea><div class="hint">The AI uses this to pick topics when the channel's ideas run out, and to write titles and descriptions.</div>`}
    <label>Makes</label><div class="ap-days">${[["documentary", "🎬 Documentaries"], ["motion", "🎨 Long Motion Graphics"], ["shorts", "📱 Shorts"]].map(([k, t]) => `<label class="check"><input type="checkbox" data-mk="${k}" ${c.makes[k] ? "checked" : ""}> ${t}</label>`).join("")}</div>
    <div class="row">${c.main ? "" : `<div><label>Video language</label><select id="c-lang">${["Hinglish", "Hindi", "English"].map((l) => `<option ${l === c.language ? "selected" : ""}>${l}</option>`).join("")}</select></div>`}
      <div><label>Motion Graphics theme</label><select id="c-theme"><option value="">Vary between films</option>${Object.keys(ms.theme_colors || {}).map((t) => `<option value="${t}" ${t === c.theme ? "selected" : ""}>${esc((ms.theme_colors[t] || {}).name || t)}</option>`).join("")}<option value="channel" ${c.theme === "channel" ? "selected" : ""}>This channel's colours</option></select></div>
      <div><label>Telegram alerts</label><select id="c-alerts"><option value="important">Important only</option><option value="all">Everything</option><option value="off">Off (approvals still come)</option></select></div></div>
    <div class="box" style="margin-top:12px"><label class="check"><input type="checkbox" id="c-fill" ${(c.autofill || { enabled: isNew }).enabled ? "checked" : ""}> 🔥 Keep the ideas queue filled with trending topics in this niche</label>
      <div class="row" style="align-items:end"><div><label for="c-keep">At least this many ideas in each queue</label><input id="c-keep" type="number" min="1" max="30" value="${esc((c.autofill || {}).keep || 6)}"></div>
      <div class="hint">Every few hours, when fewer ideas wait, the AI reads today's Google Trends, Google News and Wikipedia and adds the topics that fit the niche (marked 🔥 in Ideas). You can edit, reorder or delete them.</div></div></div>
    <label class="check" style="margin-top:10px"><input type="checkbox" id="c-brand-on" ${c.brand ? "checked" : ""}> Own colours for this channel</label>
    <div class="mo-colors">${COLS.map(([k, t]) => `<label><input type="color" data-cc="${k}" value="${esc(br[k] || base[k] || "#888888")}"> ${t}</label>`).join("")}</div>
    <label style="margin-top:10px">Narration voice</label>
    <div class="row"><div><select id="c-vprov"><option value="">Same as Settings → Narration voice</option><option value="aiawaaz">AI Awaaz</option><option value="elevenlabs">ElevenLabs</option><option value="openai">OpenAI</option><option value="edge">Edge (free)</option></select></div>
      <div><select id="c-voice"><option value="">(choose the provider first)</option></select></div></div>
    ${isNew || c.main ? "" : `<label>Description footer (optional)</label><textarea id="c-footer" placeholder="Links and a line about the channel, added to every description">${esc(c.footer || "")}</textarea>`}
    <div class="actions"><button data-close>Cancel</button><button class="primary" id="c-save">${isNew ? "Add channel" : "Save"}</button></div>`, (m, close) => {
    $("#c-alerts", m).value = c.alerts || "important";
    $("#c-vprov", m).value = v.provider || "";
    const loadVoices = async () => {
      const prov = $("#c-vprov", m).value, sel = $("#c-voice", m);
      if (!prov) { sel.innerHTML = '<option value="">(the default voice)</option>'; return; }
      sel.innerHTML = '<option value="">loading voices…</option>';
      try {
        const r = await api(`/api/tts/voices/${prov}`);
        const vs = (r.voices || []).filter((x) => x.access !== "locked");
        sel.innerHTML = vs.map((x) => `<option value="${esc(x.id)}" ${x.id === v.voice ? "selected" : ""}>${esc(x.name || x.id)}${x.language ? ` · ${esc(x.language)}` : ""}</option>`).join("") || '<option value="">no voices found</option>';
      } catch (e) { sel.innerHTML = `<option value="">${esc(e.message).slice(0, 80)}</option>`; }
    };
    loadVoices(); $("#c-vprov", m).onchange = loadVoices;
    $("#c-save", m).onclick = (e) => act(e.target, async () => {
      const body = { makes: Object.fromEntries($$("[data-mk]", m).map((i) => [i.dataset.mk, i.checked])), theme: $("#c-theme", m).value, alerts: $("#c-alerts", m).value,
        brand: $("#c-brand-on", m).checked ? Object.fromEntries($$("[data-cc]", m).map((i) => [i.dataset.cc, i.value])) : null,
        voice: $("#c-vprov", m).value ? { provider: $("#c-vprov", m).value, voice: $("#c-voice", m).value } : null,
        autofill: { enabled: $("#c-fill", m).checked, keep: +$("#c-keep", m).value || 6 } };
      if (!c.main) Object.assign(body, { name: $("#c-name", m).value, niche: $("#c-niche", m).value, language: $("#c-lang", m).value });
      if ($("#c-footer", m)) body.footer = $("#c-footer", m).value;
      if (!Object.values(body.makes).some(Boolean)) throw new Error("Tick at least one thing the channel makes");
      if (isNew) await api("/api/channels", { method: "POST", body }); else await api(`/api/channels/${encodeURIComponent(c.id)}`, { method: "PUT", body });
      close(); toast(isNew ? "Channel added: connect its YouTube, then set its schedule" : "Saved"); await loadChannels(true); channelsPane(box);
    });
  });
}

// Settings → Shorts: Motion Graphics Shorts on their own schedule (separate from the documentary Autopilot)
async function shortsPane(box) {
  let st, ms = { themes: [], theme_colors: {} };
  await loadChannels();
  if (!(CHANNELS || []).some((c) => c.id === SH_CH && (c.main || c.makes.shorts))) SH_CH = "main";
  try { st = await api(`/api/shorts-autopilot${chq(SH_CH)}`); ms = await api(`/api/motion/settings${chq(SH_CH)}`); } catch (e) { box.innerHTML = `<p class="hint warn">${esc(e.message)} (restart the app after updating)</p>`; return; }
  const s = st.settings, D = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const field = (id, label, value, opts = {}) => `<div><label for="${id}">${label}</label><input id="${id}" ${opts.type ? `type="${opts.type}"` : ""} value="${esc(value == null ? "" : value)}" placeholder="${esc(opts.ph || "")}" autocomplete="off">${opts.hint ? `<div class="hint">${opts.hint}</div>` : ""}</div>`;
  const dot = $('.snav a[data-sec="shorts"] .sdot'); if (dot) dot.className = `sdot ${s.enabled ? "ok" : "todo"}`;
  const shChans = (CHANNELS || []).filter((c) => c.main || c.makes.shorts);
  box.innerHTML = `${shChans.length > 1 ? `<div class="ch-tabs">${shChans.map((c) => `<button class="sm ${c.id === SH_CH ? "primary" : ""}" data-shch="${esc(c.id)}">📺 ${esc(c.name)}</button>`).join("")}</div>` : ""}
    <h2>Shorts${shChans.length > 1 ? ` · ${esc(chName(SH_CH))}` : ""} ${s.enabled ? '<span class="pill done">AUTO ON</span>' : '<span class="pill idle">AUTO OFF</span>'}</h2>
    <p class="hint">YouTube Shorts are 9:16 Motion Graphics explainers (30-55 s), made on their own schedule with their own topics and publish time, separate from documentaries. Make one by hand any time from <a href="#/?tab=shorts">Films → Shorts</a>. Colours, default language and the YouTube channel for Motion Graphics are in <a href="#/settings/motion">Motion graphics</a>.</p>
    ${st.next && s.enabled ? `<p>Next Short: <b>${esc(st.next.slot)}</b> (${esc(st.tz)})</p>` : ""}
    <div class="box ap-queue"><h3>📋 Shorts queue</h3><ol>${st.queue.rows.map((r) => `<li>${r.slot ? `<b>${esc(r.slot.slice(5))}</b> · ` : ""}${r.idea ? esc(r.idea.title) : r.trend ? `<i class="hint">${s.source === "trends" ? "a trending topic, chosen at that time" : "a new topic in your niche, picked by the AI at that time"}</i>` : '<i class="warn">nothing: add Short ideas</i>'}</li>`).join("") || "<li class='hint'>(empty)</li>"}</ol>
      <div class="hint">${esc(st.queue.note)} Short ideas are ideas with the type <b>📱 Short</b> (Ideas → edit idea).</div></div>${st.last_error ? `<p class="hint warn">⚠️ ${esc(st.last_error.message)}</p>` : ""}
    <div class="btnrow"><button class="${s.enabled ? "" : "primary"}" id="sh-tog">${s.enabled ? "⏸ Turn off" : "▶ Turn on"}</button><button id="sh-run">📱 Make one now</button></div>
    <label>Days</label><div class="sh-days ap-days">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label class="check"><input type="checkbox" value="${d}" ${s.days.includes(d) ? "checked" : ""}> ${D[d]}</label>`).join("")}</div>
    <div class="box"><h3>How many Shorts a day</h3>
      <div class="row"><div><label for="sh-n">Shorts per day</label><select id="sh-n">${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}">${n}</option>`).join("")}</select><div class="hint">Filling in the times below for you; you can change them.</div></div>
        ${field("sh-times", "Make a Short at (24 h, comma separated)", s.times.join(", "), { ph: "08:00, 12:00, 16:00", hint: "One Short is made at each time. Keep them at least 1 hour apart (making one takes a few minutes, a render is one at a time)." })}
        ${field("sh-ptimes", "Publish on YouTube at (when scheduled)", (s.publish_times && s.publish_times.length ? s.publish_times : [s.publish_time || "12:30"]).join(", "), { ph: "11:00, 15:00, 19:00", hint: "Each Short goes out at the next free time (at least 2 hours after it is ready). Give as many times as Shorts per day." })}</div>
      <div class="hint" id="sh-sum"></div></div>
    <div class="row">${field("sh-tz", "Time zone", s.tz || st.tz, { ph: "Asia/Kolkata" })}</div>
    <div class="row"><div><label for="sh-src">Topics from</label><select id="sh-src"><option value="both">My Short ideas first, then trends</option><option value="ideas">Only my Short ideas</option><option value="trends">Only today's trends</option></select></div>
      ${field("sh-theme", "Theme for trends (optional)", s.theme, { ph: "e.g. money, science facts" })}
      <div><label for="sh-cat">Category</label><select id="sh-cat">${MOTION_CATS.filter(([k]) => k !== "news").map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select><div class="hint">News Shorts are made only by hand (they always need your approval).</div></div></div>
    <div class="row"><div><label for="sh-len">Length</label><select id="sh-len"><option value="0">Auto: as long as the topic needs (25-55 s)</option><option value="30">Always 30 s</option><option value="40">Always 40 s</option><option value="50">Always 50 s</option></select></div>
      <div><label for="sh-lang">Language</label><select id="sh-lang"><option value="">Motion graphics default (${esc(ms.language || "Hinglish")})</option>${["Hinglish", "Hindi", "English"].map((l) => `<option>${l}</option>`).join("")}</select></div>
      <div><label for="sh-look">Theme</label><select id="sh-look"><option value="">Motion graphics default / vary</option>${(ms.themes || []).map((t) => `<option value="${t}">${esc((ms.theme_colors[t] || {}).name || (t === "channel" ? "Channel colours" : t))}</option>`).join("")}</select></div></div>
    <div class="row"><div><label for="sh-apr">Approvals</label><select id="sh-apr"><option value="auto">Approve automatically, after an AI check of the script</option><option value="script">I approve the script (by itself after the hours below)</option></select></div>
      ${field("sh-wait", "Approve the script by itself after (hours)", s.wait_h, { type: "number" })}
      <div><label for="sh-up">Upload to YouTube when finished</label><select id="sh-up"><option value="schedule">Yes, scheduled at the publish times above</option><option value="private">Yes, as private</option><option value="unlisted">Yes, unlisted</option><option value="public">Yes, public</option><option value="off">No, I upload myself</option></select>
<div class="hint">Shorts have their own publish times (above), separate from the documentaries' evenings.</div></div></div>
    <div class="btnrow"><button class="primary" id="sh-save">Save Shorts settings</button></div>
    <h3>Scheduled on YouTube</h3>${(st.scheduled || []).map((x) => `<div><a href="#/films/${x.pid}">#${x.pid} ${esc(x.title || "")}</a> <span class="hint">goes public ${esc(new Date(x.at).toLocaleString())}${x.uploaded ? "" : " (uploading)"}</span></div>`).join("") || '<p class="hint">Nothing scheduled yet.</p>'}
    <h3>Recent Shorts by autopilot</h3>${st.runs.map((r) => `<div><a href="#/films/${r.pid}">#${r.pid} ${esc(r.title)}</a> <span class="pill ${esc(r.status)}">${esc(r.status)}</span> <span class="hint">${esc(r.why === "manual" ? "Make one now" : r.why)}</span></div>`).join("") || '<p class="hint">None yet.</p>'}`;
  $("#sh-src").value = s.source; $("#sh-cat").value = s.category; $("#sh-len").value = !s.duration_s ? "0" : String(s.duration_s <= 34 ? 30 : s.duration_s >= 46 ? 50 : 40); $("#sh-lang").value = s.language || "";
  $("#sh-look").value = s.look || ""; $("#sh-apr").value = s.approve; $("#sh-up").value = s.upload;
  $("#sh-n").value = String(Math.min(6, Math.max(1, s.times.length)));
  const PRESET = { 1: [["09:00"], ["12:30"]], 2: [["08:00", "14:00"], ["11:00", "18:00"]], 3: [["07:00", "11:00", "15:00"], ["10:00", "14:00", "19:00"]], 4: [["06:00", "10:00", "14:00", "17:00"], ["09:00", "13:00", "17:00", "20:00"]], 5: [["06:00", "09:00", "12:00", "15:00", "18:00"], ["09:00", "12:00", "15:00", "18:00", "21:00"]], 6: [["05:00", "08:00", "11:00", "14:00", "17:00", "20:00"], ["08:00", "11:00", "14:00", "17:00", "20:00", "22:00"]] };
  const list = (id) => $(id).value.split(/[ ,]+/).filter((x) => /^\d{1,2}:\d{2}$/.test(x));
  const sum = () => { const mk = list("#sh-times"), pb = list("#sh-ptimes"); $("#sh-sum").innerHTML = `<b>${mk.length} Short${mk.length === 1 ? "" : "s"} a day</b>: made at ${esc(mk.join(", ") || "—")}${$("#sh-up").value === "schedule" ? `, published at ${esc(pb.join(", ") || "—")}` : ""}.${$("#sh-up").value === "schedule" && pb.length < mk.length ? ' <span class="warn">Fewer publish times than Shorts: the extra ones go out on the next days.</span>' : ""}`; };
  $("#sh-n").onchange = () => { const [mk, pb] = PRESET[+$("#sh-n").value]; $("#sh-times").value = mk.join(", "); $("#sh-ptimes").value = pb.join(", "); sum(); };
  ["#sh-times", "#sh-ptimes", "#sh-up"].forEach((id) => ($(id).oninput = $(id).onchange = sum)); sum();
  const body = () => ({ days: $$(".sh-days input", box).filter((c) => c.checked).map((c) => +c.value), times: $("#sh-times").value, publish_times: $("#sh-ptimes").value, tz: $("#sh-tz").value.trim(),
    source: $("#sh-src").value, theme: $("#sh-theme").value.trim(), category: $("#sh-cat").value, duration_s: +$("#sh-len").value, language: $("#sh-lang").value, look: $("#sh-look").value,
    approve: $("#sh-apr").value, wait_h: +$("#sh-wait").value, upload: $("#sh-up").value });
  $$("[data-shch]", box).forEach((b) => (b.onclick = () => { SH_CH = b.dataset.shch; shortsPane(box); }));
  $("#sh-save").onclick = (e) => act(e.target, async () => { await api(`/api/shorts-autopilot${chq(SH_CH)}`, { method: "PUT", body: body() }); toast("Shorts settings saved"); shortsPane(box); });
  $("#sh-tog").onclick = (e) => act(e.target, async () => { await api(`/api/shorts-autopilot${chq(SH_CH)}`, { method: "PUT", body: { ...body(), enabled: !s.enabled } }); toast(s.enabled ? "Shorts autopilot off" : "Shorts autopilot on"); shortsPane(box); });
  $("#sh-run").onclick = (e) => act(e.target, async () => { const p = await api(`/api/shorts-autopilot/run${chq(SH_CH)}`, { method: "POST" }); toast(`Short #${p.id} started`); location.hash = `#/films/${p.id}`; });
}

// Settings → Motion graphics: default language and theme, your channel's colours, a separate YouTube channel
async function motionPane(box) {
  let ms;
  try { ms = await api("/api/motion/settings"); } catch (e) { box.innerHTML = `<p class="hint warn">${esc(e.message)} (restart the app after updating)</p>`; return; }
  const br = ms.brand || {}, base = ms.theme_colors.classic || {};
  const COLS = [["y", "Main colour (backgrounds, highlights)"], ["ink", "Text / dark"], ["paper", "Light background"], ["red", "Warning / bad"], ["good", "Good / green"], ["mint", "Soft accent"]];
  box.innerHTML = `<h2>Motion graphics</h2>
    <p class="hint">Animated explainers (the <b>＋ Motion Graphics</b> button on Films). The language below is only for the videos: script, voice, on-screen text and subtitles. The app, logs and Telegram messages stay in English.</p>
    <div class="row"><div><label for="mo-lang">Video language (default)</label><select id="mo-lang">${(ms.languages || ["Hinglish", "Hindi", "English"]).map((l) => `<option ${l === ms.language ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div><label for="mo-theme">Theme (default)</label><select id="mo-theme"><option value="">Vary between films</option>${ms.themes.map((t) => `<option value="${t}" ${t === ms.theme ? "selected" : ""}>${esc((ms.theme_colors[t] || {}).name || (t === "channel" ? "Channel colours" : t))}</option>`).join("")}</select></div></div>
    <div class="box" style="margin-top:14px"><h3>Channel colours</h3><p class="hint" style="margin-top:0">Your channel's own look, used as the theme <b>Channel colours</b>.</p>
      <label class="check"><input type="checkbox" id="mo-brand-on" ${ms.brand ? "checked" : ""}> Use my own colours</label>
      <div class="mo-colors">${COLS.map(([k, t]) => `<label><input type="color" data-c="${k}" value="${esc(br[k] || base[k] || "#888888")}"> ${t}</label>`).join("")}</div></div>
    <div class="btnrow"><button class="primary" id="mo-save">Save</button></div>
    <div class="box" style="margin-top:14px"><h3>YouTube channel for Motion Graphics films</h3>
      <p class="hint" style="margin-top:0">Optional. Connect a second channel and Motion Graphics films are uploaded there; documentaries stay on your main channel. Not connected: they go to the main channel. It uses the same Google OAuth client as the YouTube section.</p>
      ${ms.youtube.connected ? `<span class="pill done">connected</span> <b>${esc(ms.youtube.channel || "")}</b> <button class="sm danger" id="mo-ydis" style="margin-left:8px">Disconnect</button><div class="hint">Older setup: better add it as a channel in <a href="#/settings/channels">Settings → Channels</a>.</div>` : `<div class="hint">Add your other channels (money, facts, …) in <a href="#/settings/channels">Settings → Channels</a>: each gets its own YouTube login, ideas, schedule, look and voice.</div>`}</div>`;
  $("#mo-save").onclick = (e) => act(e.target, async () => {
    const brand = $("#mo-brand-on").checked ? Object.fromEntries($$("[data-c]", box).map((i) => [i.dataset.c, i.value])) : null;
    await api("/api/motion/settings", { method: "PUT", body: { language: $("#mo-lang").value, theme: $("#mo-theme").value, brand } });
    toast("Motion graphics settings saved"); motionPane(box);
  });
  if ($("#mo-ycon")) $("#mo-ycon").onclick = (e) => act(e.target, async () => { const r = await api("/api/youtube/connect?account=motion"); location.href = r.url; });
  if ($("#mo-ydis")) $("#mo-ydis").onclick = (e) => act(e.target, async () => { if (!confirm("Disconnect the Motion Graphics channel?")) return; await api("/api/youtube/disconnect", { method: "POST", body: { account: "motion" } }); motionPane(box); });
}

async function viewSettings(section = "overview") {
  if (!SETTINGS_SECTIONS.some(([k]) => k === section)) section = "overview";
  const main = shell("settings", `<div class="top"><div class="grow"><h1>Settings</h1><div class="sub">Keys are stored on your server and only the last 4 characters are ever shown again.</div></div></div><div id="body"><div class="spin"></div></div>`);
  const s = await api("/api/settings");
  // the browser loads new pages from disk right away, but the server keeps old code until it restarts
  const stale = !("llm_priority" in s) || (s.system || {}).restart_needed;
  if (stale) $(".top .grow", main).insertAdjacentHTML("beforeend", `<div class="restart-warn">⚠️ The app was updated, but the server is still running the old version, so some settings (like the AI priority list) won't save. <b>Restart the app</b>: close the Documentary Studio window and run <code>run_app.bat</code> again. On the server: cPanel → Setup Node.js App → Restart.</div>`);
  const prov = s.providers || {}, def = s.default_llm || {}, tts = s.tts || {}, ch = s.channel || {}, yt = s.youtube || {}, se = s.search || {}, tg = s.telegram || {};
  if (def.provider && def.model && !(prov[def.provider] || {}).model) (prov[def.provider] = prov[def.provider] || {}).model = def.model; // older default model -> provider card
  for (const [k, v] of Object.entries(META.providers)) if (v.default_model && !(prov[k] || {}).model) (prov[k] = prov[k] || {}).model = v.default_model;
  const prioList = s.llm_priority || [];
  // full row order as you left it (ticked and unticked); fall back to "ticked first" if it doesn't agree with the priority list
  let order = (s.llm_order || []).filter((k) => META.providers[k]);
  order = [...order, ...Object.keys(META.providers).filter((k) => !order.includes(k))];
  if (JSON.stringify(order.filter((k) => prioList.includes(k))) !== JSON.stringify(prioList.filter((k) => META.providers[k])))
    order = [...prioList.filter((k) => META.providers[k]), ...order.filter((k) => !prioList.includes(k))];
  const prioRows = order.map((k) => [k, META.providers[k]]);
  const sys = s.system || {}, dbs = sys.database || {};
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const ytStatus = s.youtube_status;
  if (location.hash.includes("yt=connected")) toast("YouTube channel connected");

  // ---- status of each area (for the overview and the menu dots)
  const has = (v) => !!(v && String(v).length);
  const aiUsable = prioList.filter((k) => META.providers[k] && (k === "custom" ? has((prov[k] || {}).base_url) : META.providers[k].no_key || has((prov[k] || {}).api_key)) && has((prov[k] || {}).model));
  const aiReady = aiUsable.length > 0;
  const vp = tts.provider || "none";
  const voiceReady = vp === "manual" || (vp === "openai" && (has(tts.openai_key) || has((prov.openai || {}).api_key))) ||
    (vp === "elevenlabs" && has(tts.elevenlabs_key) && has(tts.elevenlabs_voice)) || (vp === "aiawaaz" && has(tts.aiawaaz_key)) || vp === "edge";
  const status = {
    channel: has(ch.name) ? ["ok", ch.name] : ["todo", "Add your channel name and style"],
    ai: aiReady ? ["ok", aiUsable.map((k) => META.providers[k].label).join(" → ") + (aiUsable.length > 1 ? " (auto-switch)" : "")] : ["need", "Required: add a key, choose a model and tick the provider in the priority list"],
    voice: voiceReady ? ["ok", META.tts_providers[vp].split(" (")[0] + ((tts.backups || []).filter((x) => x !== vp).length ? ` → ${(tts.backups || []).filter((x) => x !== vp).map((x) => (META.tts_providers[x] || x).split(" (")[0]).join(" → ")}` : "")] : vp === "none" ? ["todo", "No voice: films are silent (fine for testing)"] : ["need", "Voice chosen but key/voice missing"],
    youtube: ytStatus.connected ? ["ok", `Connected: ${ytStatus.channel || "your channel"}`] : ["todo", "Not connected (needed only for auto-upload)"],
    telegram: tg.enabled && has(tg.bot_token) ? ["ok", "Enabled"] : ["todo", "Optional: control from your phone"],
    autopilot: ["todo", "Optional: make films on a schedule"],
    motion: ["ok", "Hinglish by default · themes · optional second YouTube channel"],
    channels: ["ok", "Your YouTube channels, each with its own niche, queue, schedule, look and voice"],
    shorts: ["todo", "Optional: make Shorts on their own schedule"],
    research: ["ok", `${has(se.brave_key) ? "Brave Search" : "Wikipedia"} · video: Commons, Internet Archive, NASA${has(se.pexels_key) ? " + Pexels" : ""}${has(se.pixabay_key) ? " + Pixabay" : ""} · photos: Commons, Openverse${has(se.unsplash_key) ? ", Unsplash" : ""}${has(se.pexels_key) ? ", Pexels" : ""}${has(se.pixabay_key) ? ", Pixabay" : ""}, NASA`],
    system: dbs.backend === "mongodb" && dbs.ok ? ["ok", `MongoDB (${dbs.db})`] : dbs.error ? ["need", `Database problem: ${dbs.error}`] : ["ok", "Local files"],
  };
  const dot = (k) => (status[k] ? `<i class="sdot ${status[k][0]}"></i>` : "");

  const field = (id, label, value, opts = {}) => `<div><label for="${id}">${label}</label><input id="${id}" ${opts.type ? `type="${opts.type}"` : ""} value="${esc(value || "")}" placeholder="${esc(opts.ph || "")}" autocomplete="off">${opts.hint ? `<div class="hint">${opts.hint}</div>` : ""}</div>`;
  const voiceTile = (k, title, desc) => `<label class="tile ${vp === k ? "on" : ""}"><input type="radio" name="t-prov" value="${k}" ${vp === k ? "checked" : ""}><b>${title}</b><span>${desc}</span></label>`;

  $("#body").innerHTML = `<div class="settings">
    <nav class="snav">${SETTINGS_SECTIONS.map(([k, t, ic]) => `<a href="#/settings/${k}" data-sec="${k}" class="${k === section ? "on" : ""}"><span>${ic}</span>${t}${dot(k)}</a>`).join("")}</nav>
    <div class="spanes">

    <section class="spane" data-pane="overview">
      <h2>Setup checklist</h2><p class="hint">What's ready and what still needs doing. Click a row to open it.</p>
      <div class="checklist">${SETTINGS_SECTIONS.filter(([k]) => k !== "overview").map(([k, t, ic]) => `<a class="crow" href="#/settings/${k}"><span class="cic">${ic}</span><b>${t}</b><span class="cst ${status[k][0]}">${status[k][0] === "ok" ? "✓" : status[k][0] === "need" ? "!" : "○"} ${esc(status[k][1])}</span></a>`).join("")}</div>
      <p class="hint" style="margin-top:14px">Minimum to make films: <b>AI models</b>. Recommended: <b>Narration voice</b> and <b>Channel</b>. For publishing: <b>YouTube</b>.</p>
    </section>

    <section class="spane" data-pane="channel">
      <h2>Channel</h2><p class="hint">Paste your channel link and press <b>Read my channel</b>. The app reads your channel's name, About text and recent videos, and fills in everything below; the agent and the YouTube metadata writer follow it.</p>
      <div class="row" style="align-items:end">${field("c-url", "Channel link", ch.url || "", { ph: "https://www.youtube.com/@yourchannel" })}<div style="flex:0 0 auto"><button class="primary" id="c-read">Read my channel</button></div></div>
      <div class="hint" id="c-status">${ch.analyzed_at ? `Filled in from your channel on ${esc(new Date(ch.analyzed_at).toLocaleString())}.${(ch.recent_titles || []).length ? ` Read ${ch.recent_titles.length} recent videos.` : ""}` : ""}</div>
      <details class="chdetails" ${ch.url ? "" : "open"}><summary>Details (filled in automatically; you can still edit them)</summary>
      <div class="row">${field("c-name", "Channel name", ch.name)}${combo("c-lang", "Language of your videos", ch.language || "English", { ph: "e.g. Bhojpuri" })}</div>
      <label for="c-style">Style, audience and tone</label><textarea id="c-style" placeholder="e.g. Calm, authoritative narration. History mysteries for adults 25-45. No sensationalism; always cite sources.">${esc(ch.style || "")}</textarea>
      <div class="row">${field("c-email", "Contact email (shown on the Privacy & Terms pages)", ch.contact_email || "", { ph: "you@example.com" })}<div class="hint" style="align-self:end">Public pages: <a href="/privacy" target="_blank">/privacy</a> · <a href="/terms" target="_blank">/terms</a></div></div>
      <label for="c-footer">Description footer (added to every video description)</label><textarea id="c-footer" placeholder="Subscribe for more… · Music: … · Business: …">${esc(ch.footer || "")}</textarea>
      </details>
    </section>

    <section class="spane" data-pane="ai">
      <h2>AI models</h2><p class="hint">The agent needs a model with tool calling. Strong models (Claude Sonnet/Opus, top GPT or Gemini) make much better films.</p>
      <div class="box"><h3>Provider priority</h3>
        <p class="hint" style="margin-top:0"><b>Tick ✓</b> the providers to use, and put them in order with ▲ ▼. Ticked providers are used in this order. If one fails (rate limit, daily quota, no credit, outage, bad key), the next one takes over automatically and the film carries on. A provider that hit a limit is paused for a while, then tried again.</p>
        <div class="restart-warn" id="prio-none" style="display:none">No provider is ticked, so films can't run. Tick at least one (✓ = in use).</div>
        <div id="prio">${prioRows.map(([k, v]) => { const c = prov[k] || {}; const ready = has(c.api_key) || (k === "custom" ? has(c.base_url) : !!v.no_key); const st = (s.llm_status || {})[k];
          return `<div class="prio-row" data-k="${k}"><label class="prio-on"><input type="checkbox" data-prio="${k}" ${prioList.includes(k) ? "checked" : ""}><span class="prio-n"></span></label>
          <div class="prio-main"><b>${esc(v.label)}</b> <span class="hint prio-model" data-for="${k}"></span>
            ${ready ? "" : '<span class="tag warn">no key</span>'}${st ? `<span class="tag warn" title="${esc(st.reason)}">paused ${st.minutes_left} min</span>` : ""}</div>
          <button type="button" class="sm ghost" data-up="${k}" title="Move up">▲</button><button type="button" class="sm ghost" data-down="${k}" title="Move down">▼</button></div>`; }).join("")}</div>
        <div class="hint">Set each provider's model under Provider keys below. A film can still be pinned to one provider (film → Details); the list above is then its backup.</div></div>
      <div class="box" style="margin-top:16px"><h3>Usage & cost</h3>
        ${(() => { const ms = (s.usage || {}).months || {}; const keys = Object.keys(ms).sort().reverse(); const cur = new Date().toISOString().slice(0, 7);
          const m = ms[cur]; const prev = keys.find((k) => k < cur);
          const td = (s.usage || {}).today || {};
          return `<div class="usage-sum"><div><b>${toks(totalToks(td))}</b><span>Tokens today · ${td.calls || 0} calls · ${usd(td.cost)}</span></div><div><b>${usd((m || {}).cost)}</b><span>This month</span></div><div><b>${toks(totalToks(m || {}))}</b><span>Tokens this month</span></div><div><b>${(m || {}).calls || 0}</b><span>AI calls</span></div>${prev ? `<div><b>${usd(ms[prev].cost)}</b><span>${prev}</span></div>` : ""}</div>
            ${usageTable((m || {}).by_model)}${voiceLine((m || {}).voice, "Voice this month")}${voiceLine(td.voice, "Voice today")}`; })()}
        <details class="prices"><summary>Prices used for the estimate</summary>
          <p class="hint">US$ per 1 million tokens. Leave empty to use the built-in estimate. Check your provider's pricing page and correct anything that changed.</p>
          <table class="usage"><tr><th>Model</th><th>Input</th><th>Output</th><th>Cached input</th><th></th></tr>
          ${((s.usage || {}).prices || []).map((x) => { const own = (s.llm_prices || {})[x.model] || {}; const pr = x.price || [];
            return `<tr><td>${esc(x.model)}<div class="hint">${esc((META.providers[x.provider] || {}).label || x.provider)}</div></td>
              <td><input class="price" data-price="${esc(x.model)}" data-f="in" value="${esc(own.in ?? "")}" placeholder="${pr.length ? pr[0] : "?"}"></td>
              <td><input class="price" data-price="${esc(x.model)}" data-f="out" value="${esc(own.out ?? "")}" placeholder="${pr.length ? pr[1] : "?"}"></td>
              <td><input class="price" data-price="${esc(x.model)}" data-f="cache" value="${esc(own.cache ?? "")}" placeholder="${pr.length ? pr[2] : "?"}"></td>
              <td class="hint">${x.source === "yours" ? "your price" : x.source ? esc(x.source) : '<span style="color:#e8955c">no price — enter one</span>'}</td></tr>`; }).join("") || `<tr><td colspan="5" class="hint">Set a model for a provider first.</td></tr>`}</table>
        </details></div>
      <h3 style="margin-top:20px">Provider keys</h3>
      ${Object.entries(META.providers).map(([k, v]) => { const c = prov[k] || {}; const ready = has(c.api_key) || (k === "custom" ? has(c.base_url) : !!v.no_key); return `<details class="prov" ${k === prioList[0] ? "open" : ""}>
        <summary><span>${esc(v.label)}</span>${prioList.includes(k) ? `<span class="tag">#${prioList.indexOf(k) + 1}</span>` : ""}${has(c.api_key) ? '<span class="ok">● key saved</span>' : ready ? '<span class="ok">● no key needed</span>' : '<span class="hint">not set</span>'}</summary>${v.note ? `<div class="hint" style="margin:8px 0 0">${esc(v.note)}</div>` : ""}
        <div class="row">${field(`p-${k}-key`, "API key", c.api_key, { type: "password", ph: v.no_key ? "(optional)" : "paste key" }).replace("<input", `<input data-p="${k}" data-f="api_key"`)}${combo(`p-${k}-model`, "Model", c.model, { load: true, ph: v.model_hint, attrs: `data-p="${k}" data-f="model"` })}</div>
        ${combo(`p-${k}-backup`, "Backup model (used when the model above is busy)", c.backup_model || "", { load: true, ph: k === "gemini" ? "empty = another Flash model automatically" : "optional", attrs: `data-p="${k}" data-f="backup_model"` })}
        ${field(`p-${k}-url`, "Base URL (change only for proxies or self-hosted)", c.base_url, { ph: v.base_url }).replace("<input", `<input data-p="${k}" data-f="base_url"`)}
        <button class="sm" data-test="${k}" style="margin-top:10px">Test connection</button></details>`; }).join("")}
    </section>

    <section class="spane" data-pane="voice">
      <h2>Narration voice</h2><p class="hint">Who reads the narration. Captions always use the script text.</p>
      <div class="tiles">
        ${voiceTile("aiawaaz", "AI Awaaz", "Indian voices · Hindi + 20 languages")}
        ${voiceTile("elevenlabs", "ElevenLabs", "Very natural English voices")}
        ${voiceTile("openai", "OpenAI TTS", "Good voices with style direction")}
        ${voiceTile("edge", "Microsoft Edge", "Free · no key · Hindi & English")}
        ${voiceTile("manual", "Upload", "Any app or your own recording")}
        ${voiceTile("none", "None", "Silent drafts for testing")}
      </div>
      <div class="vopt" data-v="aiawaaz">
        <p class="hint">In app.aiawaaz.io open <b>Connect your AI tool</b> and create an API key. The app talks to AI Awaaz directly; you don't need Claude Desktop.</p>
        <div class="row">${field("t-akey", "API key", tts.aiawaaz_key, { type: "password", ph: "paste key" })}${combo("t-avoice", "Voice", tts.aiawaaz_voice, { load: true, ph: "voice ID or name", hint: "Loaded from your AI Awaaz account once the key is saved." })}</div>
        <div class="row">${field("t-aopts", "Extra options (JSON, optional)", tts.aiawaaz_options, { ph: '{"speed": 0.95}' })}<div><label>&nbsp;</label><label class="check"><input type="checkbox" id="t-aenh" ${tts.aiawaaz_enhance ? "checked" : ""}> Add emotions and pauses (V3 voices)</label></div></div>
        <details class="relaybox" ${tts.aiawaaz_relay_url ? "open" : ""}><summary><b>Relay</b> (only if this server can't reach AI Awaaz, e.g. on shared hosting)</summary>
          <p class="hint">Sends AI Awaaz requests through your own free Cloudflare Worker. Setup: copy the relay script below, then at <b>dash.cloudflare.com</b> → Workers &amp; Pages → Create → Hello World → Deploy → Edit code → paste it → Deploy. In the worker's Settings → Variables and Secrets add a <b>Secret</b> named <code>RELAY_KEY</code> with the relay key below. Paste the worker address here and save. Leave the address empty to connect directly.</p>
          <div class="row">${field("t-arelay", "Relay address", tts.aiawaaz_relay_url, { ph: "https://aiawaaz-relay.yourname.workers.dev" })}${field("t-arkey", "Relay key", tts.aiawaaz_relay_key, { type: "password", ph: "press Generate" })}</div>
          <div class="btnrow"><button class="sm" id="t-argen">Generate relay key</button><button class="sm" id="t-arscript">Copy relay script</button></div>
        </details>
        <div class="aplan" id="t-aplan"></div>
        <div class="btnrow"><button class="sm" id="t-avoices">Voice details (text)</button><button class="sm" id="t-aacct">Plan & characters left</button></div>
        <pre class="live" id="t-aout" style="display:none;max-height:320px"></pre>
      </div>
      <div class="vopt" data-v="elevenlabs">
        <div class="row">${field("t-ekey", "API key", tts.elevenlabs_key, { type: "password" })}${combo("t-evoice", "Voice", tts.elevenlabs_voice, { load: true, ph: "voice ID", hint: "Your ElevenLabs voices, including cloned and library voices you added." })}</div>
        <div class="row">${combo("t-emodel", "Model", tts.elevenlabs_model || "eleven_multilingual_v2")}<div></div></div>
      </div>
      <div class="vopt" data-v="openai">
        <div class="row">${field("t-okey", "API key", tts.openai_key, { type: "password", hint: "Leave blank to use the OpenAI key from AI models." })}${combo("t-ovoice", "Voice", tts.openai_voice || "onyx")}</div>
        <div class="row">${combo("t-omodel", "Model", tts.openai_model || "gpt-4o-mini-tts")}${field("t-oinst", "Voice direction (optional)", tts.openai_instructions, { ph: "Deep, measured documentary narrator. Slow, with suspense." })}</div>
      </div>
      <div class="vopt" data-v="edge">
        <p class="hint">Microsoft's neural voices, the ones the Edge browser reads aloud with. Free and no key needed. It is an unofficial service, so it works best as a backup voice.</p>
        <div class="row">${combo("t-edvoice", "Voice", tts.edge_voice || "", { load: true, ph: "e.g. hi-IN-MadhurNeural" })}${field("t-edrate", "Speed (optional)", tts.edge_rate || "", { ph: "+0%  (e.g. -5% slower, +10% faster)" })}</div>
      </div>
      <div class="vopt" data-v="manual"><p class="hint">For each film the agent writes <code>voiceover_script.txt</code>. Record or generate one MP3 of the whole script, upload it on the film's Files tab (or send it to the Telegram bot), and the agent splits it into lines at the pauses.</p></div>
      <div class="vopt" data-v="none"><p class="hint">Films render silent with captions and estimated timing. Good for trying the app; choose a voice before making real videos.</p></div>
      <div class="btnrow" id="t-testrow"><button class="sm" id="t-test">▶ Test voice</button><audio id="t-audio" controls style="display:none;height:32px"></audio></div>
      <div class="backups" id="t-backups">
        <h3>Narration priority</h3>
        <p class="hint"><b>1. <span id="t-mainname"></span></b> (the voice chosen above) is used first. If it still fails after retrying (busy services get 3 tries, credit/key/plan errors 2), the next ticked voice below takes over and <b>re-voices the whole film</b>, so a film always has one narrator. Use ↑ ↓ to set the order; each ticked voice's settings appear above.</p>
        <div class="hint warn" id="t-nobackup" style="display:none">No backup ticked: if the main voice fails, the film stops at the voice stage until you fix it.</div>
        <div id="t-blist">${(() => {
          const all = ["aiawaaz", "elevenlabs", "openai", "edge"], saved = (tts.backups || []).filter((x) => all.includes(x));
          const order = [...saved, ...all.filter((x) => !saved.includes(x))];
          const names = { aiawaaz: "AI Awaaz", elevenlabs: "ElevenLabs", openai: "OpenAI TTS", edge: "Microsoft Edge (free)" };
          return order.map((k) => `<div class="brow" data-b="${k}"><label class="check"><input type="checkbox" data-bk="${k}" ${saved.includes(k) ? "checked" : ""}> ${names[k]}</label><span class="bst"></span><span class="grow"></span><button class="sm ghost" data-bup="${k}" title="Earlier">↑</button><button class="sm ghost" data-bdn="${k}" title="Later">↓</button><button class="sm ghost" data-btest="${k}">▶ Test</button></div>`).join("");
        })()}</div>
        <input type="hidden" id="t-bmode" value="film">
        <audio id="t-baudio" controls style="display:none;height:32px;margin-top:8px"></audio>
      </div>
    </section>

    <section class="spane" data-pane="youtube">
      <h2>YouTube</h2>
      <div class="box">${ytStatus.connected ? `<span class="pill done">connected</span> <b>${esc(ytStatus.channel || "")}</b> <button class="sm danger" id="y-dis" style="margin-left:8px">Disconnect</button>` : `<span class="pill stopped">not connected</span> <button class="primary sm" id="y-con" style="margin-left:8px">Connect YouTube channel</button>`}</div>
      <h3 style="margin-top:18px">Google OAuth client</h3>
      <ol class="steps"><li>In Google Cloud Console, create a project and enable <b>YouTube Data API v3</b>.</li>
        <li>Set up the <b>OAuth consent screen</b> (External) and add yourself as a test user.</li>
        <li>Create an <b>OAuth client ID → Web application</b> and add this redirect URI (detected from where the app runs; add each copy's URI if you run several):</li></ol>
      <pre class="live">${esc(ytStatus.redirect_uri)}</pre>
      ${/^http:\/\/(?!localhost|127\.0\.0\.1)/.test(ytStatus.redirect_uri) ? '<div class="hint" style="color:#ef7c68">Google needs https for addresses other than localhost. Open the app through your https domain to connect.</div>' : ""}
      <div class="row">${field("y-id", "OAuth client ID", yt.client_id)}${field("y-secret", "OAuth client secret", yt.client_secret, { type: "password" })}</div>
      <div class="hint">While the Google app is in "Testing" mode the login expires after 7 days; publish the consent screen to avoid that.</div>
    </section>

    <section class="spane" data-pane="telegram">
      <h2>Telegram bot</h2><p class="hint">Control everything from your phone and get notified about approvals, finished films and uploads. In Telegram, message <a href="https://t.me/BotFather" target="_blank">@BotFather</a>, send <code>/newbot</code>, and paste the token here.</p>
      <div class="row">${field("tg-token", "Bot token", tg.bot_token, { type: "password", ph: "123456:ABC…" })}${combo("tg-tz", "Your timezone (for /schedule and /calendar)", tg.timezone || browserTz, { ph: "Asia/Kolkata" })}</div>
      <div class="row"><div><label for="tg-notify">Notifications</label><select id="tg-notify"><option value="important" ${tg.notify !== "all" ? "selected" : ""}>Important: approvals, questions, finished, uploads, and errors that need you to retry</option><option value="all" ${tg.notify === "all" ? "selected" : ""}>Everything the agent says</option></select></div>
        <div><label>&nbsp;</label><label class="check"><input type="checkbox" id="tg-on" ${tg.enabled ? "checked" : ""}> Enable bot</label></div></div>
      <div class="row"><div><label for="tg-menu">Button next to the message box</label><select id="tg-menu"><option value="commands" ${tg.menu !== "app" ? "selected" : ""}>Menu: the list of commands</option><option value="app" ${tg.menu === "app" ? "selected" : ""}>Studio: opens the app inside Telegram</option></select>
        <div class="hint">Telegram allows only one of the two there. The Studio app is always on /app and on the approval messages.</div></div></div>
      <div class="row"><div><label><input type="checkbox" id="tg-daily" ${tg.daily !== false ? "checked" : ""}> Daily summary at</label><input id="tg-dtime" type="time" value="${esc(tg.daily_time || "20:00")}" style="max-width:130px">
        <div class="hint">Films made and finished, what needs you, AI tokens and cost, voice characters. In the time zone above. Send it any time with /daily.</div></div>
        <div><label><input type="checkbox" id="tg-sendvid" ${tg.send_video !== false ? "checked" : ""}> Send the finished film to Telegram</label>
        <div class="hint">Films over 50 MB (Telegram's bot limit) get a lighter 480p copy; full quality stays in the app.</div></div></div>
      <div class="box" id="tg-status" style="margin-top:14px">Loading status…</div>
    </section>

    <section class="spane" data-pane="autopilot"><div id="ap-pane"><div class="spin"></div></div></section>
    <section class="spane" data-pane="motion"><div id="mo-pane"><div class="spin"></div></div></section>
    <section class="spane" data-pane="channels"><div id="ch-pane"><div class="spin"></div></div></section>
    <section class="spane" data-pane="shorts"><div id="sh-pane"><div class="spin"></div></div></section>
    <section class="spane" data-pane="research">
      <h2>Research</h2><p class="hint">The agent always uses Wikipedia and reads web pages. Add a Brave Search key for full web search (free tier available at brave.com/search/api).</p>
      <div class="row">${field("s-brave", "Brave Search API key (optional)", se.brave_key, { type: "password" })}<div></div></div>
      <h3>Video clips</h3>
      <p class="hint">Real moving footage between the photos keeps viewers watching. These work with <b>no key</b>: Wikimedia Commons videos, the Internet Archive (public-domain films and old newsreels) and NASA, plus Openverse photos. Optional extra stock b-roll: free keys from <a href="https://www.pexels.com/api/" target="_blank" rel="noopener">pexels.com/api</a> or <a href="https://pixabay.com/api/docs/" target="_blank" rel="noopener">pixabay.com/api/docs</a>.</p>
      <div class="row">${field("s-pexels", "Pexels API key", se.pexels_key, { type: "password" })}${field("s-pixabay", "Pixabay API key", se.pixabay_key, { type: "password" })}</div>
      <div class="row">${field("s-unsplash", "Unsplash Access Key", se.unsplash_key, { type: "password" })}<div class="hint" style="align-self:end">Free at <a href="https://unsplash.com/developers" target="_blank" rel="noopener">unsplash.com/developers</a> → New Application → copy the <b>Access Key</b>. When Wikimedia Commons and Openverse have no picture for a line, Unsplash, Pexels, Pixabay and NASA are tried in turn (credits added automatically).</div></div>
    </section>

    <section class="spane" data-pane="system">
      <h2>System</h2>
      <div class="kv">
        <div>Database</div><div>${dbs.backend === "mongodb" && dbs.ok ? `<span class="pill done">MongoDB</span> database <code>${esc(dbs.db)}</code>` : dbs.error ? `<span class="pill error">problem</span> ${esc(dbs.error)}<div class="hint">Using local files until this is fixed. Check MONGODB_URI, the password, and Network Access in MongoDB Atlas.</div>` : `<span class="pill">local files</span> <span class="hint">Set MONGODB_URI to use MongoDB.</span>`}</div>
        <div>App address</div><div><code>${esc(sys.url || "")}</code></div>
        <div>Server process</div><div><code>#${esc(String(sys.pid || "?"))}</code> <span class="hint">started ${sys.started ? new Date(sys.started).toLocaleString() : "?"} · if this number changes when you reload, more than one copy of the app is running</span></div>
        <div>Data folder</div><div><code>${esc(sys.data_dir || "")}</code> <span class="hint">(film media lives here)</span></div>
        <div>Version</div><div>Documentary Studio ${esc(sys.version || "")} · Node.js ${esc(sys.node || "")} · ${sys.films || 0} films</div>
      </div>
      <h3 style="margin-top:20px">Resource use</h3><div id="sys-use" class="box"><button class="sm" id="sys-load">Show memory and disk use</button></div>
      <h3 style="margin-top:20px">Server check</h3><p class="hint">Checks the graphics engine, ffmpeg, fonts and database, then renders a short test clip to measure how fast this server makes films.</p>
      <button class="sm" id="chk">Run server check</button><pre class="live" id="chk-out" style="display:none"></pre>
      <h3 style="margin-top:20px">Connection test</h3><p class="hint">Checks whether this server can reach AI Awaaz, the AI providers, Wikimedia, YouTube and Telegram, and if not, says why (hosting firewall, bot protection, DNS…) and whom to ask.</p>
      <button class="sm" id="netchk">Test connections</button><div id="netchk-out" style="display:none;margin-top:10px"></div>
      <h3 style="margin-top:20px">Activity logs</h3><p class="hint">Removes the activity feed of every film to free database space. Films, their files and the agent's memory are kept.</p>
      <button class="sm danger" id="clear-all-logs">🧹 Clear all activity logs</button>
    </section>
    </div></div>
    <div class="savebar" id="savebar"><span id="dirty-msg">All changes saved</span><button class="primary" id="save-all">Save settings</button></div>`;

  // ---- section switching (no page reload, keeps unsaved edits)
  const show = (k) => {
    $$(".spane").forEach((p) => (p.style.display = p.dataset.pane === k ? "" : "none"));
    $$(".snav a").forEach((a) => a.classList.toggle("on", a.dataset.sec === k));
    $("#savebar").style.display = ["overview", "system", "autopilot", "motion", "shorts", "channels"].includes(k) ? "none" : "";
  };
  autopilotPane($("#ap-pane"));
  motionPane($("#mo-pane"));
  channelsPane($("#ch-pane"));
  shortsPane($("#sh-pane"));
  if ($("#sys-load")) $("#sys-load").onclick = () => sysUse($("#sys-use"));
  show(section);
  $$(".snav a, .crow").forEach((a) => (a.onclick = (e) => {
    e.preventDefault();
    const k = a.getAttribute("href").split("/").pop();
    history.replaceState(null, "", `#/settings/${k}`);
    show(k);
  }));
  // ---- voice provider tiles
  const showVoice = () => {
    const v = ($('input[name="t-prov"]:checked') || {}).value || "none";
    $$(".tile").forEach((t) => t.classList.toggle("on", t.querySelector("input").value === v));
    $$(".vopt").forEach((o) => (o.style.display = o.dataset.v === v ? "" : "none"));
    $("#t-testrow").style.display = ["manual", "none"].includes(v) ? "none" : "";
    // backups: only with an API voice as the main one; the main voice is not its own backup
    const api = ["aiawaaz", "elevenlabs", "openai", "edge"].includes(v);
    $("#t-backups").style.display = api ? "" : "none";
    $$("#t-blist .brow").forEach((r2) => { r2.style.display = r2.dataset.b === v ? "none" : ""; });
    const ticked = $$("#t-blist [data-bk]").filter((c) => c.checked && c.dataset.bk !== v).map((c) => c.dataset.bk);
    $$(".vopt").forEach((o) => { if (api && ticked.includes(o.dataset.v)) { o.style.display = ""; o.classList.add("asbackup"); o.dataset.name = `${ticked.indexOf(o.dataset.v) + 1}: ${(META.tts_providers[o.dataset.v] || o.dataset.v).split(" (")[0]}`; } else o.classList.remove("asbackup"); });
    const ready = { aiawaaz: () => $("#t-akey").value.trim(), elevenlabs: () => $("#t-ekey").value.trim() && $("#t-evoice").value.trim(), openai: () => $("#t-okey").value.trim() || !!(((s.providers || {}).openai || {}).api_key), edge: () => true };
    let n = 1;
    $$("#t-blist .brow").forEach((r2) => { const k = r2.dataset.b, c = r2.querySelector("[data-bk]"); const on = c.checked && k !== v; r2.querySelector(".bst").innerHTML = !on ? "" : `<b>${++n}.</b> ` + (ready[k]() ? '<span class="ok">ready</span>' : '<span class="warn">needs its key/voice above</span>'); });
    if ($("#t-mainname")) $("#t-mainname").textContent = (META.tts_providers[v] || v).split(" (")[0];
    if ($("#t-nobackup")) $("#t-nobackup").style.display = api && !ticked.length ? "" : "none";
  };
  $$("#t-blist [data-bk]").forEach((c) => (c.onchange = showVoice));
  const moveB = (k, d) => { const row = $(`#t-blist [data-b="${k}"]`), sib = d < 0 ? row.previousElementSibling : row.nextElementSibling; if (!sib) return; d < 0 ? sib.before(row) : sib.after(row); showVoice(); };
  $$("#t-blist [data-bup]").forEach((b) => (b.onclick = () => moveB(b.dataset.bup, -1)));
  $$("#t-blist [data-bdn]").forEach((b) => (b.onclick = () => moveB(b.dataset.bdn, 1)));
  $$("#t-blist [data-btest]").forEach((b) => (b.onclick = (e) => act(e.target, async () => { await saveAll(); const blob = await api("/api/settings/test-tts", { method: "POST", body: { provider: b.dataset.btest } }); const a = $("#t-baudio"); a.src = URL.createObjectURL(blob); a.style.display = ""; a.play(); })));
  $$('input[name="t-prov"]').forEach((r) => (r.onchange = showVoice));
  showVoice();
  // ---- dropdowns
  for (const k of Object.keys(LISTS)) if (/^(t-|p-|d-model)/.test(k)) delete LISTS[k]; // re-read lists for a fresh page
  LISTS["c-lang"] = LANGUAGES; LISTS["t-emodel"] = ELEVEN_MODELS; LISTS["t-omodel"] = OPENAI_TTS_MODELS; LISTS["tg-tz"] = timezones();
  const getJson = (u, fresh) => api(u + (fresh ? "?fresh=1" : ""));
  const models = (k) => async (fresh) => { if (fresh) await saveAll(); return (await getJson(`/api/llm/models/${k}`, fresh)).models; };
  const voices = (k) => async (fresh) => { if (fresh) await saveAll(); return (await getJson(`/api/tts/voices/${k}`, fresh)).voices; };
  // AI Awaaz: show only the voices your plan includes (what AI Awaaz says, your plan, and what worked or was refused)
  const AV = { all: false, data: null };
  const awaazVoices = async (fresh) => {
    if (fresh) await saveAll();
    AV.data = await getJson(`/api/tts/voices/aiawaaz`, fresh);
    drawAplan();
    return avList();
  };
  const avList = () => {
    const vs = (AV.data && AV.data.voices) || [];
    const tag = (x) => ({ ...x, info: [x.access === "ok" ? "✓ in your plan" : x.access === "locked" ? `🔒 not in your plan${x.need ? ` (needs ${x.need})` : ""}` : "? not checked", x.info].filter(Boolean).join(" · ") });
    if (AV.all) return vs.map(tag);
    // when AI Awaaz's list (or your plan) says which voices are included, keep only those;
    // otherwise hide the refused ones and mark the rest "not checked" (🔍 Check finds out)
    const fromList = vs.some((x) => /listed|needs/.test(x.why || ""));
    return vs.filter((x) => x.access === "ok" || (!fromList && x.access === "unknown")).map(tag);
  };
  function drawAplan() {
    const box = $("#t-aplan"); if (!box || !AV.data) return;
    const vs = AV.data.voices || [], ok = vs.filter((x) => x.access === "ok").length, lk = vs.filter((x) => x.access === "locked").length, un = vs.length - ok - lk;
    const ck = AV.data.check || {};
    const cur = $("#t-avoice").value.trim(), curV = vs.find((x) => x.id === cur || x.name === cur);
    box.innerHTML = `<div class="hint">${AV.data.plan ? `Your AI Awaaz plan: <b>${esc(AV.data.plan)}</b> · ` : ""}${(AV.data.versions || []).length ? `includes <b>${AV.data.versions.map((x) => `AI Awaaz ${esc(x)}`).join(", ")}</b> · ` : ""}<b>${ok}</b> voice${ok === 1 ? "" : "s"} in your plan${lk ? ` · ${lk} not included` : ""}${un ? ` · ${un} not known yet` : ""}
        ${curV && curV.access === "locked" ? `<div class="warn">⚠ The chosen voice “${esc(curV.name)}” is not in your plan (${esc(curV.why)}). Choose another one.</div>` : ""}
        ${ck.running ? `<div><span class="spin"></span> Checking voices: ${ck.done}/${ck.total} (${ck.ok} work, ${ck.locked} not included)…</div>` : ck.total ? `<div>Last check: ${ck.ok} work, ${ck.locked} not included${ck.error ? ` · <span class="warn">${esc(ck.error)}</span>` : ""}</div>` : ""}</div>
      <div class="btnrow"><label class="check"><input type="checkbox" id="t-aall" ${AV.all ? "checked" : ""}> Show all voices (including ones not in my plan)</label>
        ${un ? `<button class="sm" id="t-acheck" ${ck.running ? "disabled" : ""} title="Makes one tiny test audio (one word) per voice to see which ones your plan includes. About 8 voices a minute.">🔍 Check which voices my plan includes (${un})</button>` : ""}
        ${vs.some((x) => /before|refused/.test(x.why || "")) ? `<button class="sm ghost" id="t-aforget" title="Forget what was learned from earlier errors and checks">Reset</button>` : ""}</div>`;
    $("#t-aall").onchange = (e) => { AV.all = e.target.checked; fillCombo("t-avoice", avList()); };
    if ($("#t-acheck")) $("#t-acheck").onclick = (e) => act(e.target, async () => { await api("/api/tts/voices/aiawaaz/check", { method: "POST", body: {} }); pollCheck(); });
    if ($("#t-aforget")) $("#t-aforget").onclick = (e) => act(e.target, async () => { await api("/api/tts/voices/aiawaaz/forget", { method: "POST" }); loadCombo("t-avoice", loaders, true); });
    if (ck.running) pollCheck();
  }
  const pollCheck = () => { clearTimeout(AV.poll); AV.poll = setTimeout(async () => { if (!$("#t-aplan")) return; try { const ck = await api("/api/tts/voices/aiawaaz/check"); if (ck.running) { AV.data.check = ck; drawAplan(); } else loadCombo("t-avoice", loaders, false); } catch (_) {} }, 5000); };
  $("#t-avoice").addEventListener("input", () => drawAplan());
  const loaders = { "t-avoice": awaazVoices, "t-evoice": voices("elevenlabs"), "t-ovoice": voices("openai"), "t-edvoice": voices("edge")};
  Object.keys(META.providers).forEach((k) => { loaders[`p-${k}-model`] = models(k); loaders[`p-${k}-backup`] = models(k); });
  wireCombos($("#body"), loaders);
  const keySaved = (k) => has((prov[k] || {}).api_key) || !!(META.providers[k] || {}).no_key;
  const loaded = new Set();
  const autoload = (id, ok) => { if (ok && !loaded.has(id)) { loaded.add(id); loadCombo(id, loaders); } };
  const autoVoice = () => {
    const v = ($('input[name="t-prov"]:checked') || {}).value;
    autoload("t-ovoice", v === "openai");
    autoload("t-evoice", v === "elevenlabs" && has(tts.elevenlabs_key));
    autoload("t-avoice", v === "aiawaaz" && has(tts.aiawaaz_key));
  };
  $$('input[name="t-prov"]').forEach((r) => r.addEventListener("change", autoVoice));
  autoVoice();
  // ---- priority list: numbering, up/down, live model names
  const prioRefresh = () => {
    let n = 0;
    $$(".prio-row").forEach((r) => {
      const on = r.querySelector("[data-prio]").checked;
      r.classList.toggle("off", !on);
      r.querySelector(".prio-n").textContent = on ? ++n : "off";
      const m = ($(`[data-p="${r.dataset.k}"][data-f="model"]`) || {}).value;
      r.querySelector(".prio-model").textContent = m ? "· " + m : "· no model set";
    });
  };
  $("#prio").addEventListener("click", (e) => {
    const b = e.target.closest("[data-up],[data-down]");
    if (!b) return;
    const row = b.closest(".prio-row");
    if (b.dataset.up && row.previousElementSibling) {
      row.parentNode.insertBefore(row, row.previousElementSibling);
      // moved above a provider that is in use -> you want this one used too
      const cb = row.querySelector("[data-prio]");
      const below = row.nextElementSibling && row.nextElementSibling.querySelector("[data-prio]");
      if (!cb.checked && below && below.checked) { cb.checked = true; toast(`${META.providers[row.dataset.k].label} turned on (ticked)`); }
    }
    if (b.dataset.down && row.nextElementSibling) row.parentNode.insertBefore(row.nextElementSibling, row);
    setDirty(true); prioRefresh();
  });
  $("#prio").addEventListener("change", prioRefresh);
  const prioWarn = () => { const none = !$$("[data-prio]").some((c) => c.checked); $("#prio-none").style.display = none ? "" : "none"; };
  $("#prio").addEventListener("change", prioWarn); $("#prio").addEventListener("click", () => setTimeout(prioWarn));
  $$('[data-f="model"]').forEach((i) => i.addEventListener("input", prioRefresh));
  prioRefresh(); prioWarn();
  $$("details.prov").forEach((d) => {
    const k = d.querySelector("[data-test]").dataset.test;
    const go = () => d.open && autoload(`p-${k}-model`, keySaved(k));
    d.addEventListener("toggle", go); go();
  });
  // ---- unsaved changes
  let dirty = false;
  const setDirty = (d) => { dirty = d; $("#savebar").classList.toggle("dirty", d); $("#dirty-msg").textContent = d ? "You have unsaved changes" : "All changes saved"; };
  $("#body").addEventListener("input", (e) => { if (e.target.matches("input, textarea, select") && !e.target.closest(".no-dirty")) setDirty(true); });
  $("#body").addEventListener("change", (e) => { if (e.target.matches("input, select")) setDirty(true); });
  window.onbeforeunload = () => (dirty ? true : undefined);
  window.addEventListener("hashchange", () => { window.onbeforeunload = null; }, { once: true });

  const collect = () => {
    const providers = {};
    $$("[data-p]").forEach((i) => { (providers[i.dataset.p] = providers[i.dataset.p] || {})[i.dataset.f] = i.value.trim(); });
    const llm_prices = {};
    $$("[data-price]").forEach((i) => { (llm_prices[i.dataset.price] = llm_prices[i.dataset.price] || {})[i.dataset.f] = i.value.trim().replace(/^\$/, ""); });
    return { providers, llm_prices, llm_priority: $$("[data-prio]").filter((c) => c.checked).map((c) => c.dataset.prio), llm_order: $$("[data-prio]").map((c) => c.dataset.prio),
      channel: { ...(s.channel || {}), url: $("#c-url").value.trim(), name: $("#c-name").value, language: $("#c-lang").value, style: $("#c-style").value, footer: $("#c-footer").value, contact_email: $("#c-email").value.trim() },
      tts: { provider: ($('input[name="t-prov"]:checked') || {}).value || "none", openai_key: $("#t-okey").value, openai_voice: $("#t-ovoice").value, openai_model: $("#t-omodel").value, openai_instructions: $("#t-oinst").value,
        elevenlabs_key: $("#t-ekey").value, elevenlabs_voice: $("#t-evoice").value, elevenlabs_model: $("#t-emodel").value,
        aiawaaz_relay_url: $("#t-arelay").value.trim(), aiawaaz_relay_key: $("#t-arkey").value.trim(),
        aiawaaz_key: $("#t-akey").value.trim(), aiawaaz_voice: $("#t-avoice").value.trim(), aiawaaz_options: $("#t-aopts").value.trim(), aiawaaz_enhance: $("#t-aenh").checked,
        edge_voice: $("#t-edvoice").value.trim(), edge_rate: $("#t-edrate").value.trim(),
        backups: $$("#t-blist [data-bk]").filter((c) => c.checked).map((c) => c.dataset.bk), fallback_mode: $("#t-bmode").value },
      telegram: { bot_token: $("#tg-token").value.trim(), enabled: $("#tg-on").checked, timezone: $("#tg-tz").value.trim() || "UTC", notify: $("#tg-notify").value, menu: $("#tg-menu").value, daily: $("#tg-daily").checked, daily_time: $("#tg-dtime").value || "20:00", send_video: $("#tg-sendvid").checked },
      search: { brave_key: $("#s-brave").value, pexels_key: $("#s-pexels").value.trim(), pixabay_key: $("#s-pixabay").value.trim(), unsplash_key: $("#s-unsplash").value.trim() }, youtube: { client_id: $("#y-id").value.trim(), client_secret: $("#y-secret").value.trim() } };
  };
  const saveAll = async () => {
    const body = collect();
    const back = await api("/api/settings", { method: "PUT", body });
    if (body.llm_priority && JSON.stringify(back.llm_priority || []) !== JSON.stringify(body.llm_priority))
      throw new Error("The server did not keep the AI priority list - it is running an older version. Restart the app (run_app.bat, or Restart in cPanel) and save again.");
    setDirty(false);
  };
  const current = () => (location.hash.split("/")[2] || "overview").split("?")[0];
  $("#save-all").onclick = (e) => act(e.target, async () => { await saveAll(); toast("Settings saved"); viewSettings(current()); });
  // buttons that need the latest values save first, automatically
  $$("[data-test]").forEach((b) => (b.onclick = (e) => act(e.target, async () => {
    await saveAll(); const k = b.dataset.test;
    const model = $(`[data-p="${k}"][data-f="model"]`).value;
    const r = await api("/api/settings/test-llm", { method: "POST", body: { provider: k, model } });
    toast(`✓ ${META.providers[k].label} replied: ${r.reply}`);
  })));
  const awaaz = (what) => (e) => act(e.target, async () => { await saveAll(); const r = await api(`/api/tts/aiawaaz/${what}`); const o = $("#t-aout"); o.style.display = ""; o.textContent = r.text || "(empty)"; });
  $("#t-avoices").onclick = awaaz("voices");
  $("#t-aacct").onclick = awaaz("account");
  $("#t-test").onclick = (e) => act(e.target, async () => { await saveAll(); const blob = await api("/api/settings/test-tts", { method: "POST" }); const a = $("#t-audio"); a.src = URL.createObjectURL(blob); a.style.display = ""; a.play(); });
  if ($("#y-con")) $("#y-con").onclick = (e) => act(e.target, async () => { await saveAll(); const r = await api("/api/youtube/connect"); location.href = r.url; });
  if ($("#y-dis")) $("#y-dis").onclick = (e) => act(e.target, async () => { if (!confirm("Disconnect YouTube?")) return; await api("/api/youtube/disconnect", { method: "POST" }); viewSettings("youtube"); });
  drawTelegram(saveAll);
  $("#clear-all-logs") && ($("#clear-all-logs").onclick = (e) => act(e.target, async () => {
    if (!confirm("Clear the activity logs of ALL films? Films, files and agent memory are kept.")) return;
    const r = await api("/api/events/clear-all", { method: "POST" }); toast(`Cleared the logs of ${r.films} film${r.films === 1 ? "" : "s"}`);
  }));
  $("#t-argen") && ($("#t-argen").onclick = async (e) => {
    e.preventDefault();
    const k = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const f = $("#t-arkey"); f.value = k; f.type = "text"; f.dispatchEvent(new Event("input", { bubbles: true }));
    try { await navigator.clipboard.writeText(k); } catch (_) { /* fine */ }
    toast("New relay key copied. Put it in the worker's RELAY_KEY secret, then Save settings here.");
  });
  $("#t-arscript") && ($("#t-arscript").onclick = (e) => act(e.target, async () => {
    const t = await (await fetch("/static/aiawaaz-relay-worker.js")).text();
    try { await navigator.clipboard.writeText(t); toast("Relay script copied. Paste it into the Cloudflare Worker editor."); }
    catch (_) { const o = $("#t-aout"); o.style.display = ""; o.textContent = t; toast("Copy the script from the box below."); }
  }));
  $("#c-read").onclick = (e) => act(e.target, async () => {
    const url = $("#c-url").value.trim();
    if (!url) return toast("Paste your channel link first, e.g. https://www.youtube.com/@yourchannel");
    $("#c-status").textContent = "Reading your channel and writing the profile…";
    const ch2 = await api("/api/channel/analyze", { method: "POST", body: { url } });
    s.channel = ch2;
    $("#c-name").value = ch2.name || ""; $("#c-style").value = ch2.style || ""; $("#c-footer").value = ch2.footer || "";
    const lang = $("#c-lang"); lang.value = ch2.language || "English"; lang.dispatchEvent(new Event("input", { bubbles: true }));
    const sel = $("#c-lang-sel"); if (sel) { if (![...sel.options].some((o) => o.value === lang.value)) sel.add(new Option(lang.value, lang.value)); sel.value = lang.value; }
    $("#c-status").textContent = `Filled in from "${ch2.name}"${(ch2.recent_titles || []).length ? ` (read ${ch2.recent_titles.length} recent videos)` : ""}. Saved. Open Details to check or edit.`;
    toast("Channel profile filled in and saved");
  });
  $("#netchk").onclick = (e) => act(e.target, async () => {
    const o = $("#netchk-out"); o.style.display = ""; o.innerHTML = `<p class="hint">Testing… (up to 30 s)</p>`;
    const r = await api("/api/net/check");
    const bad = r.results.filter((x) => !x.ok);
    o.innerHTML = `<p class="hint">This server's public IP address: <code>${esc(r.server_ip || "unknown")}</code> · Node.js ${esc(r.node)}${bad.length ? " · give this IP to support if a service blocks it" : ""}</p>
      <table class="nettbl">${r.results.map((x) => `<tr><td>${x.ok ? "✅" : "❌"}</td><td><b>${esc(x.name)}</b><div class="hint"><code>${esc(x.host)}</code></div></td>
      <td>${x.ok ? `<span class="hint">${esc((x.steps || []).slice(-1)[0] || "ok")}</span>` : `${esc(x.why || "failed")}<div class="hint"><b>Fix:</b> ${esc(x.fix || "")}</div>`}</td></tr>`).join("")}</table>`;
  });
  $("#chk").onclick = (e) => act(e.target, async () => { const r = await api("/api/setup-check"); const o = $("#chk-out"); o.style.display = ""; o.textContent = (r.ok ? "✓ All good\n\n" : "✗ Problems found\n\n") + r.output; });
}

async function drawTelegram(saveAll, again) {
  const box = $("#tg-status");
  if (!box) return;
  const t = await api("/api/telegram").catch(() => null);
  if (!t) return;
  box.innerHTML = `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      ${t.running ? `<span class="pill done">running</span> <b>@${esc(t.username)}</b> <span class="hint">(${t.mode === "webhook" ? "webhook: works even when the app sleeps" : "polling"})</span>` : `<span class="pill stopped">not running</span>`}
      ${t.error ? `<span style="color:#ef7c68">${esc(t.error)}</span>` : ""}</div>
    ${t.running ? `<label>Pair your Telegram account</label>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><a class="btn primary" href="${esc(t.link)}" target="_blank">Open pairing link</a>
      <span>or send <code>/start ${esc(t.pair_code)}</code> to @${esc(t.username)}</span><button class="sm ghost" id="tg-code">New code</button></div>
      <div class="hint">The code works once. Only paired accounts can use the bot.</div>` : ""}
    <label>Paired accounts</label>
    ${(t.allowed || []).length ? t.allowed.map((a) => `<div style="display:flex;gap:10px;align-items:center;margin:4px 0">👤 <b>${esc(a.name)}</b> <code>${a.id}</code> <button class="sm danger" data-rm="${a.id}">Remove</button></div>`).join("") : '<div class="hint">None yet.</div>'}
    ${t.running && (t.allowed || []).length ? '<button class="sm" id="tg-test" style="margin-top:8px">Send test message</button>' : ""}`;
  if ($("#tg-code")) $("#tg-code").onclick = (e) => act(e.target, async () => { await api("/api/telegram/pair-code", { method: "POST" }); drawTelegram(saveAll, true); });
  if ($("#tg-test")) $("#tg-test").onclick = (e) => act(e.target, async () => { await api("/api/telegram/test", { method: "POST" }); toast("Sent. Check Telegram."); });
  $$("[data-rm]", box).forEach((b) => (b.onclick = (e) => act(e.target, async () => { if (!confirm("Remove this Telegram account?")) return; await api("/api/telegram/remove", { method: "POST", body: { id: +b.dataset.rm } }); drawTelegram(saveAll, true); })));
  // The bot needs a few seconds to start after saving, and pairing happens on the phone: keep refreshing.
  clearTimeout(window._tgT);
  if (location.hash.startsWith("#/settings")) window._tgT = setTimeout(() => drawTelegram(saveAll), t.running && (t.allowed || []).length ? 30000 : 4000);
}

route();
