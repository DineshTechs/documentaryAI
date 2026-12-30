'use strict';
// Ideas & calendar: queue order, keeping each idea's column in step with its film, and spotting duplicates.
// Columns: idea (the queue autopilot takes from, in order) · research (also queued) · production · scheduled · published
const store = require('./store');

const QUEUED = ['idea', 'research', ''];
const byPos = (a, b) => (a.pos ?? 1e12) - (b.pos ?? 1e12) || (a.created || 0) - (b.created || 0);
function nextPos() { return Math.max(0, ...store.ideas().map((i) => +i.pos || 0)) + 1; }
// every idea gets a place in the queue order (older installs: by date added)
function ensurePos() {
  const missing = store.ideas().filter((i) => i.pos == null);
  if (!missing.length) return;
  let n = nextPos();
  for (const i of [...missing].sort((a, b) => (a.created || 0) - (b.created || 0))) store.updateIdea(i.id, { pos: n++ });
}
function reorder(ids) {
  ensurePos();
  const list = ids.map(Number).filter((id) => store.getIdea(id));
  list.forEach((id, k) => store.updateIdea(id, { pos: k + 1 }));
  let n = list.length + 1;
  for (const i of store.ideas().sort(byPos)) if (!list.includes(i.id)) store.updateIdea(i.id, { pos: n++ });
}

// the column an idea belongs in, from its film: making it → production; finished → scheduled (until YouTube
// publishes it) → published. Ideas without a film keep the column you gave them, except "in production" or
// "scheduled" with no film and no date, which go back to the queue.
function wantStatus(i) {
  if (i.project_id) {
    const p = store.getProject(i.project_id);
    if (!p) return { status: i.status === 'published' ? 'published' : 'idea', project_id: null };
    if (p.status !== 'done' && p.stage !== 'done') return { status: 'production' };
    const m = store.getMeta(p.id) || {};
    if (m.youtube_id) {
      const at = Date.parse(m.publish_at || '');
      if (at && at > Date.now()) return { status: 'scheduled' };
      if (m.privacy === 'private' && !at) return { status: 'scheduled' };
      return { status: 'published' };
    }
    return { status: 'scheduled' };
  }
  if (!i.manual_status && ['production', 'scheduled'].includes(i.status) && !i.publish_date) return { status: 'idea' };
  return {};
}
function tidy(force = false) {
  ensurePos();
  const changes = [];
  for (const i of store.ideas()) {
    const w = wantStatus(i);
    if (!force && i.manual_status && !i.project_id) continue;
    const f = {};
    if (w.status && w.status !== (i.status || 'idea')) f.status = w.status;
    if ('project_id' in w && w.project_id !== i.project_id) f.project_id = w.project_id;
    if (f.status && QUEUED.includes(f.status) && !QUEUED.includes(i.status || 'idea')) f.pos = nextPos();
    if (Object.keys(f).length) { store.updateIdea(i.id, f); changes.push({ id: i.id, title: i.title, from: i.status, to: f.status || i.status }); }
  }
  return changes;
}

// similar titles (the same subject twice): shared meaningful words, in any language
const STOP = new Set('what is the and how why who was are this that with from for into your will their about kya hai aur kaise kyon kyun ki ke ka ko se mein par bhi'.split(' '));
const words = (t) => new Set(String(t || '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w)));
function similar(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  let same = 0; for (const w of A) if (B.has(w)) same++;
  return same >= Math.max(1, Math.ceil(Math.min(A.size, B.size) * 0.5));
}

function board() {
  tidy();
  const list = store.ideas();
  let plan = [];
  try { plan = require('./autopilot').queue(12).rows; } catch (_) {}
  const slotOf = new Map(plan.filter((r) => r.idea).map((r, k) => [r.idea.id, { slot: r.slot, n: k + 1 }]));
  return [...list].sort(byPos).map((i) => {
    const p = i.project_id ? store.getProject(i.project_id) : null;
    const m = p ? store.getMeta(p.id) || {} : {};
    const dup = list.find((o) => o.id !== i.id && o.status !== 'published' && i.status !== 'published' && similar(i.title, o.title));
    return { ...i, queue: slotOf.get(i.id) || null, dup_of: dup ? { id: dup.id, title: dup.title } : null,
      film: p ? { id: p.id, status: p.status, stage: p.stage, publish_at: m.publish_at || null, youtube_id: m.youtube_id || null } : null };
  });
}
module.exports = { board, tidy, reorder, nextPos, ensurePos, similar, byPos, QUEUED };
