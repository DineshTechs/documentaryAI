'use strict';
// The film-making agent. It works only through safe, structured tools (no shell commands), so it can run on
// ordinary web hosting: research, Wikimedia Commons images, narration voice, film.json, renders, reviews, approvals.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const llm = require('./llm');
const eta = require('./eta');
const youtube = require('./youtube');
const tts = require('./tts');
const research = require('./research');
const media = require('./media');
const ff = require('./renderer/ffmpeg');
const { runJob } = require('./renderer');
const config = require('./config');

const STAGES = ['story', 'voice', 'images', 'scene', 'review', 'render', 'done'];
const MAX_TOOL_OUTPUT = 12000;
const KEEP_FULL_RECENT = 24;
const KEEP_IMAGES = 2;
const GUIDE = fs.readFileSync(path.join(__dirname, 'GUIDE.md'), 'utf8');

const projectRoot = (p) => path.join(config.PROJECTS_DIR, p.slug);

function safePath(p, rel, write = false) {
  const root = path.resolve(projectRoot(p));
  const cand = path.resolve(root, String(rel || '.').replace(/^\/+/, ''));
  if (cand === root || cand.startsWith(root + path.sep)) {
    if (write && path.basename(cand).startsWith('.')) throw new Error('Hidden files cannot be written.');
    return cand;
  }
  throw new Error(`Path "${rel}" is outside the film's workspace`);
}

const clip = (s, n = MAX_TOOL_OUTPUT) => {
  s = String(s ?? '');
  return s.length <= n ? s : `${s.slice(0, n / 2)}\n\n… [${s.length - n} characters cut] …\n\n${s.slice(-n / 2)}`;
};

// ---------------------------------------------------------------- tools
const TOOLS = [
  { name: 'read_file', description: 'Read a text file from the film workspace (script.md, beats.md, film.json, credits.md, …).',
    parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' } }, required: ['path'] } },
  { name: 'write_file', description: 'Create or overwrite a text file in the film workspace (script.md, beats.md, sources.md, film.json).',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'edit_file', description: 'Replace one exact, unique occurrence of old_text with new_text in a workspace file. Best for small changes to film.json.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } },
  { name: 'list_files', description: 'List files in the workspace (or a sub-folder) with sizes.',
    parameters: { type: 'object', properties: { path: { type: 'string' } } } },
  { name: 'web_search', description: 'Search the web (or Wikipedia when no search key is set) for research and fact-checking.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'web_fetch', description: 'Read a web page as text (Wikipedia pages come back as clean text).',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'find_picture', description: 'ONE step: search Wikimedia Commons, then Openverse, then every other picture service that is set up (Unsplash, Pexels, Pixabay, NASA) for a picture of something and download the best free match into images/ (credit added automatically). Long searches are shortened automatically until something is found. Use this for most pictures instead of search + download; use commons_search only when you need to choose between several results.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'what the picture shows: a name, place, object, event or year (English works best)' }, save_as: { type: 'string', description: 'short file name without extension' }, tall: { type: 'boolean', description: 'prefer portrait pictures (Shorts)' } }, required: ['query'] } },
  { name: 'commons_search', description: 'Search Wikimedia Commons for freely licensed archive photos, maps, documents and paintings. Returns titles, sizes, licences, authors, dates and descriptions.',
    parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
  { name: 'commons_download', description: 'Download a Wikimedia Commons file (exact title from commons_search) into images/. Only free licences are allowed. The credit is added to credits.md automatically.',
    parameters: { type: 'object', properties: { title: { type: 'string' }, save_as: { type: 'string', description: 'short file name without extension, e.g. wright_brothers' } }, required: ['title'] } },
  { name: 'openverse_search', description: 'Search Openverse (hundreds of millions of openly licensed photos from Flickr, museums, archives) when Commons has too few good images. Only licences that allow commercial use and changes are returned. aspect: "wide", "tall" or "square".',
    parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' }, aspect: { type: 'string' } }, required: ['query'] } },
  { name: 'openverse_download', description: 'Download an Openverse image (id from openverse_search) into images/. The credit is added to credits.md automatically.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, save_as: { type: 'string', description: 'short file name without extension' } }, required: ['id'] } },
  { name: 'stock_video_search', description: 'Search free video clips: Wikimedia Commons videos and the Internet Archive (real archive footage and old newsreels, public domain/free licences: the real thing for history), NASA (space, aviation, Earth), and Pexels/Pixabay stock b-roll if keys are set. Results show the source, year, licence and what it shows. Use archive footage only for what it really shows; use stock b-roll only for generic scenes. orientation: "landscape" (16:9 films) or "portrait" (Shorts).',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'in English, concrete: e.g. "old propeller plane flying", "sand dunes wind"' }, orientation: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
  { name: 'stock_video_download', description: 'Download a clip (id from stock_video_search, e.g. "archive:…", "commons:…", "nasa:…", "pexels:123") into videos/. Returns its length in seconds. Use it as a scene background {"video": "videos/x.mp4"} or a "clip" element. Credit added automatically.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, save_as: { type: 'string' } }, required: ['id'] } },
  { name: 'plan_pictures', description: 'Read the WHOLE script once: the AI lists the visual subjects of the film (people, places, events, objects, ideas, era) with the lines each covers, and a pool of pictures is downloaded per subject (picture_plan.json; shots.md is rewritten with the pictures each line can use). Run it in the Images stage once film.json has the narration. Takes a few minutes.',
    parameters: { type: 'object', properties: {} } },
  { name: 'review_visuals', description: 'Check that every narration line SHOWS what it talks about: lists, per line, the pictures on screen while it is spoken and marks lines where they are unrelated or only generic, with a search query for the right picture. Run it after building the scenes and before render_draft, and fix every weak line (find and place the matching image, map or diagram so it appears on that line).',
    parameters: { type: 'object', properties: {} } },
  { name: 'tts_generate', description: 'Generate the narration audio for lines in film.json (narration ids) with the voice configured in Settings. Writes audio/<id>.mp3. Skips lines that already have audio unless force is true (use force after changing a line). Returns each line\'s length in seconds.',
    parameters: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, description: 'line ids; omit for all lines' },
      force: { type: 'boolean', description: 'Regenerate lines that already have audio. Lines whose text and voice did not change are kept anyway (saves voice credits).' } } } },
  { name: 'audio_silences', description: 'Find the pauses in an uploaded voice recording (to split it into narration lines).',
    parameters: { type: 'object', properties: { path: { type: 'string' }, min_silence: { type: 'number', description: 'seconds, default 0.45' } }, required: ['path'] } },
  { name: 'split_audio', description: 'Cut a recording into narration line files audio/<id>.mp3 at the given times (seconds). cuts has one fewer entry than ids.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, cuts: { type: 'array', items: { type: 'number' } }, ids: { type: 'array', items: { type: 'string' } } }, required: ['path', 'cuts', 'ids'] } },
  { name: 'check_film', description: 'Validate film.json and show the timing of every scene (start, length, lines). Run after every change to film.json.',
    parameters: { type: 'object', properties: {} } },
  { name: 'render_stills', description: 'Render single frames as PNG to review. times: seconds ("12.5"), a scene id ("s3" = 60% into it) or "s3@2.5". Then look at them with view_image.',
    parameters: { type: 'object', properties: { times: { type: 'array', items: { type: 'string' } } }, required: ['times'] } },
  { name: 'make_thumbnails', description: 'Render 2-3 designed YouTube thumbnails (1280x720, out/thumb_N.png) from the film photos: big 2-5 word text with one highlighted word, optional red circle/arrow on the point of interest, optional badge. The first one becomes the upload thumbnail; the user can pick another in Publish. View them with view_image.',
    parameters: { type: 'object', properties: { variants: { type: 'array', items: { type: 'object', properties: {
      image: { type: 'string', description: 'images/… photo' }, text: { type: 'string', description: '2-5 words, curiosity, not the title' },
      highlight: { type: 'string', description: 'word(s) to colour' }, side: { type: 'string', enum: ['left', 'right'], description: 'where the text goes' },
      focus: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, description: 'point of interest in the photo, 0-1' },
      circle: { type: 'boolean' }, arrow: { type: 'boolean' }, badge: { type: 'string' }, color: { type: 'string', enum: ['yellow', 'red', 'white', 'orange', 'cyan'] }, zoom: { type: 'number' } },
      required: ['image', 'text'] } } }, required: ['variants'] } },
  { name: 'render_contact_sheet', description: 'Render a grid of evenly spaced frames from the whole film (out/contact_sheet.png) for a quick visual review. Then view_image it.',
    parameters: { type: 'object', properties: { count: { type: 'integer', description: 'frames, default 12' } } } },
  { name: 'render_draft', description: 'Render a fast low-resolution draft with sound (default the first 30 s) to out/draft.mp4 for the user to approve.',
    parameters: { type: 'object', properties: { from: { type: 'number' }, to: { type: 'number' } } } },
  { name: 'render_final', description: 'Render the final 1080p film with audio and captions: out/final.mp4, out/final.srt, out/chapters.txt. Unchanged scenes are reused from earlier renders.',
    parameters: { type: 'object', properties: {} } },
  { name: 'view_image', description: 'Look at an image (rendered still, contact sheet, downloaded photo) to review it.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'set_stage', description: 'Tell the app which stage you are in: story, voice, images, scene, review, render.',
    parameters: { type: 'object', properties: { stage: { type: 'string', enum: STAGES.slice(0, -1) }, note: { type: 'string' } }, required: ['stage'] } },
  { name: 'request_approval', description: 'Pause and ask the user to approve (beat table, look, 30-second draft) or decide something. Work stops until they answer; the answer comes back as this tool\'s result. List the files to show them.',
    parameters: { type: 'object', properties: { title: { type: 'string' }, summary: { type: 'string', description: 'markdown' }, files: { type: 'array', items: { type: 'string' } },
      kind: { type: 'string', enum: ['pictures', 'other'], description: '"pictures" = ask the user to confirm the picture for every narration line in the Pictures tab (required before rendering)' } }, required: ['title', 'summary'] } },
  { name: 'finish', description: 'Call when the final film is rendered.',
    parameters: { type: 'object', properties: { summary: { type: 'string' }, video: { type: 'string' }, srt: { type: 'string' } }, required: ['summary', 'video'] } },
];

