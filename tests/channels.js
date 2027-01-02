#!/usr/bin/env node
'use strict';
// Several channels: each film and idea belongs to one; a channel has its own niche, language, colours, voice,
// ideas queue, autopilot schedules, publish slots, YouTube login and alerts.
const fs = require('fs'), path = require('path'), os = require('os');
Object.assign(process.env, { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-')), APP_PASSWORD: 'pw', TELEGRAM_DISABLED: '1', MONGODB_URI: '' });
const store = require('../src/store'), llm = require('../src/llm');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };

(async () => {
  await store.init();
  store.setSetting('channel', { name: 'Documentary Channel', language: 'Hindi', style: 'Hindi documentaries on history' });
  store.setSetting('tts', { provider: 'aiawaaz', aiawaaz_voice: 'MAINVOICE' });
  store.setSetting('providers', { gemini: { api_key: 'k', model: 'g' } });
  store.setSetting('llm_priority', ['gemini']);
  const prompts = [];
  llm.chat = async (pr, m, sys, msgs) => { prompts.push(msgs[0].content || ''); return { text: JSON.stringify({ title: 'EMI ka sach', notes: 'how EMIs work' }), usage: {} }; };
  const channels = require('../src/channels'), services = require('../src/services'), autopilot = require('../src/autopilot'), tts = require('../src/tts'), youtube = require('../src/youtube');
  require('../src/agent').kickoff = async () => true; // the films are not really made here

  assert(channels.list().length === 1 && channels.list()[0].name === 'Documentary Channel', 'the main channel is your existing channel');
  const pe = channels.add({ name: 'Paisa Explained', niche: 'everyday money in numbers, concepts only', makes: { motion: true, shorts: true, documentary: false }, language: 'Hinglish',
    brand: { y: '#00AAFF', ink: '#111111' }, voice: { provider: 'elevenlabs', voice: 'GEORGE' }, alerts: 'all' });
  assert(pe.id === 'paisa-explained' && pe.makes.shorts && !pe.makes.documentary && pe.brand.y === '#00AAFF', 'a new channel with its niche, what it makes, colours and voice');

  // the work of a film runs in its channel: profile, voice and colours follow
  assert(tts.settings().aiawaaz_voice === 'MAINVOICE' && channels.profile().name === 'Documentary Channel', 'outside a channel: the main voice and profile');
  channels.run(pe.id, () => {
    assert(tts.settings().provider === 'elevenlabs' && tts.settings().elevenlabs_voice === 'GEORGE', "inside the channel: the channel's own voice");
    assert(channels.profile().name === 'Paisa Explained' && /money/.test(channels.profile().style), "inside the channel: its name and niche for the prompts");
    assert(require('../src/motion/film').themeNames().includes('channel'), "the channel's colours are a theme");
  });

  // films and ideas
  const f = services.createProject({ kind: 'motion', format: 'short', title: 'Rule of 72', channel_id: pe.id }, false);
  assert(f.channel_id === pe.id && f.language === 'Hinglish' && f.motion.theme === 'channel', 'a film of the channel: its language and colours by default');
  const d = services.createProject({ title: 'Netaji', aspect: '16:9' }, false);
  assert(d.channel_id === 'main', 'no channel given: the main channel');
  const i1 = store.addIdea({ title: 'Credit card ka jaal', notes: 'n', status: 'idea', film_type: 'motion', motion_format: 'short', channel_id: pe.id, pos: 1 });
  store.addIdea({ title: 'Gumnami Baba', notes: 'n', status: 'idea', film_type: 'motion', motion_format: 'short', pos: 2 });
  const q1 = autopilot.shortsStatus(pe.id).queue.rows.filter((r) => r.idea).map((r) => r.idea.title), q0 = autopilot.shortsStatus().queue.rows.filter((r) => r.idea).map((r) => r.idea.title);
  assert(q1.join() === 'Credit card ka jaal' && q0.join() === 'Gumnami Baba', 'each channel has its own Shorts queue');
  const fromIdea = services.createProject({ title: 'x', idea_id: i1.id, kind: 'motion', format: 'short' }, false);
  assert(fromIdea.channel_id === pe.id, "a film made from an idea goes to the idea's channel");
  store.updateIdea(i1.id, { project_id: null, status: 'idea' }); store.deleteProject(fromIdea.id);

  // own schedules
  autopilot.saveShorts({ times: '08:00, 14:00', publish_times: '11:00, 18:00', upload: 'schedule', category: 'money', enabled: true }, pe.id);
  autopilot.saveShorts({ times: '09:00', publish_times: '12:30', enabled: false });
  assert(autopilot.shortsSettings(pe.id).per_day === 2 && autopilot.shortsSettings(pe.id).enabled && !autopilot.shortsSettings().enabled, 'Shorts schedules are saved per channel');
  autopilot.save({ film_type: 'motion', enabled: false }, pe.id);
  assert(autopilot.settings(pe.id).film_type === 'motion' && autopilot.settings().film_type === 'documentary', 'films autopilot per channel');
  const sp = await autopilot.runNow('manual', 'shorts', pe.id);
  assert(sp.channel_id === pe.id && sp.autopilot.line === 'shorts' && sp.title === 'Credit card ka jaal', `"Make one now" for the channel made #${sp.id} from its own queue`);
  assert(autopilot.shortsStatus(pe.id).runs.length === 1 && autopilot.shortsStatus().runs.length === 0, 'runs are counted per channel');
  // the queue empty: the AI uses the channel's niche
  const sp2 = await autopilot.runNow('manual', 'shorts', pe.id);
  assert(/everyday money in numbers/.test(prompts[prompts.length - 1]) && /Paisa Explained/.test(prompts[prompts.length - 1]) && sp2.channel_id === pe.id, "queue empty: a new topic in the channel's own niche");
  // the films line of a channel that makes only Motion Graphics makes a Motion Graphics film
  store.addIdea({ title: 'Inflation explained long', notes: 'n', status: 'idea', channel_id: pe.id, pos: 3 });
  const lf = await autopilot.runNow('manual', 'films', pe.id);
  assert(lf.kind === 'motion' && lf.aspect === '16:9' && lf.channel_id === pe.id, "a channel without documentaries gets long Motion Graphics from its films autopilot");

  // publish slots per channel: the same time on two channels is fine
  const base = new Date(Date.now() + 3 * 86400e3);
  const main1 = services.createProject({ kind: 'motion', format: 'short', title: 'main short' }, false);
  const slotA = autopilot.nextPublishSlot(autopilot.shortsSettings(pe.id), sp.id, base);
  youtube.saveMeta(sp.id, { publish_at: slotA.at.toISOString() });
  autopilot.saveShorts({ publish_times: slotA.time }, 'main');
  const slotM = autopilot.nextPublishSlot(autopilot.shortsSettings(), main1.id, base), slotA2 = autopilot.nextPublishSlot(autopilot.shortsSettings(pe.id), sp2.id, base);
  assert(`${slotM.day} ${slotM.time}` === `${slotA.day} ${slotA.time}` && `${slotA2.day} ${slotA2.time}` !== `${slotA.day} ${slotA.time}`, 'publish slots are per channel');

  // YouTube login per channel
  store.setSetting('youtube', { client_id: 'c', client_secret: 's', refresh_token: 'r', access_token: 'MAIN', expires_at: Date.now() / 1000 + 999 });
  assert(youtube.accountFor(f) === pe.id && youtube.accountFor(d) === 'main', 'uploads go to the film\'s channel');
  let err = ''; try { await youtube.accessToken(pe.id); } catch (e) { err = e.message; }
  assert(/Paisa Explained" is not connected/.test(err), 'a channel without a login is never uploaded to the main channel');
  store.setSetting(`youtube_ch_${pe.id}`, { refresh_token: 'r2', access_token: 'PAISA', expires_at: Date.now() / 1000 + 999, channel_title: 'Paisa Explained' });
  assert((await youtube.accessToken(pe.id)) === 'PAISA' && youtube.connectedAs(pe.id), "the channel's own login is used");

  // auto-fill: the queues of a channel are topped up from today's trends, in its niche, never repeating
  const T = require('../src/trends');
  T.googleTrends = async () => [{ title: 'RBI repo rate', news: ['RBI keeps repo rate'] }, { title: 'IPL auction', news: [] }];
  T.googleNews = async () => [{ title: 'Petrol price cut by ₹2' }]; T.wikipediaTop = async () => [{ title: 'Inflation' }];
  let ytOpts = null;
  T.youtubePopular = async (geo, q, opts) => { ytOpts = { q, ...opts }; return [{ title: 'SIP vs FD: 10 saal baad kaun jeeta?', channel: 'Money Shorts', views: 2400000, theme: true }, { title: 'Big match highlights', channel: 'Sports' }]; };
  let asked = '';
  llm.chat = async (pr, m, sys, msgs) => { asked = msgs[0].text || msgs[0].content || ''; return { text: JSON.stringify({ ideas: [{ title: 'Repo rate badla, aapki EMI kitni badli?', notes: 'EMI maths', why_now: 'RBI repo rate', category: 'money' }, { title: 'Credit card ka jaal', notes: 'dup' }, { title: 'Petrol ₹2 sasta: kiska kitna?', notes: 'breakdown', why_now: 'price cut' }] }), usage: {} }; };
  assert(pe.autofill.enabled && pe.autofill.keep === 6 && !channels.get('main').autofill.enabled, 'new channels fill their queue from trends by default (main: off)');
  const fr = await require('../src/ideafill').fill(pe.id, { force: true });
  const added = store.ideas().filter((i) => i.auto === 'trends' && i.channel_id === pe.id);
  assert(fr.added === 2 && fr.lines.length === 2 && added.every((i) => i.film_type === 'motion' && ['short', 'long'].includes(i.motion_format)), `auto-fill added ${fr.added} Motion Graphics ideas for this channel (it checks both of its queues: long videos and Shorts)`);
  assert(!added.some((i) => i.title === 'Credit card ka jaal'), 'an idea already made or queued is not added again');
  assert(/everyday money in numbers/.test(asked) && /RBI repo rate/.test(asked) && /Petrol price cut/.test(asked), "the AI gets the channel's niche and today's trend lists");
  assert(/SIP vs FD: 10 saal baad kaun jeeta\? — Money Shorts — 2\.4M views/.test(asked) && /Big match highlights/.test(asked) && ytOpts.q === 'everyday money in numbers', "and YouTube: the most watched videos in its niche (with views) and today's trending videos");
  const again = await require('../src/ideafill').fill(pe.id);
  assert(again.lines.every((x) => x.later || x.added === 0), 'not filled again within a few hours');

  // the web API
  require('../src/server').listen(8792, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 300));
  let cookie = '';
  const api = async (u, o = {}) => {
    const r = await fetch('http://127.0.0.1:8792' + u, { method: o.method || 'GET', headers: { cookie, ...(o.body ? { 'content-type': 'application/json' } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('ds_session')) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  await api('/api/login', { method: 'POST', body: { password: 'pw' } });
  const ls = (await api('/api/channels')).data;
  assert(ls.length === 2 && ls[1].youtube.connected && ls[1].films >= 3, 'GET /api/channels: channels with login and counts');
  const nc = (await api('/api/channels', { method: 'POST', body: { name: 'Science Shorts', niche: 'science in numbers', makes: { shorts: true } } })).data;
  assert(nc.id === 'science-shorts', 'POST /api/channels adds a channel');
  const sh = (await api(`/api/shorts-autopilot?channel=${nc.id}`)).data;
  assert(sh.channel === nc.id && !sh.settings.enabled, "a new channel's Shorts schedule starts off");
  const idea = (await api('/api/ideas', { method: 'POST', body: { title: 'Light ki speed', channel_id: nc.id, film_type: 'motion', motion_format: 'short' } })).data;
  assert(idea.channel_id === nc.id, 'ideas can be added to a channel');
  if (!process.env.CH_HOLD) await api(`/api/channels/${nc.id}`, { method: 'DELETE' });
  if (!process.env.CH_HOLD) assert(!channels.exists(nc.id) && store.getIdea(idea.id).channel_id === 'main', 'removing a channel moves its ideas to the main channel (nothing deleted)');

  if (process.env.CH_HOLD) { console.log('HOLD'); await new Promise((r) => setTimeout(r, +process.env.CH_HOLD)); }
  await store.close();
  console.log('CHANNELS OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
