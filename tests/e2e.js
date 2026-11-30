'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-'));
Object.assign(process.env, { DATA_DIR: tmp, APP_PASSWORD: 'pw123456', SECRET_KEY: 'k', PORT: '8790', TELEGRAM_DISABLED: '1' });
const llm = require('../src/llm');
const store = require('../src/store');
const agent = require('../src/agent');
const assert = (c, m) => { if (!c) { console.error('ASSERT FAILED:', m); process.exit(1); } };

// scripted fake AI
let step = 0;
llm.chat = async (provider, model, system, messages, tools) => {
  llm.toAnthropic(messages); llm.toOpenAI(system, messages);           // conversions must not crash
  assert(system.includes('film.json reference'), 'guide in system prompt');
  const lastTool = [...messages].reverse().find((m) => m.role === 'tool');
  step++;
  const call = (name, args) => ({ id: `c${step}_${name}`, name, args });
  const S = (text, ...calls) => ({ text, tool_calls: calls, usage: {} });
  const approvals = messages.filter((m) => m.role === 'tool' && m.name === 'request_approval').length;
  const did = (n) => messages.some((m) => m.role === 'tool' && m.name === n);
  if (!did('write_file')) return S('Researching the first flight.', call('set_stage', { stage: 'story' }),
    call('write_file', { path: 'script.md', content: 'December 17, 1903, Kitty Hawk, the wind was strong. '.repeat(30) }),
    call('write_file', { path: 'beats.md', content: '| # | Time | Narration |\n|---|---|---|\n| 1 | 0:00 | Kitty Hawk |' }));
  if (approvals === 0 && !messages.some((m) => m.role === 'assistant' && (m.tool_calls || []).some((t) => t.name === 'request_approval')))
    return S('', call('request_approval', { title: 'Approve the beat table', summary: '**5 beats**, 20 s', files: ['beats.md'] }));
  if (!did('check_film')) {
    // copy test images/audio in, as commons_download + tts_generate would
    const root = agent.projectRoot(store.getProject(1));
    fs.cpSync('/tmp/film1/images', path.join(root, 'images'), { recursive: true });
    fs.cpSync('/tmp/film1/audio', path.join(root, 'audio'), { recursive: true });
    return S('Writing the film.', call('set_stage', { stage: 'scene' }), call('write_file', { path: 'film.json', content: fs.readFileSync('/tmp/film1/film.json', 'utf8') }),
      call('write_file', { path: 'bad.json', content: '{not json' }), call('check_film', {}));
  }
  if (!did('render_contact_sheet')) { assert(lastTool.content.includes('"seconds"'), 'check_film output: ' + lastTool.content.slice(0, 200)); return S('', call('render_contact_sheet', { count: 8 })); }
  if (!did('view_image')) return S('', call('view_image', { path: 'out/contact_sheet.png' }));
  if (!did('render_draft')) {
    const img = messages.find((m) => m.role === 'tool' && m.name === 'view_image');
    assert(img && img.image_b64 && img.image_b64.length > 1000, 'image attached for the model');
    return S('Looks good.', call('review_visuals', {}), call('render_draft', { to: 6 }), call('render_draft', { to: 6 }));
  }
  const asked = (k) => messages.some((m) => m.role === 'assistant' && (m.tool_calls || []).some((t) => t.name === 'request_approval' && (t.args || {}).kind === k));
  if (!asked('pictures')) {
    assert(/confirm the pictures/.test(lastTool.content), 'pictures gate: ' + lastTool.content.slice(0, 200));
    return S('', call('request_approval', { title: 'Confirm the pictures', summary: 'Every line has a picture', files: ['out/contact_sheet.png'], kind: 'pictures' }));
  }
  if (!messages.some((m) => m.role === 'tool' && m.name === 'render_draft' && /draft\.mp4/.test(m.content))) return S('', call('render_draft', { to: 6 }));
  if (approvals === 2) return S('', call('request_approval', { title: 'Approve the 30-second draft', summary: 'Draft ready', files: ['out/draft.mp4', 'out/contact_sheet.png'] }));
  if (!did('render_final')) return S('', call('set_stage', { stage: 'render' }), call('render_final', {}));
  if (!did('finish')) { assert(lastTool.content.includes('final.mp4'), 'final render ok: ' + lastTool.content.slice(0, 300)); return S('', call('finish', { summary: 'Done!', video: 'out/final.mp4', srt: 'out/final.srt' })); }
  return S('Anything else?');
};
llm.completeJson = async (prompt) => prompt.includes('video ideas') ? { ideas: [{ title: 'Tunguska', notes: 'boom' }] }
  : { title: 'T', title_options: ['A', 'B'], description: 'D', tags: ['x'], chapters: [{ time: '0:00', label: 'Intro' }], thumbnail_ideas: ['i'] };