const filmLanguage = (p) => p.language || require('./channels').profile().language || 'English';
function languageRules(lang) {
  if (/hinglish/i.test(lang)) return `- Narration: natural spoken Hinglish, the way Indian YouTubers talk: Hindi sentences with common English words
  (technology, science, numbers, names). Write Hindi words in Devanagari and English words in English letters, e.g.
  "1903 में Wright brothers ने पहली powered flight की।"
- On-screen text (titles, labels, stamps, notes): short; Hindi in Devanagari or English, whichever reads faster.
- script.md, captions and narration lines use the same mix. Research can be in English.`;
  if (/hindi|हिन्दी|हिंदी/i.test(lang)) return `- Narration: simple, spoken Hindi (not formal/Sanskritised), written in Devanagari. Keep well-known English
  names and terms (Wright brothers, airplane) as people say them, in Devanagari (राइट ब्रदर्स) or English letters.
- On-screen text (titles, labels, stamps, notes): Hindi in Devanagari; dates and numbers in digits.
- Write numbers as digits (1903, 12 सेकंड) so the voice reads them correctly. Research can be in English.
- Never write a Hindi word in English letters ("फ़र्क़", not "fark") and never mix scripts inside one word ("लोककथाओं",
  not "Folkकथाओं"): the voice mispronounces both. English words stay whole (AI, Wright brothers).`;
  return `- Narration and on-screen text in ${lang}.`;
}

// Is the script written in the film's language? Checked by the writing system (Hindi = Devanagari, etc.).
const SCRIPTS = [[/hindi|हिन्दी|हिंदी|marathi|nepali|bhojpuri|maithili|sanskrit/i, /\p{Script=Devanagari}/u, 'Devanagari'],
  [/bengali|bangla|assamese/i, /\p{Script=Bengali}/u, 'Bengali'], [/tamil/i, /\p{Script=Tamil}/u, 'Tamil'], [/telugu/i, /\p{Script=Telugu}/u, 'Telugu'],
  [/gujarati/i, /\p{Script=Gujarati}/u, 'Gujarati'], [/punjabi/i, /\p{Script=Gurmukhi}/u, 'Gurmukhi'], [/kannada/i, /\p{Script=Kannada}/u, 'Kannada'],
  [/malayalam/i, /\p{Script=Malayalam}/u, 'Malayalam'], [/urdu|arabic/i, /\p{Script=Arabic}/u, 'Arabic']];
