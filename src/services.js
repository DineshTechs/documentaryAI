'use strict';
// Actions shared by the web API and the Telegram bot.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const agent = require('./agent');

function slugify(s) {
  const base = String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'film';
  let slug = base, i = 2;
  while (store.projects().some((p) => p.slug === slug)) slug = `${base}-${i++}`;
  return slug;
}

function createProject(b, autostart = false) {
  const title = String(b.title || '').trim();
  if (!title) throw new Error('Title is required');
  // which channel the film is for (Settings → Channels); an idea brings its own channel
  const channels = require('./channels');
  const idea = b.idea_id ? store.getIdea(b.idea_id) : null;
  b = { ...b, channel_id: channels.exists(b.channel_id) ? b.channel_id : idea && channels.exists(idea.channel_id) ? idea.channel_id : channels.MAIN };
  const chan = channels.get(b.channel_id);
  if (!chan.main && !b.language && chan.language) b = { ...b, language: chan.language };
  // Shorts are Motion Graphics Shorts: a vertical documentary is no longer made
  if (b.kind === 'motion' || b.aspect === '9:16') return createMotion(b.kind === 'motion' ? b : { ...b, kind: 'motion', format: 'short' }, title, autostart);
  const p = store.addProject({
    title, slug: slugify(title), topic: b.topic || title, brief: b.brief || '', duration_s: b.aspect === '9:16' ? Math.min(180, parseInt(b.duration_s || 60, 10)) : parseInt(b.duration_s || 480, 10),
    look: b.look || 'auto', aspect: b.aspect || '16:9', language: b.language || '', provider: b.provider || null, model: b.model || null, idea_id: b.idea_id || null,
    ...(['both', 'script', 'line'].includes(b.picture_strategy) ? { picture_strategy: b.picture_strategy } : {}),
    channel_id: b.channel_id,
  });
  fs.mkdirSync(path.join(agent.projectRoot(p), 'uploads'), { recursive: true });
  store.addEvent(p.id, 'system', 'Film created');
  if (b.idea_id) store.updateIdea(b.idea_id, { project_id: p.id, status: 'production' });
  if (autostart) agent.kickoff(p.id).catch((e) => store.addEvent(p.id, 'error', `Could not start: ${e.message}`));
  return store.getProject(p.id);
}

// a Motion Graphics explainer (src/motion/film.js): Hinglish by default, a Short unless "long" is chosen
function createMotion(b, title, autostart) {
  const S = require('./motion/script');
  const format = b.format === 'long' || b.aspect === '16:9' ? 'long' : 'short';
  const language = S.LANGUAGES.includes(b.language) ? b.language : (require('./motion/film').settings().language || 'Hinglish');
  const chan = require('./channels').get(b.channel_id);
  const theme = require('./channels').run(b.channel_id, () => require('./motion/film').themeNames()).includes(b.theme) ? b.theme : (!chan.main && (chan.theme || chan.brand) ? (chan.theme || 'channel') : ((store.getSetting('motion', {}) || {}).theme || null));
  // "auto" (or 0): the AI gives each film the length its topic needs (Shorts 25-55 s, long videos 3-10 min)
  const auto = b.duration_s == null || b.duration_s === '' || b.duration_s === 'auto' || b.duration_s === 0 || b.duration_s === '0' || b.auto_length === true; // no length given: auto
  const dur = parseInt(b.duration_s, 10) || (format === 'long' ? 240 : 40);
  const p = store.addProject({
    kind: 'motion', channel_id: b.channel_id, title, slug: slugify(title), topic: b.topic || title, brief: b.brief || '', language, idea_id: b.idea_id || null,
    aspect: format === 'long' ? '16:9' : '9:16', duration_s: format === 'long' ? Math.min(600, Math.max(90, dur)) : Math.min(58, Math.max(20, dur)),
    motion: { category: S.CATEGORIES.includes(b.category) ? b.category : 'facts', format, tone: String(b.tone || '').slice(0, 80), theme, auto_length: auto }, stage: 'plan', status: 'idle',
  });
  fs.mkdirSync(path.join(agent.projectRoot(p), 'motion'), { recursive: true });
  store.addEvent(p.id, 'system', `Motion Graphics film created (${language}, ${format === 'long' ? 'long video' : 'Short'}, ${p.motion.category})`);
  if (b.idea_id) store.updateIdea(b.idea_id, { project_id: p.id, status: 'production' });
  if (autostart) require('./motion/film').start(p.id);
  return store.getProject(p.id);
}

function startOrResume(pid) {
  const p = store.getProject(pid);
  if (!p) throw new Error('Film not found');
  if (p.kind === 'motion') {
    if (p.status === 'awaiting_approval') throw new Error('Waiting for your approval - approve or request changes first.');
    if (p.status === 'done') throw new Error('This film is finished. Edit scenes in the Scenes tab, then press Render.');
    return require('./motion/film').start(pid);
  }
  if (p.status === 'awaiting_approval') throw new Error('Waiting for your approval - approve or request changes first.');
  if (agent.isRunning(pid)) return 'already running';
  if (p.status === 'done' || p.stage === 'done') throw new Error('This film is finished. To change something, send the agent a message describing the change (for example "make the intro shorter").');
  if (!store.getMessages(p.id).length) { agent.kickoff(p.id).catch((e) => store.addEvent(p.id, 'error', `Could not start: ${e.message}`)); return 'started'; }
  store.addMessage(p.id, { role: 'user', text: 'Continue where you left off.' });
  store.addEvent(p.id, 'user', 'Continue');
  agent.start(p.id);
  return 'resumed';
}

function notifyUploads(pid, saved, caption = '') {
  if (!saved.length) return;
  store.addEvent(pid, 'system', `Uploaded: ${saved.join(', ')}${caption ? ` (${caption})` : ''}`);
  const note = `The user uploaded these files: ${saved.join(', ')}. Use them where they fit (own photos, a recorded voice-over, music).` +
    (caption ? ` The user's note about them: ${caption}` : '');
  if (agent.isRunning(pid)) agent.RUNNERS.get(Number(pid)).inbox.push(note);
  else store.addMessage(Number(pid), { role: 'user', text: note });
}

function makeFilmFromIdea(iid, autostart = true) {
  const idea = store.getIdea(iid);
  if (!idea) throw new Error('Idea not found');
  if (idea.project_id && store.getProject(idea.project_id)) return store.getProject(idea.project_id);
  return createProject({ title: idea.title, topic: idea.notes || idea.title, idea_id: idea.id, ...(idea.film_type === 'motion' ? { kind: 'motion', category: idea.motion_category, format: idea.motion_format } : {}) }, autostart);
}

const safeFilename = (name) => String(name || 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 120);

module.exports = { slugify, createProject, startOrResume, notifyUploads, makeFilmFromIdea, safeFilename };