store.setSetting('default_llm', { provider: 'anthropic', model: 'm' });

const server = require('../src/server').listen(8790, '127.0.0.1');
const B = 'http://127.0.0.1:8790';
let cookie = '';
async function api(p, opts = {}) {
  const r = await fetch(B + p, { method: opts.method || 'GET', headers: { cookie, ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : opts.raw });
  const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('ds_session')) cookie = sc.split(';')[0];
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), headers: r.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitStatus(id, want, ms = 120000) {
  const t = Date.now();
  while (Date.now() - t < ms) { const p = (await api(`/api/projects/${id}`)).data; if (p.status === want && !p.running) return p; await sleep(300); }
  const ev = (await api(`/api/projects/${id}/events`)).data.events.slice(-6);
  throw new Error(`never reached ${want}: ${JSON.stringify(ev, null, 1)}`);
}

(async () => {
  await sleep(300);
  assert((await api('/api/projects')).status === 401, 'auth required');
  assert((await api('/api/login', { method: 'POST', body: { password: 'nope' } })).status === 403, 'bad password');
  assert((await api('/api/login', { method: 'POST', body: { password: 'pw123456' } })).status === 200, 'login');
  const s = (await api('/api/settings', { method: 'PUT', body: { providers: { anthropic: { api_key: 'sk-ant-SECRET1234', model: 'm' } } } })).data;
  assert(s.providers.anthropic.api_key === '••••1234', 'masked key');
  await api('/api/settings', { method: 'PUT', body: { providers: { anthropic: { api_key: '••••1234', model: 'm2' } } } });
  assert(store.getSetting('providers').anthropic.api_key === 'sk-ant-SECRET1234', 'masked save keeps key');
  const meta = (await api('/api/meta')).data;
  assert(meta.looks.documentary && meta.tts_providers.none, 'meta looks/tts');
  const html = await api('/'); assert(String(html.data).includes('Documentary Studio'), 'index served');
  assert((await api('/static/app.js')).status === 200, 'static js');

  const p = (await api('/api/projects', { method: 'POST', body: { title: 'The First Flight', topic: 'Wright brothers', duration_s: 20, autostart: true } })).data;
  let pr = await waitStatus(p.id, 'awaiting_approval');
  assert(pr.pending.title === 'Approve the beat table' && pr.stage === 'story', 'approval 1');
  assert((await api(`/api/projects/${p.id}/raw?path=beats.md`)).data.toString().startsWith('| #'), 'raw file');
  assert((await api(`/api/projects/${p.id}/raw?path=../../db.json`)).status === 403, 'path traversal blocked');
  await api(`/api/projects/${p.id}/approve`, { method: 'POST', body: { approved: true } });
  pr = await waitStatus(p.id, 'awaiting_approval', 300000);
  // pictures storyboard: confirm before any render
  assert(pr.pending.kind === 'pictures' && /Pictures/.test(pr.pending.summary), 'pictures approval: ' + JSON.stringify(pr.pending));
  let sb = (await api(`/api/projects/${p.id}/storyboard`)).data;
  assert(sb.ready && sb.lines.length === 5 && !sb.approved && sb.waiting, 'storyboard: ' + JSON.stringify(sb).slice(0, 300));
  assert(sb.lines.every((l) => Array.isArray(l.pics)) && sb.lines.some((l) => l.pics.some((x) => x.src && x.exists)), 'storyboard pics');
  const l1 = sb.lines[0], withEl = sb.lines.find((l) => l.pics.some((x) => x.ref !== 'bg' && x.src));
  // add a photo to line 1, replace an element picture on another line
  let pl = await api(`/api/projects/${p.id}/storyboard/place`, { method: 'POST', body: { line: l1.id, sceneIdx: l1.sceneIdx, ref: null, src: 'images/letter.jpg' } });
  assert(pl.status === 200 && pl.data.what === 'new photo', 'add picture: ' + JSON.stringify(pl.data));
  const el = withEl.pics.find((x) => x.ref !== 'bg' && x.src);
  pl = await api(`/api/projects/${p.id}/storyboard/place`, { method: 'POST', body: { line: withEl.id, sceneIdx: withEl.sceneIdx, ref: el.ref, src: 'images/glider.jpg' } });
  assert(pl.status === 200, 'replace picture: ' + JSON.stringify(pl.data));
  assert((await api(`/api/projects/${p.id}/storyboard/place`, { method: 'POST', body: { line: l1.id, ref: null, src: '../../db.json' } })).status === 400, 'place outside blocked');
  assert((await api(`/api/projects/${p.id}/storyboard/place`, { method: 'POST', body: { line: l1.id, ref: null, src: 'images/nope.jpg' } })).status === 400, 'place missing file');
  sb = (await api(`/api/projects/${p.id}/storyboard`)).data;
  assert(sb.lines[0].manual && sb.lines[0].pics.some((x) => x.src === 'images/letter.jpg' && x.own), 'line 1 shows the new photo');
  assert(sb.lines.find((l) => l.id === withEl.id).pics.some((x) => x.src === 'images/glider.jpg'), 'replaced');
  assert((await api(`/api/projects/${p.id}/storyboard/approve`, { method: 'POST' })).data.result === 'resumed', 'pictures approve resumes agent');
  pr = await waitStatus(p.id, 'awaiting_approval', 300000);
  assert(pr.pending.title.includes('draft'), 'approval 3: ' + pr.pending.title);
  assert(pr.pictures_approved_sig && pr.pictures_approved_sig === require('../src/storyboard').signature(agent.projectRoot(pr)), 'signature stored');
  const files = (await api(`/api/projects/${p.id}/files`)).data.map((f) => f.path);
  assert(files.includes('out/draft.mp4') && files.includes('out/contact_sheet.png') && !files.includes('bad.json'), 'files: ' + files.join(','));
  const ev = (await api(`/api/projects/${p.id}/events`)).data.events;
  assert(ev.some((e) => e.kind === 'tool_result' && e.text.includes('invalid JSON')), 'bad json rejected');
  await api(`/api/projects/${p.id}/approve`, { method: 'POST', body: { approved: true, feedback: 'great' } });
  pr = await waitStatus(p.id, 'done', 300000);
  assert(pr.final_video === 'out/final.mp4' && pr.stage === 'done', 'finished');
  const rng = await api(`/api/projects/${p.id}/raw?path=out/final.mp4`, { headers: { range: 'bytes=0-99' } });
  assert(rng.status === 206 && rng.data.length === 100, 'range request');
  // metadata, thumbnail, upload without YouTube
  assert((await api(`/api/projects/${p.id}/metadata/generate`, { method: 'POST' })).data.tags[0] === 'x', 'metadata');
  assert((await api(`/api/projects/${p.id}/thumbnail`, { method: 'POST', body: { seconds: 5 } })).data.path.startsWith('uploads/thumb'), 'thumb');
  assert((await api(`/api/projects/${p.id}/thumbnail`, { method: 'POST', body: { seconds: 999 } })).status === 400, 'thumb past end');
  const up = await api(`/api/projects/${p.id}/youtube-upload`, { method: 'POST' });
  assert(up.status === 400 && /not connected/.test(up.data.error), 'upload needs youtube');
  // multipart upload
  const fd = new FormData(); fd.append('dir', 'uploads'); fd.append('files', new Blob([Buffer.from('hello')]), 'my voice.wav');
  const r = await fetch(`${B}/api/projects/${p.id}/upload`, { method: 'POST', body: fd, headers: { cookie } });
  assert((await r.json()).saved[0] === 'uploads/my voice.wav', 'multipart upload');
  // manual render + edit file
  assert((await api(`/api/projects/${p.id}/file`, { method: 'PUT', body: { path: 'film.json', content: '{bad' } })).status === 400, 'invalid json edit');
  await api(`/api/projects/${p.id}/render`, { method: 'POST', body: { quality: 'draft' } });
  await sleep(500); await waitStatus(p.id, 'done', 120000);
  assert((await api(`/api/projects/${p.id}/events`)).data.events.some((e) => /Rendered out\/draft.mp4/.test(e.text)), 'manual render');
  // ideas + calendar
  const idea = (await api('/api/ideas', { method: 'POST', body: { title: 'Capone', publish_date: '2026-12-05' } })).data;
  await api(`/api/ideas/${idea.id}`, { method: 'PATCH', body: { status: 'research' } });
  assert((await api('/api/ideas/brainstorm', { method: 'POST', body: { theme: 'x' } })).data[0].title === 'Tunguska', 'brainstorm');
  assert((await api('/api/calendar')).data.ideas.length === 1, 'calendar');
  // youtube oauth url uses the request's address
  store.setSetting('youtube', { client_id: 'cid', client_secret: 'sec' });
  const conn = (await api('/api/youtube/connect', { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'studio.example.in' } })).data;
  assert(conn.url.includes(encodeURIComponent('https://studio.example.in/oauth/youtube/callback')), 'redirect uri auto: ' + conn.url);
  const nc = await api('/api/net/check?host=no-such-host.invalid');
  assert(nc.status === 200 && Array.isArray(nc.data.results), 'connection test route: ' + JSON.stringify(nc.data).slice(0, 200));
  const chk = (await api('/api/setup-check')).data;
  console.log(chk.output);
  assert(chk.ok, 'setup check');
  console.log('\nE2E OK  (data in', tmp + ')');
  server.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