function wrongLanguage(root, lang) {
  if (/hinglish/i.test(lang)) return null; // mixed on purpose
  let txt = '';
  try { txt = fs.readFileSync(path.join(root, 'script.md'), 'utf8').replace(/^#.*$/gm, '').replace(/^\|.*$/gm, ''); } catch (_) { return null; }
  const letters = txt.match(/\p{L}/gu) || [];
  if (letters.length < 200) return null;
  const want = SCRIPTS.find(([re]) => re.test(lang));
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length / letters.length;
  if (want) { const share = letters.filter((c) => want[1].test(c)).length / letters.length; return share < 0.5 ? `mostly ${latin > 0.5 ? 'English' : 'another'} letters, but the film language is ${lang} (${want[2]} script)` : null; }
  if (/english/i.test(lang) && latin < 0.5) return `not in English letters, but the film language is ${lang}`;
  return null;
}

const fmtLen = (s) => (s >= 120 ? `${Math.round(s / 6) / 10} minutes` : `${s} seconds`);
const targetWords = (p) => Math.round((p.duration_s || 90) * 2.5);
const wordCount = (t) => (String(t || '').replace(/^#.*$/gm, '').replace(/\|/g, ' ').match(/[\p{L}\p{M}\p{N}]+/gu) || []).length;
// Narration words in script.md (lines that look like a table or headings are skipped)
function scriptWords(root) {
  try { return wordCount(fs.readFileSync(path.join(root, 'script.md'), 'utf8').split('\n').filter((l) => !/^\s*(\||#|-{3,}|>)/.test(l)).join('\n')); } catch (_) { return 0; }
}

// What is already done, read from the workspace and the film's history (so a resume never starts over)
function progressReport(p) {
  const root = projectRoot(p);
  const ex = (f) => { try { return fs.statSync(path.join(root, f)); } catch (_) { return null; } };
  const ls = (d, re = /./) => { try { return fs.readdirSync(path.join(root, d)).filter((f) => !f.startsWith('.') && re.test(f)); } catch (_) { return []; } };
  const lines = [];
  for (const f of ['script.md', 'beats.md', 'sources.md']) { const st = ex(f); if (st && st.size > 20) lines.push(`- ${f}: written (${Math.round(st.size / 100) / 10} KB)`); }
  let film = null; try { film = JSON.parse(fs.readFileSync(path.join(root, 'film.json'), 'utf8')); } catch (_) { /* none yet */ }
  if (film) {
    const nar = film.narration || [];
    lines.push(`- film.json: ${nar.length} narration lines, ${(film.scenes || []).length} scenes${film.look ? `, look "${film.look}"` : ''}`);
    if (nar.length) {
      let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(root, 'audio', '.tts.json'), 'utf8')); } catch (_) {}
      const t = tts.settings(), voiceKey = `${t.provider}:${t[`${t.provider}_voice`] || ''}`;
      const sig = (l) => require('crypto').createHash('sha1').update(`${voiceKey}\n${l.text}`).digest('hex').slice(0, 16);
      const done = nar.filter((l) => ex(l.audio || `audio/${l.id}.mp3`) && (!meta[l.id] || meta[l.id] === sig(l))).length;
      lines.push(`- Voice: ${done} of ${nar.length} lines have up-to-date audio${done === nar.length ? ' (voice stage done; tts_generate would reuse them anyway)' : ''}`);
    }
  }
  const imgs = ls('images', /\.(jpe?g|png|webp|gif)$/i);
  if (imgs.length) lines.push(`- images/: ${imgs.length} downloaded (${imgs.slice(0, 12).join(', ')}${imgs.length > 12 ? ', …' : ''})`);
  const ups = ls('uploads');
  if (ups.length) lines.push(`- uploads/ (user's files): ${ups.slice(0, 10).join(', ')}${ups.length > 10 ? ', …' : ''}`);
  const outs = ls('out', /\.(mp4|png|jpg|srt)$/i);
  if (outs.length) lines.push(`- out/: ${outs.slice(0, 12).join(', ')}${outs.length > 12 ? ', …' : ''}`);
  const approved = (p.approved || []).map((a) => `"${a.title}"`);
  if (!approved.length) {
    // older films: read approvals from the activity history
    let lastAsk = null;
    for (const ev of store.getEvents(p.id) || []) {
      if (ev.kind === 'approval') lastAsk = ev.text;
      else if (ev.kind === 'user' && /^Approved/.test(ev.text || '') && lastAsk) { approved.push(`"${lastAsk}"`); lastAsk = null; }
    }
  }
  if (approved.length) lines.push(`- Approved by the user: ${approved.join(', ')}`);
  if (!lines.length) return '';
  return `\n## Work already done (read from the workspace just now)
Current stage: ${p.stage || 'story'}
${lines.join('\n')}
REUSE this work. Do not redo a finished stage, re-research, re-write approved files, re-download images that exist,
or ask again for an approval already given, unless the user asks for a change or something is actually broken.
When resuming, check the files (list_files / read_file) and continue from the first unfinished step.
tts_generate and the renders reuse unchanged lines and scenes automatically, so calling them again is cheap.\n`;
}

function systemPrompt(p) {
  const channel = require('./channels').profile();
  const t = tts.settings();
  return `You are the film-making agent inside "Documentary Studio", a web app for a YouTube documentary channel.
You research, write and direct short narrated documentary films, then render them with the built-in renderer.
You work only through your tools. Follow the guide below closely.

## This film
- Title: ${p.title}
- Topic / angle: ${p.topic || p.title}
- Brief: ${p.brief || '(none)'}
- Target length: about ${fmtLen(p.duration_s || 90)} (≈ ${targetWords(p)} words of narration). Reach it: a film much
  shorter than this is not finished. ${(p.duration_s || 90) >= 240 && p.aspect !== '9:16' ? `Plan ${Math.max(3, Math.min(8, Math.round((p.duration_s || 90) / 90)))} chapters of about ${Math.round((p.duration_s || 90) / Math.max(3, Math.min(8, Math.round((p.duration_s || 90) / 90))) / 6) / 10} min each, and EXPLAIN (see "Explain, don't just tell").` : ''}
- Look: ${p.look && p.look !== 'auto' ? p.look : 'choose the best look for the subject'}
- Picture strategy: ${(() => { const st = require('./pictureplan').strategyOf(p); return st === 'line'
    ? 'LINE BY LINE: write shots.md and search a specific picture for every narration line (as in the guide).'
    : st === 'script'
      ? 'WHOLE SCRIPT: in the Images stage call plan_pictures (it reads the whole script, downloads a picture pool per subject and writes shots.md). Use those pictures for every line; do not search line by line. Only for subjects where nothing was found, search broader words (the person, place, era, a map).'
      : 'BOTH: in the Images stage first call plan_pictures (whole-script picture pool per subject, shots.md), then search line by line only where a line needs something more specific or got no pool picture. Then add video clips as usual.'; })()}
- Format: ${p.aspect || '16:9'}${p.aspect === '9:16' ? `
- THIS IS A YOUTUBE SHORT (vertical 1080x1920, watched on phones). Rules:
  - Hard limit 3 minutes (YouTube only counts vertical videos up to 3 min as Shorts); aim for the target length above.
  - Hook in the first 1-2 seconds: start on the most surprising fact or image, no title card first.
  - One idea per 2-4 seconds; fast cuts; big bold text (size 0.07+), few words per screen.
  - Keep text and faces in the middle: x 0.1-0.85, y 0.15-0.7 (YouTube's buttons cover the right edge and the bottom).
  - Photos should fill most of the frame (w 0.7-0.9); use one photo per scene rather than a busy board.
  - End with a line that makes people want to rewatch or comment. No "subscribe".` : ''}
- Workspace files: film.json, script.md, beats.md, sources.md, credits.md, images/, videos/ (stock clips), audio/, uploads/ (the user's own files), out/
${progressReport(p)}
## Channel
- Name: ${channel.name || '(not set)'}; style and audience: ${channel.style || '(not set)'}${(channel.recent_titles || []).length ? `\n- Recent videos on the channel (match their style; don't repeat them): ${channel.recent_titles.slice(0, 12).join(' | ')}` : ''}

## Language of this film: ${filmLanguage(p)}
The topic and notes may be written in English (e.g. a hook from a trending idea): always TRANSLATE them; never copy
English sentences into the narration of a film in another language.
The film language is ONLY for what the audience hears and reads: narration lines, script.md, captions and on-screen
text${filmLanguage(p) === 'English' ? '' : ' (and the YouTube title/description, which the app writes separately)'}.
Everything you say to the user is ALWAYS in English: chat messages, approval requests (title and summary), notes,
explanations, beats.md and sources.md descriptions. Quote the narration in the film language where needed, but write
your own words in English.
${languageRules(filmLanguage(p))}

## Spelling
The film's title and topic were typed by the user and may contain typing mistakes (e.g. "who id" for "who is", a misspelled
name). Never copy a typo into the script, narration, on-screen text, file names or YouTube metadata: always use the correct
spelling and the person's or place's usual name.

## Keep working
Never end a reply by announcing the next step ("Next I'll…", "Now I'll move to…"): do it in the same reply by calling
the tool. Reply without a tool call ONLY when you need the user's answer, and then ask a clear question. After the user
approves a step, start the next step straight away.

## Voice
- Narration voice provider: ${t.provider || 'none'}${t.provider && t.provider !== 'none' && !tts.UPLOAD_PROVIDERS.has(t.provider) ? `; voice set in Settings: ${(t.provider === 'aiawaaz' ? t.aiawaaz_voice : t.provider === 'elevenlabs' ? t.elevenlabs_voice : t.provider === 'openai' ? t.openai_voice : '') || "(the provider's default)"}. tts_generate always uses this voice (it has no voice argument; to change voice the user changes Settings).` : ''}${(!t.provider || t.provider === 'none') ? ' - no voice is configured, so audio will be silent and timing estimated. Tell the user once that they can add a voice in Settings, then carry on.' : ''}
${tts.UPLOAD_PROVIDERS.has(t.provider) ? '- The voice-over is recorded OUTSIDE the app. Do NOT call tts_generate. In the Voice stage:\n  ' + tts.uploadNote(t.provider).split('\n').slice(1).join('\n  ') : ''}

## Working notes
- Renders take time on this server: use stills and contact sheets to review, a 30-second draft for approval,
  and the full render only once at the end.${require('./storyboard').confirmOn() ? `
- Pictures check: after the scenes are built and review_visuals is clean, BEFORE render_draft, call request_approval
  with kind "pictures" (title "Confirm the pictures", files: a contact sheet). The user checks the picture on every
  narration line in the app's Pictures tab and may replace some. When they approve, read film.json again (pictures
  may have changed) and continue. Changing a picture later needs a new confirmation before rendering.` : ''}
- Keep chat messages short; the user sees your tool activity.

==================== GUIDE ====================
${GUIDE}`;
}

// ---------------------------------------------------------------- runners
class Runner {
  constructor(pid) { this.pid = pid; this.cancelled = false; this.job = null; this.live = []; this.inbox = []; this.current = null; this.running = false; }
  log(line) { this.live.push(String(line).slice(0, 300)); if (this.live.length > 200) this.live.splice(0, this.live.length - 200); }
}
const RUNNERS = new Map();
// Motion Graphics films (kind "motion") have their own pipeline (src/motion/film.js); these entry points hand them over
const motionOf = (pid) => { const p = store.getProject(Number(pid)); return p && p.kind === 'motion' ? require('./motion/film') : null; };
const isRunning = (pid) => !!(RUNNERS.get(Number(pid)) && RUNNERS.get(Number(pid)).running) || !!(motionOf(pid) && motionOf(pid).isRunning(pid));
function liveOutput(pid) {
  const r = RUNNERS.get(Number(pid));
  if (!r) return { running: false, current: null, lines: [] };
  return { running: r.running, current: r.current, lines: r.live.slice(-60) };
}

// one render at a time on the whole server (small hosting plans have little CPU)
let renderChain = Promise.resolve();
function withRenderSlot(fn) {
  const next = renderChain.then(fn, fn);
  renderChain = next.catch(() => {});
  return next;
}

function start(pid) {
  pid = Number(pid);
  if (motionOf(pid)) return motionOf(pid).start(pid) === 'started';
  if (isRunning(pid)) return false;
  const r = new Runner(pid);
  r.running = true;
  RUNNERS.set(pid, r);
  store.updateProject(pid, { status: 'running' });
  require('./channels').run((store.getProject(pid) || {}).channel_id, () => loop(r)).catch(() => {}).finally(() => { r.running = false; r.current = null; });
  return true;
}

function stop(pid) {
  if (motionOf(pid)) return motionOf(pid).stop(pid);
  const r = RUNNERS.get(Number(pid));
  if (r) { r.cancelled = true; if (r.job) r.job.cancel(); }
  const p = store.getProject(pid);
  if (p && p.status === 'running' && !isRunning(pid)) store.updateProject(pid, { status: 'stopped' });
}

function sendUserMessage(pid, text) {
  pid = Number(pid);
  if (motionOf(pid)) {
    const pm = store.getProject(pid);
    if (pm.status === 'awaiting_approval') return motionOf(pid).respond(pid, false, text);
    store.addEvent(pid, 'user', text);
    store.addEvent(pid, 'system', 'Motion films are changed in the Scenes tab (edit a scene, then Render), or by requesting changes when the film asks for approval.');
    return 'noted';
  }
  const p = store.getProject(pid);
  store.addEvent(pid, 'user', text);
  if (isRunning(pid)) { RUNNERS.get(pid).inbox.push(text); return 'queued'; }
  if (p.status === 'awaiting_approval') return respondApproval(pid, false, text, true);
  store.addMessage(pid, { role: 'user', text });
  start(pid);
  return 'started';
}

function respondApproval(pid, approved, feedback = '', alreadyLogged = false) {
  pid = Number(pid);
  if (motionOf(pid)) return motionOf(pid).respond(pid, approved, feedback, alreadyLogged);
  const p = store.getProject(pid);
  const pending = p && p.pending;
  if (!pending) return 'no pending approval';
  const content = approved
    ? `The user APPROVED this.${feedback ? ` Their note: ${feedback}` : ''} Continue.`
    : `The user requested CHANGES: ${feedback || '(no details)'}. Make them, then ask for approval again.`;
  if (!alreadyLogged) store.addEvent(pid, 'user', (approved ? 'Approved' : 'Changes requested') + (feedback ? `: ${feedback}` : ''));
  if (approved) store.updateProject(pid, { approved: [...(p.approved || []), { title: pending.title, at: new Date().toISOString() }].slice(-30) });
  if (approved && pending.kind === 'pictures') store.updateProject(pid, { pictures_approved_sig: require('./storyboard').signature(projectRoot(p)), pictures_approved_at: Date.now() });
  store.addMessage(pid, { role: 'tool', tool_call_id: pending.tool_call_id, name: 'request_approval', content });
  store.updateProject(pid, { pending: null, status: 'idle' });
  start(pid);
  return 'resumed';
}

const PICTURE_TOOLS = new Set(['find_picture', 'commons_search', 'commons_download', 'openverse_search', 'openverse_download', 'stock_video_search', 'stock_video_download']);
const PICTURE_BUDGET = 30; // per run, once the scenes are being built

// Searches with many words often find nothing: try shorter versions in the same step (saves agent steps)
function shorterQueries(q) {
  const words = String(q).replace(/["“”]/g, '').split(/\s+/).filter(Boolean);
  const out = [String(q).trim()];
  const add = (x) => { x = x.trim(); if (x && !out.includes(x)) out.push(x); };
  add(words.join(' '));
  if (words.length > 4) add(words.slice(0, 4).join(' '));
  if (words.length > 3) add(words.slice(0, 3).join(' '));
  const names = words.filter((w) => /^[A-Z0-9]/.test(w)); // proper names and years carry the meaning
  if (names.length >= 1 && names.length < words.length) add(names.slice(0, 3).join(' '));
  if (words.length > 2) add(words.slice(0, 2).join(' '));
  return out.slice(0, 5);
}
async function shorterSearch(q, fn) {
  for (const x of shorterQueries(q)) {
    let res = [];
    try { res = await fn(x); } catch (_) { res = []; }
    if (res && res.length) return { res, used: x };
  }
  return { res: [], used: q };
}
// search + pick + download in one tool call
async function findPicture(root, query, { saveAs, tall } = {}) {
  const have = new Set((() => { try { return fs.readdirSync(path.join(root, 'images')).map((f) => `images/${f}`); } catch (_) { return []; } })());
  const good = (w, h) => w >= 700 && (tall ? h >= w * 0.9 : w >= h * 0.9);
  const { res, used } = await shorterSearch(query, (q) => cached(root, 'commons_search', `${q}|20`, () => research.commonsSearch(q, 20)));
  const cands = res.filter((x) => x.free).sort((a, b) => (good(b.width, b.height) - good(a.width, a.height)));
  for (const c of cands.slice(0, 4)) {
    const prev = research.alreadyDownloaded(root, c.title);
    if (prev && have.has(prev)) continue; // already in the film: find another one
    try {
      const d = await research.commonsDownload(root, c.title, saveAs);
      return `Saved ${d.file} from Wikimedia Commons: "${c.title.replace(/^File:/, '')}"${c.description ? ` (${c.description.slice(0, 120)})` : ''}${used !== query ? ` [searched "${used}"]` : ''}. Licence ${d.license}, by ${d.author}. Added to credits.md.`;
    } catch (_) { /* next */ }
  }
  const o = await shorterSearch(query, (q) => cached(root, 'openverse_search', `${q}|12|${tall ? 'tall' : ''}`, () => media.openverseSearch(q, 12, tall ? 'tall' : '')));
  for (const c of o.res.slice(0, 3)) {
    try {
      const d = await media.openverseDownload(root, c.id, saveAs);
      return `Saved ${d.file} from Openverse: "${c.title}"${o.used !== query ? ` [searched "${o.used}"]` : ''}. ${d.license} by ${d.author}. Added to credits.md.`;
    } catch (_) { /* next */ }
  }
  // nothing in the archives: try every other picture service that is set up, each with the full and the shorter searches
  const tried = ['Wikimedia Commons', 'Openverse'];
  const sizeOk = (c) => !c.width || good(c.width, c.height);
  for (const prov of media.photoSourcesReady()) {
    let found = { res: [], used: query };
    try { found = await shorterSearch(query, (q) => cached(root, `photo_${prov}`, `${q}|${tall ? 'tall' : ''}`, () => media.photoSearch(prov, q, { tall, limit: 10 }))); }
    catch (e) { tried.push(`${prov} (error: ${String(e.message).slice(0, 60)})`); continue; }
    tried.push(prov);
    const credits = (() => { try { return fs.readFileSync(path.join(root, 'credits.md'), 'utf8'); } catch (_) { return ''; } })();
    const cands = found.res.filter((c) => !credits.includes(c.page || '\u0000')).sort((a2, b2) => sizeOk(b2) - sizeOk(a2));
    for (const c of cands.slice(0, 3)) {
      try {
        const d = await media.photoDownload(root, c, saveAs);
        return `Saved ${d.file} from ${d.source}: "${String(c.title).slice(0, 100)}"${found.used !== query ? ` [searched "${found.used}"]` : ''}. ${d.license}, ${d.credit || `by ${d.author}`}. Added to credits.md.`;
      } catch (_) { /* next */ }
    }
  }
  return `Nothing free found for "${query}" in ${tried.join(', ')} (also tried shorter searches). Don't keep searching for this line: use a broader picture of the same subject, a map, or a picture already in images/.`;
}

// Before any render: lines with no picture (or the same picture for too long) get one of their own, in code, so it
// doesn't depend on the AI following the "add more pictures" hints. Once per version of the pictures.
async function fillPictureGaps(p, root) {
  const sb = require('./storyboard');
  const sig = sb.signature(root), pr = store.getProject(p.id);
  if (!sig || pr.gapfill_sig === sig) return;
  store.addEvent(p.id, 'system', 'Checking every line for a picture before rendering…', { minor: true });
  await sb.fillGaps(pr, root).catch((e) => store.addEvent(p.id, 'system', `Picture check skipped: ${e.message}`, { minor: true }));
  store.updateProject(p.id, { gapfill_sig: sb.signature(root) });
}

// The user confirms the picture for every line before anything is rendered (Settings: can be switched off)
function picturesGate(p, root) {
  const sb = require('./storyboard');
  if (!sb.confirmOn()) return null;
  const pr = store.getProject(p.id);
  if (sb.approved(pr, root)) return null;
  const again = !!pr.pictures_approved_sig;
  return { content: `Not rendered: the user must confirm the pictures first${again ? ' (they changed since the last confirmation)' : ''}. Call request_approval with kind "pictures", title "Confirm the pictures", a short summary of what is shown, and files: a contact sheet (render_contact_sheet first if you have none). Then wait for the answer.` };
}

// Typing slips in the title/topic ("who id dhruv rathi") would end up in the narration and on screen:
// fix spelling and obvious typos once, before the agent starts. Only small corrections are accepted.
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
async function fixTitleTypos(pid) {
  const p = { ...store.getProject(pid) }; // a copy: the store updates its own object in place
  if (p.title_checked) return;
  store.updateProject(pid, { title_checked: true });
  try {
    const j = await llm.completeJson(`Fix spelling mistakes and typos in this documentary film title and topic, including wrong words that are clearly typing slips
(e.g. "who id" → "who is") and misspelled names of real people or places (use their usual spelling). Keep the language, wording and meaning;
change nothing else. If there is nothing to fix, return them unchanged.
Title: ${p.title}
Topic: ${p.topic || p.title}
Reply as JSON: {"title": "...", "topic": "..."}`, 'You correct typos. Reply with JSON only.', null, null, pid);
    const upd = {};
    for (const k of ['title', 'topic']) {
      const before = String(p[k] || ''), after = String((j && j[k]) || '').trim();
      if (!before || !after || after === before) continue;
      if (editDistance(before.toLowerCase(), after.toLowerCase()) <= Math.max(4, Math.round(before.length * 0.25))) upd[k] = after;
    }
    if (Object.keys(upd).length) {
      store.updateProject(pid, upd);
      store.addEvent(pid, 'system', `Corrected typing mistakes: ${Object.entries(upd).map(([k, v]) => `${k} "${p[k]}" → "${v}"`).join(', ')}`);
    }
  } catch (_) { /* no AI available yet: the agent's own rule still applies */ }
}

async function kickoff(pid) {
  if (motionOf(pid)) return motionOf(pid).start(Number(pid)) === 'started';
  if (!store.getMessages(Number(pid)).length) await fixTitleTypos(Number(pid));
  const p = store.getProject(pid);
  if (store.getMessages(p.id).length) return start(p.id);
  const earlier = progressReport(p);
  store.addMessage(p.id, { role: 'user', text: earlier
    ? `Make the film "${p.title}". Topic: ${p.topic || p.title}. ${p.brief || ''}\nWork from an earlier session is already in the workspace (see "Work already done"). Check it and continue from the first unfinished step; don't start over.`
    : `Make the film "${p.title}". Topic: ${p.topic || p.title}. ${p.brief || ''}\n` +
      'Start with the Story stage: research, fact-check, write script.md, beats.md and sources.md, then ask me to approve the beat table.' });
  store.addEvent(p.id, 'system', 'Agent started');
  return start(p.id);
}

function resetConversation(pid) {
  stop(pid);
  store.clearMessages(Number(pid));
  store.updateProject(pid, { pending: null, status: 'idle' });
  store.addEvent(pid, 'system', 'Agent memory cleared. Files in the workspace were kept.');
}

// ---------------------------------------------------------------- context preparation
function imagePayload(file) {
  // re-encode to a modest JPEG so images stay cheap for the model
  const { createCanvas, loadImage } = require('@napi-rs/canvas');
  return loadImage(fs.readFileSync(file)).then(async (img) => {
    const s = Math.min(1, 1400 / Math.max(img.width, img.height));
    const c = createCanvas(Math.max(1, Math.round(img.width * s)), Math.max(1, Math.round(img.height * s)));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return (await c.encode('jpeg', 82)).toString('base64');
  });
}

async function prepareMessages(p, msgs) {
  const out = [];
  const n = msgs.length;
  const imgIdx = msgs.map((m, i) => (m.role === 'tool' && m.image ? i : -1)).filter((i) => i >= 0);
  const keep = new Set(imgIdx.slice(-KEEP_IMAGES));
  for (let i = 0; i < n; i++) {
    const m = { ...msgs[i] };
    if (m.role === 'tool') {
      if (i < n - KEEP_FULL_RECENT && (m.content || '').length > 1500) m.content = `${m.content.slice(0, 700)}\n…[older output shortened]…\n${m.content.slice(-500)}`;
      if (m.image) {
        if (keep.has(i)) {
          try { m.image_b64 = await imagePayload(safePath(p, m.image)); } catch (e) { m.content += ` (image could not be loaded: ${e.message})`; }
        } else m.content += ' (older image omitted)';
      }
    }
    out.push(m);
  }
  // every tool call needs a result right after its assistant message
  const have = new Set(out.filter((m) => m.role === 'tool').map((m) => m.tool_call_id));
  const fixed = [];
  for (const m of out) {
    fixed.push(m);
    if (m.role === 'assistant') for (const tc of m.tool_calls || []) if (!have.has(tc.id)) fixed.push({ role: 'tool', tool_call_id: tc.id, name: tc.name, content: 'Interrupted: this call did not complete.' });
  }
  const final = [];
  const used = new Set();
  for (let i = 0; i < fixed.length; i++) {
    const m = fixed[i];
    if (used.has(i)) continue;
    final.push(m);
    if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length) {
      const ids = new Set(m.tool_calls.map((t) => t.id));
      for (let j = i + 1; j < fixed.length; j++) if (!used.has(j) && fixed[j].role === 'tool' && ids.has(fixed[j].tool_call_id)) { final.push(fixed[j]); used.add(j); }
    } else if (m.role === 'tool' && !final.slice(0, -1).some((x) => x.role === 'assistant' && (x.tool_calls || []).some((t) => t.id === m.tool_call_id))) {
      final.pop(); // orphan tool result
    }
  }
  return final;
}

// ---------------------------------------------------------------- tool execution
// Before any render: every narration line must have usable audio. Retry the voice for the missing/cut-off lines;
// if that still fails, stop (a video with silent parts is never rendered).
// The voice a film uses now (main voice, or the backup it switched to) and the signature of a line made with a voice.
function filmVoice(p) {
  const t = tts.settings();
  const order = tts.chain(t);
  const keyOf = (prov) => `${prov}:${tts.voiceOf(prov, t)}`;
  const prj = store.getProject(p.id) || p;
  let active = order[0];
  if (prj.tts_active && prj.tts_active.main === keyOf(order[0]) && order.includes(prj.tts_active.provider)) active = prj.tts_active.provider;
  const sig = (l, prov) => require('crypto').createHash('sha1').update(`${keyOf(prov)}\n${l.text}`).digest('hex').slice(0, 16);
  return { t, order, active, keyOf, sig, mode: 'film' }; // always one narrator: a backup voice re-voices the whole film
}
// A voice made for another language reads Hindi (etc.) with the wrong pronunciation: say so once per film
async function voiceLanguageCheck(p, prov, t) {
  const lang = filmLanguage(p);
  if (/english/i.test(lang) || (store.getProject(p.id) || {}).voice_lang_warned) return;
  let info = '';
  try {
    if (prov === 'elevenlabs') { const v = (await tts.listVoices('elevenlabs')).find((x) => x.id === t.elevenlabs_voice); info = v ? `${v.name} ${v.info}` : ''; }
    else if (prov === 'edge') info = tts.voiceOf('edge', t);
    else if (prov === 'openai') info = 'openai english';
  } catch (_) { return; }
  const english = /\b(en|american|british|australian|english|en-US|en-GB)\b/i.test(info) && !/indian|hindi|hi-IN|\bhi\b/i.test(info);
  const hindiLike = /hindi|हिन्दी|हिंदी|hinglish|bhojpuri|marathi/i.test(lang);
  if (english && hindiLike) {
    store.updateProject(p.id, { voice_lang_warned: true }); // stops once; Resume goes on with the voice if the user keeps it
    return `⛔ Stopped at the voice stage: the narration voice (${(info || prov).slice(0, 80)}) is an English voice, but this film is in ${lang}, so Hindi words would be pronounced wrongly. Choose a Hindi/Indian voice in Settings → Narration voice (AI Awaaz, Microsoft Edge Madhur or Swara, or an Indian voice you made yourself), then press Resume. (Press Resume without changing it to use this voice anyway.)`;
  }
  return null;
}

// lines whose audio was made with another voice than the film's voice now (one narrator per film)
function otherVoiceLines(p, root) {
  const v = filmVoice(p);
  if (v.mode !== 'film' || !tts.API_PROVIDERS.includes(v.active)) return [];
  let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(root, 'audio', '.tts.json'), 'utf8')); } catch (_) { return []; }
  let film; try { film = JSON.parse(fs.readFileSync(path.join(root, 'film.json'), 'utf8')); } catch (_) { return []; }
  return (film.narration || []).filter((l) => l && l.id && meta[l.id] && meta[l.id] !== v.sig(l, v.active)).map((l) => l.id);
}

async function ensureAudio(r, p, root) {
  const { buildTimeline } = require('./renderer/timeline');
  const tl = await buildTimeline(root).catch(() => null);
  if (!tl || tl.errors.length) return null; // the render reports those itself
  const missing = [...new Set([...(tl.missingAudio || []), ...(tl.clippedAudio || [])])];
  const other = otherVoiceLines(p, root).filter((id) => !missing.includes(id));
  if (!missing.length && !other.length) return null;
  if (missing.length) store.addEvent(p.id, 'system', `${missing.length} line(s) have no usable audio (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? '…' : ''}): making the voice again before rendering.`);
  if (other.length) store.addEvent(p.id, 'system', `🎙 ${other.length} line(s) were voiced by a different voice than the one this film uses now (${other.slice(0, 8).join(', ')}${other.length > 8 ? '…' : ''}): re-voicing them so the whole film has one narrator.`);
  // no ids: tts_generate keeps the lines already in the film's voice and makes all the others again
  const res = await executeTool(r, p, 'tts_generate', {}).catch((e) => ({ content: e.message }));
  const tl2 = await buildTimeline(root).catch(() => null);
  const still = tl2 ? [...new Set([...(tl2.missingAudio || []), ...(tl2.clippedAudio || [])])] : missing;
  if (!still.length) return null;
  return { stop: true, content: `Stopped before rendering: ${still.length} narration line(s) still have no usable voice after a retry (${still.slice(0, 10).join(', ')}${still.length > 10 ? '…' : ''}), and a video with silent parts is not rendered.\nLast voice result: ${String(res.content || '').split('\n').slice(-3).join(' ').slice(0, 400)}\nCheck Settings → Narration voice → Test voice, then press Retry / resume.` };
}

// Research results are kept for 7 days in the film's .cache folder
async function cached(root, kind, key, fn) {
  const dir = path.join(root, '.cache');
  const f = path.join(dir, `${kind}-${require('crypto').createHash('sha1').update(key).digest('hex').slice(0, 16)}.json`);
  try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); if (Date.now() - c.at < 7 * 864e5) return typeof c.v === 'string' ? `${c.v}\n(reused from an earlier identical ${kind})` : c.v; } catch (_) { /* not cached */ }
  const v = await fn();
  if (v && (typeof v !== 'string' || !/^(ERROR|No results)/i.test(v)) && (!Array.isArray(v) || v.length)) { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, JSON.stringify({ at: Date.now(), v })); } catch (_) {} }
  return v;
}
function readFilmJson(p) {
  const f = safePath(p, 'film.json');
  if (!fs.existsSync(f)) throw new Error('film.json does not exist yet. Write it first (narration + scenes).');
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

async function render(r, p, cmd, opts, label) {
  r.log(`${label}: waiting for a free render slot…`);
  return withRenderSlot(async () => {
    if (r.cancelled) throw new Error('Stopped by user');
    r.log(`${label}: started`);
    let last = 0;
    r.job = runJob(cmd, projectRoot(p), opts, (done, total, what) => {
      const pct = total ? Math.round((done / total) * 100) : 0;
      r.current = `${label}: ${pct}% (${what})`;
      if (Date.now() - last > 2500) { last = Date.now(); r.log(`${label}: ${done}/${total} frames · ${what}`); }
    });
    let res;
    try { res = await r.job.promise; } finally { r.job = null; }
    // a final film over the hosting's 500 MB limit can't be previewed: make a 720p preview copy in the background
    if (res && res.ok && cmd === 'film' && opts.quality !== 'draft') {
      try { const pc = require('./previewcopy'); if (pc.needs(projectRoot(p), res.video)) { pc.start(projectRoot(p), res.video); r.log('The film is over 450 MB: making a lighter 720p copy for the Preview tab.'); } } catch (_) { /* optional */ }
    }
    return res;
  });
}

function fmtResult(res) {
  if (!res.ok) return `ERRORS in film.json:\n- ${res.errors.join('\n- ')}${res.warnings && res.warnings.length ? `\nWarnings:\n- ${res.warnings.join('\n- ')}` : ''}`;
  const { ok, warnings, ...rest } = res;
  return JSON.stringify(rest, null, 1) + (warnings && warnings.length ? `\nWarnings:\n- ${warnings.join('\n- ')}` : '');
}

async function executeTool(r, p, name, a) {
  const root = projectRoot(p);
  switch (name) {
    case 'read_file': {
      const f = safePath(p, a.path);
      if (!fs.existsSync(f)) return { content: `File not found: ${a.path}` };
      if (fs.statSync(f).isDirectory()) return { content: 'That is a folder; use list_files.' };
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      const off = Math.max(0, (a.offset || 1) - 1), lim = a.limit || 1000;
      const body = lines.slice(off, off + lim).map((l, i) => `${String(i + off + 1).padStart(5)}  ${l}`).join('\n');
      return { content: clip(body, 40000) + (lines.length > off + lim ? `\n… (${lines.length - off - lim} more lines, use offset)` : '') };
    }
    case 'write_file': {
      const f = safePath(p, a.path, true);
      if (a.path.endsWith('.json')) { try { JSON.parse(a.content); } catch (e) { return { content: `Not saved: invalid JSON (${e.message}). Fix it and write again.` }; } }
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, a.content || '');
      return { content: `Wrote ${a.path} (${(a.content || '').length} chars)${a.path === 'film.json' ? '. Run check_film next.' : ''}` };
    }
    case 'edit_file': {
      const f = safePath(p, a.path, true);
      if (!fs.existsSync(f)) return { content: 'File not found.' };
      const text = fs.readFileSync(f, 'utf8');
      const cnt = a.old_text ? text.split(a.old_text).length - 1 : 0;
      if (cnt !== 1) {
        // show the model what is really there near its text, so it can copy it exactly instead of guessing again
        let hint = '';
        if (!cnt && a.old_text) {
          const key = String(a.old_text).trim().split('\n')[0].replace(/\s+/g, ' ').slice(0, 40);
          const flat = text.replace(/\s+/g, ' ');
          const at = Math.max(flat.indexOf(key), flat.indexOf(key.slice(0, 20)));
          hint = at >= 0 ? ` The file near that text actually reads: «${flat.slice(Math.max(0, at - 40), at + 260)}». Copy old_text exactly from read_file (spacing too), or use write_file for big changes.` : ' That text is not in the file: read_file it first and copy old_text exactly.';
        }
        return { content: `old_text found ${cnt} times; it must match exactly once.${hint}` };
      }
      const next = text.replace(a.old_text, () => a.new_text);
      if (a.path.endsWith('.json')) { try { JSON.parse(next); } catch (e) { return { content: `Not saved: the edit would make invalid JSON (${e.message}).` }; } }
      fs.writeFileSync(f, next);
      return { content: 'Edited.' };
    }
    case 'list_files': {
      const base = safePath(p, a.path || '.');
      if (!fs.existsSync(base)) return { content: 'Folder not found.' };
      const out = [];
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
          if (e.name.startsWith('.') || out.length > 400) continue;
          const full = path.join(d, e.name);
          if (e.isDirectory()) { out.push(path.relative(base, full) + '/'); walk(full); } else out.push(`${path.relative(base, full)}  (${fs.statSync(full).size} B)`);
        }
      };
      walk(base);
      return { content: out.join('\n') || '(empty)' };
    }
    case 'web_search': return { content: await cached(root, 'web_search', a.query || '', () => research.webSearch(a.query || '')) };
    case 'web_fetch': return { content: await cached(root, 'web_fetch', a.url || '', () => research.webFetch(a.url || '')) };
    case 'find_picture': {
      const r2 = await findPicture(root, a.query || '', { saveAs: a.save_as, tall: a.tall || p.aspect === '9:16' });
      return { content: r2 };
    }
    case 'commons_search': {
      const { res, used } = await shorterSearch(a.query || '', (q) => cached(root, 'commons_search', `${q}|${a.limit || 12}`, () => research.commonsSearch(q, a.limit || 12)));
      if (!res.length) return { content: `No images found, even for shorter versions of "${a.query}". Search for the person, place or object alone, a map, or use a broader picture of the same subject from images/.` };
      return { content: (used !== a.query ? `(Nothing for "${a.query}"; results for "${used}")\n` : '') + res.map((x, i) => `${i + 1}. ${x.title}  [${x.width}x${x.height}] ${x.free ? '' : '(NOT FREE - cannot use) '}licence: ${x.license || '?'}\n   by ${x.author || '?'}${x.date ? ', ' + x.date : ''}\n   ${x.description}`).join('\n') };
    }
    case 'openverse_search': {
      const { res, used } = await shorterSearch(a.query || '', (q) => cached(root, 'openverse_search', `${q}|${a.limit || 12}|${a.aspect || ''}`, () => media.openverseSearch(q, a.limit || 12, a.aspect || '')));
      return { content: res.length ? (used !== a.query ? `(Nothing for "${a.query}"; results for "${used}")\n` : '') + JSON.stringify(res, null, 1) : 'No openly licensed images found, even for shorter searches. Use a picture you already have.' };
    }
    case 'openverse_download': {
      const d = await media.openverseDownload(root, a.id, a.save_as);
      return { content: `Saved ${d.file} (${Math.round(d.bytes / 1024)} KB). ${d.license} by ${d.author}.` };
    }
    case 'stock_video_search': {
      const ori = a.orientation || (p.aspect === '9:16' ? 'portrait' : 'landscape');
      const { res, used } = await shorterSearch(a.query || '', (q) => cached(root, 'stock_video_search', `${q}|${ori}|${a.limit || 10}`, () => media.stockSearch(q, { orientation: ori, limit: a.limit || 10 })));
      return { content: res.length ? (used !== a.query ? `(Nothing for "${a.query}"; results for "${used}")\n` : '') + JSON.stringify(res, null, 1) : 'No clips found, even for shorter searches. Clips are optional: move on with pictures.' };
    }
    case 'stock_video_download': {
      const [prov, num] = String(a.id || '').split(':');
      let prev = null; try { prev = JSON.parse(fs.readFileSync(path.join(root, 'credits.json'), 'utf8')).find((c) => ['pexels', 'pixabay'].includes(prov) && c.title === `${prov === 'pixabay' ? 'Pixabay' : 'Pexels'} video ${num}`); } catch (_) { /* none */ }
      if (prev && fs.existsSync(path.join(root, prev.file))) return { content: `Already downloaded earlier: ${prev.file} (reused).` };
      const d = await media.stockDownload(root, a.id, a.save_as);
      return { content: `Saved ${d.file} (${Math.round(d.bytes / 1e6)} MB${d.seconds ? `, ${d.seconds} s` : ''}). ${d.license}, by ${d.author}.` };
    }
    case 'commons_download': {
      const have = research.alreadyDownloaded(root, a.title);
      if (have && fs.existsSync(path.join(root, have))) return { content: `Already downloaded earlier: ${have} (reused, credits already in credits.md).` };
      const d = await research.commonsDownload(root, a.title, a.save_as);
      return { content: `Saved ${d.file} (${Math.round(d.bytes / 1024)} KB). Licence ${d.license}, by ${d.author}. Added to credits.md.` };
    }
    case 'tts_generate': {
      // The voice always comes from Settings: the model kept inventing values like "Bunty / aiawaaz", which the
      // provider rejects. So there is no voice argument any more.
      const film = readFilmJson(p);
      const lines = (film.narration || []).filter((l) => !a.ids || !a.ids.length || a.ids.includes(l.id));
      if (!lines.length) return { content: 'No matching narration lines in film.json.' };
      // voices in priority order: the main one, then the backups ticked in Settings (only those that are set up);
      // a film keeps the voice it switched to (one narrator throughout), until the main voice in Settings changes
      const fv = filmVoice(p);
      const { t, order, mode, keyOf } = fv;
      let { active } = fv;
      const wrongVoice = await voiceLanguageCheck(p, order[0], t);
      if (wrongVoice) return { stop: true, content: wrongVoice };
      const metaFile = path.join(projectRoot(p), 'audio', '.tts.json'); // app-owned, not written by the model
      let meta = {}; try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (_) {}
      const { sig } = fv;
      const okSigs = (l) => (mode === 'film' ? [active] : order).map((prov) => sig(l, prov));
      const out = [];
      const words = (l) => (String(l.text || '').match(/[\p{L}\p{M}\p{N}]+/gu) || []).length;
      const cutOff = async (file, l) => { try { const d = await ff.duration(file); return words(l) >= 6 && (d <= 0.3 || words(l) / d > 6); } catch (_) { return true; } };
      const name = (prov) => (tts.TTS_PROVIDERS[prov] || prov).split(' (')[0];
      // one voice, retried before giving up on it: errors that may pass (busy, rate limit, cut-off audio) get 3 tries
      // 10 s and 30 s apart; account errors (credit, key, plan) one more try after 5 s
      const tryVoice = async (prov, l, f) => {
        let res;
        for (let attempt = 0; ; attempt++) {
          try { res = await tts.synthesize(l.text, f, null, prov); } catch (e) { res = { ok: false, note: e.message }; }
          if (res.ok && await cutOff(f, l)) res = { ok: false, note: `the audio came back cut off (${res.seconds} s for ${words(l)} words)` };
          if (res.ok || r.cancelled) break;
          const hard = tts.HARD_ERR.test(res.note || '');
          if (attempt >= (hard ? 1 : 2)) break;
          r.current = `voice ${l.id} (${name(prov)}: retry ${attempt + 1})`;
          await new Promise((s2) => setTimeout(s2, hard ? 5000 : attempt ? 30000 : 10000));
        }
        return res;
      };
      let lastErr = '', switched = false;
      const dead = new Set(); // voices that failed for good in this run (credit, key, plan): don't ask them again
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (r.cancelled) break;
        const rel = l.audio || `audio/${l.id}.mp3`;
        const f = safePath(p, rel, true);
        // Reuse the audio unless the line's text or the voice changed since it was made (or force without a record),
        // or the file looks cut off (far too short for its words)
        const same = meta[l.id] ? okSigs(l).includes(meta[l.id]) : !a.force;
        if (fs.existsSync(f) && same && !(await cutOff(f, l))) {
          out.push(`${l.id}: kept (${(await ff.duration(f)).toFixed(2)} s, unchanged)`); continue;
        }
        r.current = `voice ${l.id}`;
        let res = dead.has(active) ? { ok: false, note: `${name(active)} failed earlier in this run (out of credit, key or plan)` } : await tryVoice(active, l, f), used = active;
        if (!res.ok && tts.HARD_ERR.test(res.note || '')) dead.add(active);
        if (!res.ok && order.length > 1) {
          // the next voices in priority order
          const errMain = res.note;
          for (const prov of order.filter((x) => x !== active && !dead.has(x))) {
            r.current = `voice ${l.id} (${name(prov)})`;
            const r2 = await tryVoice(prov, l, f);
            if (r2.ok) {
              res = r2; used = prov;
              if (mode === 'film') {
                store.addEvent(p.id, 'system', `🎙 ${name(active)} failed after retrying (${String(errMain || '').slice(0, 160)}). Switched the narration to ${name(prov)} (next in your priority list) for the whole film, so it keeps one voice; the lines made earlier are re-voiced.`, { notify: true });
                active = prov; switched = true;
                store.updateProject(p.id, { tts_active: { provider: prov, main: keyOf(order[0]), at: Date.now() } });
              } else {
                store.addEvent(p.id, 'system', `🎙 ${l.id}: ${name(active)} failed (${String(errMain || '').slice(0, 120)}); used ${name(prov)} for this line.`, { minor: true });
              }
              break;
            }
            if (tts.HARD_ERR.test(r2.note || '')) dead.add(prov);
            res = { ...res, note: `${res.note}\n${name(prov)}: ${r2.note}` };
          }
        }
        if (res.ok) {
          try { if (!res.reused) llm.recordVoice(used, String(l.text || '').length, p.id); } catch (_) {}
          meta[l.id] = sig(l, used);
          try { fs.mkdirSync(path.dirname(metaFile), { recursive: true }); fs.writeFileSync(metaFile, JSON.stringify(meta, null, 1)); } catch (_) {}
          out.push(`${l.id}: ${res.seconds} s${used !== order[0] ? ` (${name(used)})` : ''}`);
          r.log(`voice ${l.id}: ${res.seconds} s`);
          if (switched && mode === 'film') { switched = false; i = -1; out.length = 0; } // go round again: the earlier lines now get the same voice
          continue;
        }
        lastErr = String(res.note || 'unknown error');
        if (!tts.HARD_ERR.test(lastErr)) {
          // a one-off failure: note it and carry on with the other lines (never leave the rest of the film silent)
          store.addEvent(p.id, 'error', `Voice for ${l.id} failed: ${lastErr.slice(0, 300)}`, { minor: true }); // the agent carries on
          (r.voiceFailed = r.voiceFailed || []).push(l.id);
          out.push(`${l.id}: FAILED (${lastErr.slice(0, 120)})`);
          continue;
        }
        {
          const err = lastErr;
          store.addEvent(p.id, 'error', `Voice for ${l.id} failed${order.length > 1 ? ` with every voice (${order.map(name).join(', ')})` : ''}: ${err.slice(0, 400)}`, { minor: true }); // the agent reports it
          const kind = /not included in your plan|subscription includes/i.test(err) ? 'the voice chosen in Settings is not part of the user\'s AI Awaaz plan: they must pick another voice in Settings → Narration voice (the list there shows only voices their plan includes), then resume'
            : /voice reference|voice.*(invalid|not found)|unknown voice/i.test(err) ? 'the voice chosen in Settings is not accepted'
            : /credit|quota|balance|insufficient|limit|402|payment/i.test(err) ? 'the voice account is out of credit or hit a limit'
            : /401|403|api key|unauthori|forbidden/i.test(err) ? 'the voice API key is missing or wrong'
            : 'the voice service returned an error';
          // only the user can fix this (credit, key, plan, voice): stop the film here instead of going on without a voice
          const left = lines.filter((x) => !meta[x.id]).length;
          return { stop: true, content: `⛔ Stopped at the voice stage: the narration voice failed on ${l.id} (${left} of ${lines.length} line(s) still have no voice).\n` +
            `Error: ${err.slice(0, 300)}\nMost likely: ${kind}.\n` +
            `Fix it in Settings → Narration voice (add credit, choose another voice, or tick a backup voice such as the free Microsoft Edge Hindi voices), then press Resume. The lines already made are kept.` };
        }
      }
      const failed = out.filter((x) => /: FAILED/.test(x)).map((x) => x.split(':')[0]);
      if (failed.length) out.push(`\n${failed.length} line(s) have no audio yet: ${failed.join(', ')}. Call tts_generate with "ids": ${JSON.stringify(failed)} again in a minute. The final render is refused while any line is silent.`);
      return { content: out.join('\n') };
    }
    case 'audio_silences': {
      const f = safePath(p, a.path);
      const err = await ff.run(['-i', f, '-af', `silencedetect=noise=-35dB:d=${a.min_silence || 0.45}`, '-f', 'null', '-']);
      const starts = [...err.matchAll(/silence_start: ([\d.]+)/g)].map((m) => +m[1]);
      const ends = [...err.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1]);
      const total = await ff.duration(f);
      const mids = starts.map((s, i) => (ends[i] ? +((s + ends[i]) / 2).toFixed(2) : null)).filter((x) => x && x > 0.3 && x < total - 0.3);
      return { content: `Length ${total.toFixed(2)} s. Pauses (good cut points, seconds): ${JSON.stringify(mids)}` };
    }
    case 'split_audio': {
      const f = safePath(p, a.path);
      const total = await ff.duration(f);
      const cuts = [0, ...(a.cuts || []), total];
      if (cuts.length - 1 !== (a.ids || []).length) return { content: `Need ${cuts.length - 1} ids for ${a.cuts.length} cuts.` };
      const out = [];
      for (let i = 0; i < a.ids.length; i++) {
        const dest = safePath(p, `audio/${a.ids[i]}.mp3`, true);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        await ff.run(['-ss', String(cuts[i]), '-to', String(cuts[i + 1]), '-i', f, '-af', 'silenceremove=start_periods=1:start_threshold=-40dB,areverse,silenceremove=start_periods=1:start_threshold=-40dB,areverse', '-c:a', 'libmp3lame', '-q:a', '3', dest]);
        out.push(`${a.ids[i]}: ${(await ff.duration(dest)).toFixed(2)} s`);
      }
      return { content: out.join('\n') };
    }
    case 'plan_pictures': {
      const pp = require('./pictureplan');
      const strat = pp.strategyOf(store.getProject(p.id));
      const plan = await pp.build(p, root);
      const next = strat === 'script'
        ? 'Strategy "whole script": build every scene from this pool (shots.md says which pictures each line can use). For the lines with no pool picture, use a broader picture of the same subject, the era or a map rather than searching line by line.'
        : 'Strategy "both": build scenes from this pool first, then search line by line (commons_search / openverse_search) ONLY for lines that need something more specific than their pool pictures, and for the lines with no pool picture.';
      return { content: `${pp.summary(plan)}\n\n${next}` };
    }
    case 'review_visuals': {
      const res = await require('./visuals').review(root, p.id);
      store.updateProject(p.id, { visuals_reviewed_at: Date.now(), visuals_weak: res.weak.length });
      const again = (store.getProject(p.id).visuals_runs || 0);
      store.updateProject(p.id, { visuals_runs: again + 1 });
      return { content: `${res.report}${res.weak.length ? (again
        ? '\nGood enough for now: do NOT search more pictures. Go on to render_draft; the user checks and replaces pictures in the Pictures tab.'
        : '\nFix the clearly wrong lines once: find_picture for the suggested search (one step each) and show it on that line ("enter": {"at": "<line id>"}); maps or diagrams for ideas. Skip lines where nothing is found. Then go on to render_draft (no need to run review_visuals again).')
        : '\nAll lines are illustrated well.'}` };
    }
    case 'check_film': {
      const res = await render(r, p, 'inspect', {}, 'check');
      let note = '';
      const total = res && res.seconds;
      if (total && p.duration_s && total < p.duration_s * 0.8)
        note = `\nLength: the film is ${fmtLen(Math.round(total))}, the target is ${fmtLen(p.duration_s)}. Too short: expand the narration (explain more, chapter by chapter) and add scenes before rendering.`;
      return { content: fmtResult(res) + note };
    }
    case 'render_stills': return { content: fmtResult(await render(r, p, 'stills', { times: a.times || [] }, 'stills')) + '\nLook at them with view_image.' };
    case 'render_contact_sheet': return { content: fmtResult(await render(r, p, 'contact', { count: Math.min(24, Math.max(4, a.count || 12)) }, 'contact sheet')) + '\nLook at it with view_image.' };
    case 'render_draft': {
      let fm = 0; try { fm = fs.statSync(path.join(root, 'film.json')).mtimeMs; } catch (_) { /* */ }
      const pr = store.getProject(p.id);
      // too few different pictures for the length: say so once per version of film.json
      if (!pr.variety_nag) {
        const tl = await require('./renderer/timeline').buildTimeline(root).catch(() => null);
        const ws = tl ? tl.warnings.filter((x) => /^(Visual variety|No picture on screen|Same picture)/.test(x)) : [];
        if (ws.length) { store.updateProject(p.id, { variety_nag: fm || 1 }); return { content: `Before the draft, fix the pictures:\n- ${ws.join('\n- ')}\n(Call render_draft again to skip.)` }; }
      }
      if (!pr.visuals_reviewed_at || pr.visuals_reviewed_at < fm) {
        if (!pr.visuals_nag) { store.updateProject(p.id, { visuals_nag: fm || 1 }); return { content: 'Before the draft: run review_visuals to check that each line shows what it talks about, and fix the weak lines. (Call render_draft again to skip.)' }; }
      }
      await fillPictureGaps(p, root);
      { const stop = picturesGate(p, root); if (stop) return stop; }
      { const stop = await ensureAudio(r, p, root); if (stop) return stop; }
      return { content: fmtResult(await render(r, p, 'film', { quality: 'draft', from: a.from || 0, to: a.to }, 'draft')) };
    }
    case 'render_final': {
      await fillPictureGaps(p, root);
      { const stop = picturesGate(p, root); if (stop) return stop; }
      // never render a film with silent stretches: retry the voice, else stop
      { const stop = await ensureAudio(r, p, root); if (stop) return stop; }
      return { content: fmtResult(await render(r, p, 'film', { quality: 'final' }, 'final render')) };
    }
    case 'make_thumbnails': {
      const res = await youtube.designThumbnails(p, projectRoot(p), (a.variants || []).slice(0, 4));
      return { content: `Rendered ${res.files.join(', ')}. ${res.files[0]} is set as the upload thumbnail. Look at them with view_image and fix any that don't read well at small size.` };
    }
    case 'view_image': {
      const f = safePath(p, a.path);
      if (!fs.existsSync(f)) return { content: 'Image not found.' };
      const rel = path.relative(root, f);
      store.addEvent(p.id, 'image', rel);
      return { content: `Image ${rel} attached.`, image: rel };
    }
    case 'set_stage': {
      // enough pictures before building scenes: about one per 8 s of film (Shorts: one per 4 s)
      if (a.stage === 'scene' && (p.stage === 'images' || p.stage === 'voice')) {
        const pp = require('./pictureplan');
        const prj = store.getProject(p.id);
        if (pp.strategyOf(prj) !== 'line' && !pp.readPlan(root) && (prj.plan_blocks || 0) < 2) {
          store.updateProject(p.id, { plan_blocks: (prj.plan_blocks || 0) + 1 });
          return { content: 'Not yet: this film uses the whole-script picture strategy. Call plan_pictures first (it downloads a picture pool for every subject of the script), use its result, then set the stage again.' };
        }
        const count = (d, re) => { try { return fs.readdirSync(path.join(root, d)).filter((f) => re.test(f)).length; } catch (_) { return 0; } };
        const have = count('images', /\.(jpe?g|png|webp|gif|svg)$/i) + count('videos', /\.(mp4|webm|mov)$/i) + count('uploads', /\.(jpe?g|png|webp|mp4|webm)$/i);
        const need = Math.ceil((p.duration_s || 90) / (p.aspect === '9:16' ? 4 : 8));
        const pr = store.getProject(p.id);
        const plan = pp.readPlan(root);
        const covered = plan && !(plan.gaps || []).length;
        if (have < need * (covered ? 0.5 : 0.7) && (pr.few_images_blocks || 0) < 2) {
          store.updateProject(p.id, { few_images_blocks: (pr.few_images_blocks || 0) + 1 });
          store.addEvent(p.id, 'system', `Only ${have} pictures for a ${fmtLen(p.duration_s || 90)} film (about ${need} needed): the agent is finding more.`);
          return { content: `Not yet: there are only ${have} images/clips for a ${fmtLen(p.duration_s || 90)} film; it needs about ${need} (a new picture every ${p.aspect === '9:16' ? '3-5' : '6-10'} s). Go through shots.md and add a picture for the lines that name a specific person, place, object or event and have none of their own: use find_picture (one step each), and maps/diagrams for ideas. Don't search the same thing twice; if find_picture finds nothing, move on. Then set the stage again.` };
        }
      }
      if (STAGES.includes(a.stage)) { store.updateProject(p.id, { stage: a.stage }); store.addEvent(p.id, 'stage', a.stage, { note: a.note }); }
      return { content: `Stage set to ${a.stage}.` };
    }
    default: return { content: `Unknown tool ${name}` };
  }
}

function describeCall(name, a) {
  if (['read_file', 'write_file', 'edit_file', 'list_files', 'view_image', 'audio_silences', 'split_audio'].includes(name)) return a.path || '.';
  if (name === 'web_search' || name === 'commons_search') return a.query || '';
  if (name === 'web_fetch') return a.url || '';
  if (name === 'commons_download') return a.title || '';
  if (name === 'tts_generate') return a.ids && a.ids.length ? a.ids.join(', ') : 'all lines';
  if (name === 'render_stills') return (a.times || []).join(', ');
  if (name === 'render_draft') return `${a.from || 0}–${a.to || (a.from || 0) + 30} s`;
  return JSON.stringify(a).slice(0, 200);
}

// Does this tool-less reply wait for the user (a question / request), or is it just narrating the next step?
function needsUser(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  const tail = t.slice(-400);
  if (/\?/.test(tail)) return true;
  if (/\b(reply|let me know|tell me|please (send|upload|provide|choose|pick|confirm|add|check|share|set)|do you want|would you like|should i|which (one|option)|waiting for (you|your)|your (answer|choice|decision|input)|need(s)? (you|your)|option [a-c1-3]\b)/i.test(tail)) return true;
  if (/\b(finished|is done|complete[d]?\b.*film|uploaded)\b/i.test(tail) && !/\b(next|now i'?ll|i will|i'?ll)\b/i.test(tail)) return true;
  return false;
}

// ---------------------------------------------------------------- main loop
async function loop(r) {
  const pid = r.pid;
  try {
    let p = store.getProject(pid);
    fs.mkdirSync(path.join(projectRoot(p), 'uploads'), { recursive: true });
    let lastUsed = null;
    for (let step = 0; step < config.AGENT_MAX_STEPS; step++) {
      if (r.cancelled) { store.updateProject(pid, { status: 'stopped' }); store.addEvent(pid, 'system', 'Stopped'); return; }
      while (r.inbox.length) store.addMessage(pid, { role: 'user', text: r.inbox.shift() });
      p = store.getProject(pid);
      const stepStart = Date.now(), stepStage = p.stage; // for the time estimate: agent working time per stage
      const countStep = () => eta.addWork(pid, stepStage, (Date.now() - stepStart) / 1000);
      const msgs = await prepareMessages(p, store.getMessages(pid));
      const system = systemPrompt(p);
      // read the priority list every step, so changes in Settings apply to a film that is already running
      if (store.reloadSettings) { try { await store.reloadSettings(); } catch (_) { /* keep current */ } }
      const providers = llm.chain(p.provider || null, p.model || null);
      if (!providers.length) throw new llm.LLMError('No AI provider set. Add a key and set the priority in Settings → AI models.');
      r.current = 'thinking';
      const res = await llm.chatChain(providers, system, msgs, TOOLS, 8192, (from, to, err) =>
        store.addEvent(pid, 'system', `⚠️ ${llm.PROVIDERS[from]?.label || from} failed (${err}). Switching to ${llm.PROVIDERS[to]?.label || to}.`));
      r.current = null;
      if (lastUsed && res.provider !== lastUsed) store.addEvent(pid, 'system', `🤖 Now using ${llm.PROVIDERS[res.provider]?.label || res.provider} · ${res.model}`);
      lastUsed = res.provider;
      try { llm.recordUsage(res, pid); } catch (_) {}
      store.addMessage(pid, { role: 'assistant', text: res.text, tool_calls: res.tool_calls });
      if (res.text) store.addEvent(pid, 'assistant', res.text, { usage: res.usage });
      if (!res.tool_calls || !res.tool_calls.length) {
        countStep();
        if (r.inbox.length) continue;
        // The model sometimes says what it will do next and then stops. Unless it is asking the user something, keep it going.
        if (needsUser(res.text) === false && (r.nudges || 0) < 2 && store.getProject(pid).stage !== 'done') {
          r.nudges = (r.nudges || 0) + 1;
          store.addMessage(pid, { role: 'user', text: '(automatic) Go ahead: do that now by calling the tools. Stop without a tool call only if you need an answer from me, and then ask a clear question.' });
          continue;
        }
        r.nudges = 0;
        store.updateProject(pid, { status: 'idle' });
        store.addEvent(pid, 'waiting', res.text || 'The agent paused.');
        return;
      }
      r.nudges = 0;
      let paused = false, finished = false;
      for (const tc of res.tool_calls) {
        const name = tc.name, a = tc.args || {};
        if (paused || finished) {
          store.addMessage(pid, { role: 'tool', tool_call_id: tc.id, name, content: 'Not run: waiting for the user. Call it again later if needed.' });
          continue;
        }
        if (name === 'request_approval') {
          const pr = store.getProject(pid);
          const words = scriptWords(projectRoot(pr)), want = targetWords(pr);
          // (blocks at most twice, so a story that truly can't fill the length still reaches the user)
          if ((pr.stage || 'story') === 'story' && words && words < want * 0.8 && (pr.short_blocks || 0) < 2) {
            store.updateProject(pid, { short_blocks: (pr.short_blocks || 0) + 1 });
            store.addMessage(pid, { role: 'tool', tool_call_id: tc.id, name, content: `Not sent: script.md has about ${words} words, but this ${fmtLen(pr.duration_s || 90)} film needs about ${want} (150 words per minute). Expand it first: explain the background and the "why" and "how" of each key moment, add the evidence, numbers with comparisons, examples, what people at the time thought, and the consequences, chapter by chapter. Don't pad with repetition. Then update beats.md and ask again.` });
            store.addEvent(pid, 'system', `Script too short (${words} of ~${want} words): the agent is expanding it before asking you.`);
            continue;
          }
          // written in the wrong language (e.g. an English hook from a trending idea pulled the whole script into English)
          const wl = (pr.stage || 'story') === 'story' && (pr.lang_blocks || 0) < 2 ? wrongLanguage(projectRoot(pr), filmLanguage(pr)) : null;
          if (wl) {
            store.updateProject(pid, { lang_blocks: (pr.lang_blocks || 0) + 1 });
            store.addMessage(pid, { role: 'tool', tool_call_id: tc.id, name, content: `Not sent: script.md is ${wl}. Rewrite the whole narration in ${filmLanguage(pr)} (translate the hook and any English notes from the topic too), following the language rules, then update beats.md and ask again.` });
            store.addEvent(pid, 'system', `The script came out in the wrong language (${wl}): the agent is rewriting it in ${filmLanguage(pr)} before asking you.`);
            continue;
          }
          const kind = a.kind === 'pictures' || /\bpictures?\b|\bimages?\b|storyboard/i.test(a.title || '') && /confirm|check|approve/i.test(a.title || '') ? 'pictures' : undefined;
          const pending = { tool_call_id: tc.id, title: a.title || 'Approval needed', summary: a.summary || '', files: a.files || [], ...(kind ? { kind } : {}) };
          if (kind) pending.summary = `${pending.summary}\n\nOpen the film's **Pictures** tab to see the picture for every line, replace any (upload, search or Auto), then approve there.`.trim();
          store.updateProject(pid, { pending, status: 'awaiting_approval' });
          store.addEvent(pid, 'approval', pending.title, pending);
          paused = true;
          continue;
        }
        if (name === 'finish') {
          // "done" only when there really is a finished film: the agent sometimes calls finish right after the scenes
          let vf = null, film = null;
          try { vf = fs.statSync(safePath(p, a.video || 'out/final.mp4')); } catch (_) { vf = null; }
          try { film = fs.statSync(safePath(p, 'film.json')); } catch (_) { film = null; }
          const real = vf && vf.isFile() && vf.size > 1048576 && /\.mp4$/i.test(a.video || '') && (!film || vf.mtimeMs >= film.mtimeMs - 60000);
          if (!real) {
            r.badFinish = (r.badFinish || 0) + 1;
            const why = !vf ? `${a.video || 'the video'} does not exist` : vf.size <= 1048576 ? `${a.video} is too small to be a film` : `${a.video} is older than the latest film.json`;
            store.addMessage(pid, { role: 'tool', tool_call_id: tc.id, name, content: `NOT DONE: ${why}. The film is not rendered yet. Go on with the workflow: review_visuals if needed, render_draft, then render_final; call finish only after render_final succeeded, with the video path it gave.` });
            store.addEvent(pid, 'system', `The agent tried to finish but there is no rendered film yet (${why}): it goes on to rendering.`, { minor: true });
            if (r.badFinish >= 3) {
              store.updateProject(pid, { status: 'idle' });
              store.addEvent(pid, 'error', 'The agent kept saying the film is finished, but it was never rendered. Paused. Press Resume, or send "render the final film".', { fatal: true });
              return;
            }
            continue;
          }
          store.updateProject(pid, { final_video: a.video, final_srt: a.srt || null, stage: 'done', status: 'done' });
          store.addEvent(pid, 'done', a.summary || 'Film finished', a);
          store.addMessage(pid, { role: 'tool', tool_call_id: tc.id, name, content: 'Recorded. The user will review the final film.' });
          if (p.idea_id) { const idea = store.getIdea(p.idea_id); if (idea && ['idea', 'research', 'production'].includes(idea.status)) store.updateIdea(idea.id, { status: 'scheduled' }); }
          countStep(); try { eta.learn(store.getProject(pid)); } catch (_) {}
          finished = true;
          continue;
        }
        store.addEvent(pid, 'tool', describeCall(name, a), { name });
        r.current = `${name}: ${describeCall(name, a).slice(0, 120)}`;
        let out;
        // the same call again and again (seen with some free models): don't run it, tell the model; pause if it goes on
        const sig = `${name}|${JSON.stringify(a)}`;
        r.recent = [...(r.recent || []), sig].slice(-8);
        const repeats = r.recent.filter((x) => x === sig).length;
        if (repeats >= 3 && !['check_film', 'list_files', 'read_file', 'render_contact_sheet', 'tts_generate'].includes(name)) {
          out = { content: `NOT RUN: you already did exactly this ${repeats - 1} times and it changed nothing. Stop repeating it. Read the file you are changing (read_file), then make ONE different change, or move on to the next step of the workflow.` };
          if (repeats >= 5) {
            store.addMessage(pid, { role: 'tool', tool_call_id: tc.id, name, content: out.content });
            store.updateProject(pid, { status: 'idle' });
            store.addEvent(pid, 'error', `The agent kept repeating the same step (${name}), so it was paused to save time and AI credits. Press Resume, or send it an instruction. If it happens again, choose a stronger AI model in Settings → AI.`, { fatal: true });
            return;
          }
        } else if (PICTURE_TOOLS.has(name) && ['scene', 'review', 'render'].includes(store.getProject(pid).stage) && (r.lateSearches = (r.lateSearches || 0) + 1) > PICTURE_BUDGET) {
          out = { content: `NOT RUN: the picture budget for this stage is used up (${PICTURE_BUDGET} searches/downloads). Use the pictures already in images/ and go on with the workflow; the user checks and replaces pictures in the Pictures tab.` };
          if (r.lateSearches === PICTURE_BUDGET + 1) store.addEvent(pid, 'system', `Picture searching stopped for this run after ${PICTURE_BUDGET} searches in the ${store.getProject(pid).stage} stage, to save time. You can replace any picture in the Pictures tab.`, { minor: true });
        } else {
          try { out = await executeTool(r, p, name, a); } catch (e) { out = { content: `ERROR: ${e.message}` }; }
        }
        r.current = null;
        const msg = { role: 'tool', tool_call_id: tc.id, name, content: clip(out.content) };
        if (out.image) msg.image = out.image;
        store.addMessage(pid, msg);
        store.addEvent(pid, 'tool_result', clip(out.content, 4000), { name });
        if (out.stop) { // a problem only the user can fix: stop and tell them (no wasted work)
          store.updateProject(pid, { status: 'error' });
          store.addEvent(pid, 'error', out.content, { fatal: true });
          return;
        }
      }
      if (!finished) countStep();
      if (paused || finished) return;
    }
    store.updateProject(pid, { status: 'idle' });
    store.addEvent(pid, 'system', `Paused after ${config.AGENT_MAX_STEPS} steps. Press Resume or send "continue".`);
  } catch (e) {
    store.updateProject(pid, { status: 'error' });
    store.addEvent(pid, 'error', e instanceof llm.LLMError ? e.message : `${e.name}: ${e.message}\n${(e.stack || '').split('\n').slice(1, 6).join('\n')}`, { fatal: true });
  }
}

// Render without the agent (from the web app's Preview tab or Telegram).
function manualRender(pid, quality = 'final') {
  pid = Number(pid);
  if (motionOf(pid)) return motionOf(pid).renderNow(pid);
  if (isRunning(pid)) throw new Error('The agent is working on this film. Stop it first or let it finish.');
  const p = store.getProject(pid);
  const r = new Runner(pid);
  r.running = true;
  RUNNERS.set(pid, r);
  const label = quality === 'draft' ? 'draft render' : 'final render';
  store.addEvent(pid, 'system', `Started ${label}`);
  require('./channels').run(p.channel_id, () => render(r, p, 'film', { quality }, label)).then((res) => {
    if (!res.ok) { store.addEvent(pid, 'error', `Render failed:\n- ${res.errors.join('\n- ')}`, { fatal: true }); return; }
    if (quality !== 'draft') store.updateProject(pid, { final_video: res.video, final_srt: res.srt });
    store.addEvent(pid, 'system', `Rendered ${res.video} (${res.seconds} s, took ${res.renderSeconds} s)${(res.warnings || []).length ? '\nWarnings: ' + res.warnings.join(' / ') : ''}`);
  }).catch((e) => store.addEvent(pid, 'error', `Render failed: ${e.message}`, { fatal: true })).finally(() => { r.running = false; r.current = null; });
  return true;
}

module.exports = { withRenderSlot, _otherVoiceLines: otherVoiceLines, _ensureAudio: ensureAudio,
  needsUser, progressReport,
  filmLanguage,
  manualRender,
  STAGES, TOOLS, projectRoot, safePath, isRunning, liveOutput, start, stop, sendUserMessage, respondApproval,
  kickoff, resetConversation, systemPrompt, prepareMessages, RUNNERS, executeTool,
};
