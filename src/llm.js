'use strict';
// Multi-provider LLM client with tool calling and images.
// Internal message format:
//   {role:'user', text}
//   {role:'assistant', text, tool_calls:[{id, name, args}]}
//   {role:'tool', tool_call_id, name, content, image_b64?}
const store = require('./store');

const PROVIDERS = {
  anthropic: { label: 'Anthropic (Claude)', base_url: 'https://api.anthropic.com/v1', kind: 'anthropic', model_hint: 'claude-sonnet-5-5' },
  openai: { label: 'OpenAI (ChatGPT / GPT)', base_url: 'https://api.openai.com/v1', kind: 'openai', model_hint: 'your GPT model id',
    note: 'Uses an API key from platform.openai.com (pay-as-you-go credits). A ChatGPT Plus/Pro subscription does not include API access.' },
  gemini: { label: 'Google Gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', kind: 'openai', model_hint: 'your Gemini model id' },
  openrouter: { label: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1', kind: 'openai', model_hint: 'e.g. anthropic/claude-sonnet-5-5' },
  deepseek: { label: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', kind: 'openai', model_hint: 'e.g. deepseek-flash' },
  nvidia: { label: 'NVIDIA (build.nvidia.com, free)', base_url: 'https://integrate.api.nvidia.com/v1', kind: 'openai', model_hint: 'e.g. deepseek-ai/deepseek-v3.1',
    note: 'Free key (nvapi-…) from build.nvidia.com → Settings → API Keys (free NVIDIA Developer account, no card). Many open models (DeepSeek, Qwen, Llama, Kimi, Nemotron, GPT-OSS…) behind one key; free use is rate-limited. Pick a model that supports tool calling, e.g. a recent DeepSeek, Qwen or Kimi model.' },
  groq: { label: 'Groq', base_url: 'https://api.groq.com/openai/v1', kind: 'openai', model_hint: 'your Groq model id' },
  mistral: { label: 'Mistral', base_url: 'https://api.mistral.ai/v1', kind: 'openai', model_hint: 'e.g. mistral-large-latest' },
  xai: { label: 'xAI (Grok)', base_url: 'https://api.x.ai/v1', kind: 'openai', model_hint: 'your Grok model id' },
  pollinations: { label: 'Pollinations (free, no key)', base_url: 'https://text.pollinations.ai/openai', base_url_with_key: 'https://gen.pollinations.ai/v1', kind: 'openai', model_hint: 'openai', default_model: 'openai', no_key: true,
    min_interval_ms: 15000, max_chars_no_key: 16000,
    note: 'Free, no sign-up, but without a key each request is limited to about 16,000 characters and one request every 15 seconds. That is too small for the film agent (its instructions alone are longer), so without a key Pollinations is only used for short jobs like YouTube titles and idea brainstorming. A key (sk_…) from enter.pollinations.ai removes the size limit; the app then uses gen.pollinations.ai automatically.' },
  custom: { label: 'Custom / Ollama (OpenAI-compatible)', base_url: 'http://localhost:11434/v1', kind: 'openai', model_hint: 'e.g. llama3.1:70b', no_key: true },
};

class LLMError extends Error {}
// Anthropic wants [A-Za-z0-9_-] ids; OpenAI allows at most 40 chars. Same input -> same output, so pairs still match.
const safeId = (id) => { const t = String(id || 'call').replace(/[^A-Za-z0-9_-]/g, '_'); return t.length > 40 ? t.slice(0, 24) + '_' + require('crypto').createHash('sha1').update(t).digest('hex').slice(0, 15) : t; };

function providerConfig(name) {
  if (!PROVIDERS[name]) throw new LLMError(`Unknown AI provider "${name}"`);
  const saved = (store.getSetting('providers', {}) || {})[name] || {};
  // Pollinations: keys only work on its newer gateway; without a key, use the free classic endpoint
  const base = saved.base_url || (saved.api_key && PROVIDERS[name].base_url_with_key) || PROVIDERS[name].base_url;
  return { ...PROVIDERS[name], api_key: saved.api_key || '', base_url: base.replace(/\/$/, ''), model: saved.model || PROVIDERS[name].default_model || '' };
}

// ---------------------------------------------------------------- priority list + fallback
// Settings: llm_priority = ['gemini', 'openrouter', 'anthropic'] (first = used first). Older installs only have
// default_llm {provider, model}; that still works as a one-item list.
function hasAccess(name) {
  try {
    const c = providerConfig(name);
    if (c.api_key) return true;
    if (name === 'custom') return !!store.getSetting('providers', {})?.custom?.base_url;
    return !!c.no_key;
  } catch (_) { return false; }
}
function modelFor(name) {
  const d = store.getSetting('default_llm', {}) || {};
  return providerConfig(name).model || (d.provider === name ? d.model || '' : '') || '';
}
function priorityList() {
  const saved = store.getSetting('llm_priority', null);
  const d = store.getSetting('default_llm', {}) || {};
  const list = Array.isArray(saved) ? saved : d.provider ? [d.provider] : []; // [] = you turned them all off
  return [...new Set(list)].filter((k) => PROVIDERS[k]);
}
function defaultProviderModel() {
  const first = priorityList().find(hasAccess) || priorityList()[0];
  return first ? [first, modelFor(first) || null] : [null, null];
}
// The providers to try, in order. A film pinned to a provider tries that one first, then the priority list.
function chain(pinned = null, pinnedModel = null) {
  const out = [];
  if (pinned) out.push({ provider: pinned, model: pinnedModel || modelFor(pinned) });
  for (const k of priorityList()) if (k !== pinned && hasAccess(k)) out.push({ provider: k, model: modelFor(k) });
  if (!out.length) { const k = priorityList()[0]; if (k) out.push({ provider: k, model: modelFor(k) }); }
  return out;
}

// After a quota / rate-limit / auth failure, skip that provider for a while (it is still tried as a last resort).
const cooling = new Map(); // provider -> { until, reason }
function coolDown(name, msg) {
  let mins = 0;
  if (/HTTP 429|rate.?limit|too many requests|RESOURCE_EXHAUSTED/i.test(msg)) mins = 10;
  if (/quota|insufficient|credit|billing|exceeded your current|per day|daily|HTTP 402/i.test(msg)) mins = 60;
  if (/HTTP 401|HTTP 403|invalid.*key|API key missing|unauthori[sz]ed/i.test(msg)) mins = 30;
  // won't fix itself soon: billing/subscription problems, spending caps, a model too small for the agent's requests
  if (/billing|subscription|payment|spending cap|paid_plan|HTTP 413|request too large|context.{0,20}(length|window)/i.test(msg)) mins = 360;
  if (/HTTP 5\d\d|HTTP 529|overloaded|fetch failed|timeout|timed out|ECONN|ENOTFOUND|refused|Request failed after retries/i.test(msg)) mins = Math.max(mins, 3);
  if (mins) cooling.set(name, { until: Date.now() + mins * 60000, reason: msg.slice(0, 160) });
}
function providerStatus() {
  const now = Date.now();
  return Object.fromEntries([...cooling].filter(([, v]) => v.until > now).map(([k, v]) => [k, { minutes_left: Math.ceil((v.until - now) / 60000), reason: v.reason }]));
}
const shortErr = (m) => String(m).replace(/\s+/g, ' ').slice(0, 180);

// Try each provider in turn. onSwitch(from, to, error) is called when moving to the next one.
async function chatChain(list, system, messages, tools = null, maxTokens = 8192, onSwitch = null) {
  if (!list.length) throw new LLMError('No AI provider set. Add a key and set the priority in Settings → AI models.');
  const now = Date.now();
  const ready = list.filter((x) => !(cooling.get(x.provider)?.until > now));
  const order = [...ready, ...list.filter((x) => !ready.includes(x))]; // cooling-down ones go last
  const errors = [];
  const size = String(system || '').length + JSON.stringify(messages || []).length + (tools ? JSON.stringify(tools).length : 0);
  for (let i = 0; i < order.length; i++) {
    const { provider, model } = order[i];
    const cfg = (() => { try { return providerConfig(provider); } catch (_) { return {}; } })();
    if (cfg.max_chars_no_key && !cfg.api_key && size > cfg.max_chars_no_key) {
      // known free-tier size limit: don't waste a request (and don't pause the provider for short jobs)
      errors.push(`${cfg.label}: request is ${Math.round(size / 1000)}k characters; the free no-key limit is ${cfg.max_chars_no_key / 1000}k. Add a free Pollinations key to use it for films.`);
      continue;
    }
    // the chosen model first, then other models of the same provider (Settings "Backup model", or other Gemini
    // models), skipping models that just hit their own limit
    const primary = model || cfg.model || '';
    const backups = await backupModels(provider, primary).catch(() => []);
    let models = [primary, ...backups].filter((m, k, a) => m && a.indexOf(m) === k);
    const fresh = models.filter((m) => !(modelCooling.get(`${provider}|${m}`) > Date.now()));
    models = (fresh.length ? fresh : models).slice(0, 4);
    if (!models.length) models = [primary];
    let lastErr = null;
    for (let j = 0; j < models.length; j++) {
      const m = models[j];
      try {
        const res = await api.chat(provider, m, system, messages, tools, maxTokens, order.length > 1 || models.length > 1 ? 2 : 4); // api.chat so tests can replace it
        // Some services (Pollinations) answer "out of credits" as a normal reply instead of an error: treat it as one
        if ((!res.tool_calls || !res.tool_calls.length) && /doesn'?t have enough credits|insufficient (credits|balance)|top[- ]?up\?ref=|low_balance/i.test(res.text || ''))
          throw new LLMError(`HTTP 402: out of credits (${shortErr(res.text)})`);
        cooling.delete(provider);
        if (m !== primary && lastErr && onSwitch) onSwitch(`${provider} ${primary}`.trim(), `${provider} ${m}`, shortErr(lastErr ? lastErr.message : ''));
        return { ...res, provider, model: m || providerConfig(provider).model };
      } catch (e) {
        lastErr = e;
        const mins = modelLimit(e.message);
        if (!mins) break; // a problem with the account or connection: other models of this provider won't help
        modelCooling.set(`${provider}|${m}`, Date.now() + mins * 60000);
        if (j < models.length - 1) e.message += ` (trying ${models[j + 1]})`;
      }
    }
    {
      const e = lastErr;
      const label = PROVIDERS[provider]?.label || provider;
      errors.push(`${label}: ${shortErr(e.message)}`);
      coolDown(provider, e.message);
      if (i < order.length - 1 && onSwitch) onSwitch(provider, order[i + 1].provider, shortErr(e.message));
    }
  }
  throw new LLMError(errors.length > 1 ? `All AI providers failed:\n- ${errors.join('\n- ')}` : errors[0].replace(/^[^:]+: /, ''));
}

// Errors that belong to one model (its own rate limit or quota, busy, not usable), not to the whole account.
// Returns how many minutes to skip that model, or 0 when switching model won't help.
const modelCooling = new Map(); // "provider|model" -> until
function modelLimit(msg) {
  if (/spending cap|spend cap|prepay|billing|credits are depleted|outstanding balance|HTTP 401|HTTP 403|invalid.*key|API key|fetch failed|ECONN|ENOTFOUND|timed out/i.test(msg)) return 0;
  if (/HTTP 404|not found|not supported|only supports|does not support|is not available|unsupported|HTTP 400.*model/i.test(msg)) return 120;
  if (/HTTP 429|RESOURCE_EXHAUSTED|rate.?limit|quota|too many requests|per day|per minute/i.test(msg)) return /per day|daily/i.test(msg) ? 240 : 10;
  if (/HTTP 503|HTTP 529|overloaded|high demand|UNAVAILABLE/i.test(msg)) return 3;
  return 0;
}

// Other models of the same provider to try: the "Backup model" from Settings, and for Gemini its other
// Flash models (stable before preview, lighter first, as they are busy less often).
async function backupModels(provider, current) {
  const set = (store.getSetting('providers', {}) || {})[provider] || {};
  const out = [];
  if (set.backup_model && set.backup_model !== current) out.push(set.backup_model);
  if (provider === 'gemini') {
    const list = await listModels(provider).catch(() => []);
    const flash = list.map((m) => m.id).filter((id) => /flash/i.test(id) && id !== current && !/image|tts|live|audio|thinking-exp|embedding|computer|robotics/i.test(id));
    flash.sort((a, b) => (/preview|exp/i.test(a) - /preview|exp/i.test(b)) || (/lite/i.test(b) - /lite/i.test(a)) || b.localeCompare(a));
    out.push(...flash.slice(0, 3));
  }
  return out;
}

// ---------------------------------------------------------------- model lists (for the Settings dropdowns)
const NOT_CHAT = /embed|whisper|tts|-live\b|live-|native-audio|robotics|dall-?e|moderation|transcribe|realtime|audio|image|imagen|veo|davinci|babbage|search-|aqa|guard|rerank|ocr/i;
const modelCache = new Map();
async function listModels(name, fresh = false) {
  const cfg = providerConfig(name);
  const ck = `${name}:${cfg.api_key}:${cfg.base_url}`;
  const hit = modelCache.get(ck);
  if (!fresh && hit && Date.now() - hit.t < 30 * 60 * 1000) return hit.v;
  if (!cfg.api_key && !cfg.no_key) throw new LLMError(`Add your ${cfg.label} API key first, then load the models.`);
  const headers = cfg.kind === 'anthropic'
    ? { 'x-api-key': cfg.api_key, 'anthropic-version': '2023-06-01' }
    : (cfg.api_key ? { authorization: `Bearer ${cfg.api_key}` } : {});
  const r = await require('./relay').fetchSmart(`${cfg.base_url}/models${cfg.kind === 'anthropic' ? '?limit=1000' : ''}`, { headers, signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  if (!r.ok) throw new LLMError(`Could not list ${cfg.label} models: HTTP ${r.status} ${text.slice(0, 200)}`);
  let j; try { j = JSON.parse(text); } catch (_) { throw new LLMError(`Bad model list from ${cfg.label}`); }
  const raw = Array.isArray(j) ? j : j.data || j.models || [];
  let models = raw.map((m) => (typeof m === 'string' ? { id: m } : m)).filter((m) => m && (m.id || m.name)).map((m) => {
    if (m.tools === false && name === 'pollinations') return null; // the agent needs tool calling
    const id = String(m.id || m.name).replace(/^models\//, '');
    const info = [m.display_name || (m.name && m.name !== id ? m.name : ''), m.context_length ? `${Math.round(m.context_length / 1000)}k context` : ''].filter(Boolean).join(' · ');
    return { id, name: id, info: info || (typeof m.description === 'string' ? m.description.slice(0, 80) : ''), created: m.created || (m.created_at ? Date.parse(m.created_at) / 1000 : 0) };
  }).filter(Boolean);
  if (!['custom', 'openrouter', 'pollinations'].includes(name)) models = models.filter((m) => !NOT_CHAT.test(m.id));
  if (name === 'nvidia') models = models.filter((m) => !/reward|retriever|nemoretriever|embedqa|nv-?embed|bge-|e5-|arctic-embed|safety|nemoguard|llama-guard|shieldgemma|parakeet|riva|canary|fastpitch|clip|deplot|kosmos|neva|fuyu|paligemma|cosmos|sdxl|stable-diffusion|flux|nvclip|grounding|cuopt|genmol|molmim|esm|diffdock|alphafold|openfold|proteinmpnn|rfdiffusion|evo2|usdcode|starcoder|codegemma|deepseek-coder|codellama/i.test(m.id))
    .map((m) => ({ ...m, info: [m.info !== m.id.split('/')[0] ? m.info : '', m.id.split('/')[0]].filter(Boolean).join(' · ') }));
  models.sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id));
  modelCache.set(ck, { t: Date.now(), v: models });
  return models;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// keep to a provider's free rate limit (e.g. Pollinations without a key: one request per 15 s)
const lastCall = new Map();
async function throttle(name, ms) {
  const wait = (lastCall.get(name) || 0) + ms - Date.now();
  lastCall.set(name, Date.now() + Math.max(0, wait));
  if (wait > 0) await sleep(wait);
}

async function post(url, headers, body, retries = 4) {
  let last = '';
  for (let attempt = 0; attempt < retries; attempt++) {
    let r;
    try {
      r = await require('./relay').fetchSmart(url, { method: 'POST', headers: { 'user-agent': 'DocumentaryStudio/2.1 (+https://github.com/DineshTechs/documentaryAI) Node.js', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(300000) });
    } catch (e) {
      last = require('./mcp').netError(e, url); await sleep(2 ** attempt * 1000); continue;
    }
    const text = await r.text();
    if ([429, 500, 502, 503, 504, 529].includes(r.status)) { last = `HTTP ${r.status}: ${text.slice(0, 400)}`; await sleep(Math.min(30000, 3000 * 2 ** attempt)); continue; }
    if (r.status >= 400) throw new LLMError(`HTTP ${r.status}: ${text.slice(0, 1500)}`);
    try { return JSON.parse(text); } catch (_) { throw new LLMError(`Bad JSON from provider: ${text.slice(0, 300)}`); }
  }
  throw new LLMError(`Request failed after retries: ${last}`);
}

// ---------------------------------------------------------------- Anthropic
function toAnthropic(messages) {
  const out = [];
  const push = (role, blocks) => {
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  for (const m of messages) {
    if (m.role === 'user') push('user', [{ type: 'text', text: m.text || '(continue)' }]);
    else if (m.role === 'assistant') {
      const blocks = [];
      if (m.text) blocks.push({ type: 'text', text: m.text });
      for (const tc of m.tool_calls || []) blocks.push({ type: 'tool_use', id: safeId(tc.id), name: tc.name, input: tc.args || {} });
      push('assistant', blocks.length ? blocks : [{ type: 'text', text: '(no output)' }]);
    } else if (m.role === 'tool') {
      let content = m.content || '(empty)';
      if (m.image_b64) content = [{ type: 'text', text: content }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: m.image_b64 } }];
      push('user', [{ type: 'tool_result', tool_use_id: safeId(m.tool_call_id), content }]);
    }
  }
  for (const msg of out) if (msg.role === 'user') msg.content.sort((a, b) => (a.type === 'tool_result' ? 0 : 1) - (b.type === 'tool_result' ? 0 : 1));
  return out;
}

async function chatAnthropic(cfg, model, system, messages, tools, maxTokens, retries = 4) {
  // the long system prompt (film guide) is cached by Anthropic, so repeated agent steps cost much less
  const sys = system && system.length > 4000 ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : system;
  const body = { model, max_tokens: maxTokens, system: sys, messages: toAnthropic(messages) };
  if (tools && tools.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  const data = await post(`${cfg.base_url}/messages`, { 'x-api-key': cfg.api_key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body, retries);
  const text = [], calls = [];
  for (const b of data.content || []) {
    if (b.type === 'text') text.push(b.text);
    else if (b.type === 'tool_use') calls.push({ id: b.id, name: b.name, args: b.input || {} });
  }
  const u = data.usage || {};
  return { text: text.join('\n').trim(), tool_calls: calls,
    usage: { in: u.input_tokens || 0, out: u.output_tokens || 0, cache_read: u.cache_read_input_tokens || 0, cache_write: u.cache_creation_input_tokens || 0 } };
}

// ---------------------------------------------------------------- OpenAI-compatible
// Gemini thinking models sign their tool calls (extra_content.google.thought_signature) and want the signature
// back. Calls made by another provider have none: Google documents this placeholder for that case.
const SKIP_SIG = 'skip_thought_signature_validator';
// Models that can't look at pictures need plain-text messages ("content must be a string")
const TEXT_ONLY_PROVIDERS = new Set(['groq', 'deepseek']);
const textOnlyModels = new Set(); // "provider|model" found to refuse images at run time
function toOpenAI(system, messages, provider = null, { images = true, gemini = provider === 'gemini' } = {}) {
  const out = system ? [{ role: 'system', content: system }] : [];
  const imgs = [];
  const flush = () => {
    if (!imgs.length) return;
    if (images) {
      out.push({ role: 'user', content: [{ type: 'text', text: 'Images returned by view_image:' },
        ...imgs.map((b) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b}` } }))] });
    } else {
      out.push({ role: 'user', content: `(${imgs.length} image(s) from view_image are not shown: this AI model can't see pictures. Judge from check_film, the file names and the text instead.)` });
    }
    imgs.length = 0;
  };
  for (const m of messages) {
    if (m.role !== 'tool') flush();
    if (m.role === 'user') out.push({ role: 'user', content: m.text || '(continue)' });
    else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.text || '' };
      if (m.tool_calls && m.tool_calls.length) {
        msg.tool_calls = m.tool_calls.map((tc, i) => {
          const call = { id: safeId(tc.id), type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) } };
          if (gemini) {
            const sig = tc.extra && tc.extra.google && tc.extra.google.thought_signature;
            if (sig) call.extra_content = { google: { thought_signature: sig } };
            else if (i === 0) call.extra_content = { google: { thought_signature: SKIP_SIG } };
          }
          return call;
        });
      }
      out.push(msg);
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: safeId(m.tool_call_id), content: m.content || '(empty)' });
      if (m.image_b64) imgs.push(m.image_b64);
    }
  }
  flush();
  return out;
}

async function chatOpenAI(cfg, model, system, messages, tools, maxTokens, provider, retries = 4) {
  const key = `${provider}|${model}`;
  const images = !TEXT_ONLY_PROVIDERS.has(provider) && !textOnlyModels.has(key) && !cfg.text_only
    && (provider !== 'nvidia' || /vision|\bvl\b|-vl-|vlm|llama-4|multimodal|omni|gemma-3/i.test(model));
  try { return await chatOpenAIOnce(cfg, model, system, messages, tools, maxTokens, provider, retries, images); }
  catch (e) {
    // the model refused the pictures: remember it and send text only
    if (images && /content must be a string|image_url|does not support image|image input|vision|multimodal|unsupported content/i.test(e.message)) {
      textOnlyModels.add(key);
      return chatOpenAIOnce(cfg, model, system, messages, tools, maxTokens, provider, retries, false);
    }
    throw e;
  }
}
async function chatOpenAIOnce(cfg, model, system, messages, tools, maxTokens, provider, retries, images) {
  // Google's endpoint also through "Custom" (e.g. a second, free Gemini key): it needs the thought signatures too
  const gemini = provider === 'gemini' || /generativelanguage\.googleapis\.com/i.test(cfg.base_url || '');
  const body = { model, messages: toOpenAI(system, messages, provider, { images, gemini }) };
  if (tools && tools.length) body.tools = tools.map((t) => ({ type: 'function', function: t }));
  if (maxTokens && provider !== 'openai') body.max_tokens = maxTokens;
  const headers = { 'content-type': 'application/json' };
  if (cfg.api_key) headers.authorization = `Bearer ${cfg.api_key}`;
  if (provider === 'openrouter') body.usage = { include: true };
  if (provider === 'openrouter') { headers['HTTP-Referer'] = 'https://github.com/documentary-studio'; headers['X-Title'] = 'Documentary Studio'; }
  const data = await post(`${cfg.base_url}/chat/completions`, headers, body, retries);
  const choice = ((data.choices || [])[0] || {}).message || {};
  const calls = (choice.tool_calls || []).map((tc, i) => {
    let args = {};
    try { args = JSON.parse(tc.function?.arguments || '{}'); } catch (_) { args = { _raw: tc.function?.arguments }; }
    const out = { id: tc.id || `call_${Date.now()}_${i}`, name: tc.function?.name, args };
    if (tc.extra_content) out.extra = tc.extra_content; // e.g. Gemini's thought signature, sent back next turn
    return out;
  });
  let content = choice.content;
  if (Array.isArray(content)) content = content.map((p) => p.text || '').join('');
  const u = data.usage || {};
  // prompt_tokens includes cached ones; OpenAI/Gemini report them in prompt_tokens_details, DeepSeek as prompt_cache_hit_tokens
  const cached = (u.prompt_tokens_details || {}).cached_tokens || u.prompt_cache_hit_tokens || 0;
  const usage = { in: Math.max(0, (u.prompt_tokens || 0) - cached), out: u.completion_tokens || 0, cache_read: cached, cache_write: 0 };
  if (typeof u.cost === 'number') usage.cost = u.cost; // OpenRouter reports the exact charge
  return { text: String(content || '').trim(), tool_calls: calls, usage };
}

async function chat(provider, model, system, messages, tools = null, maxTokens = 8192, retries = 4) {
  const cfg = providerConfig(provider);
  model = model || cfg.model;
  if (!model) throw new LLMError(`No model set for ${cfg.label}. Set one in Settings.`);
  if (cfg.kind === 'anthropic') {
    if (!cfg.api_key) throw new LLMError('Anthropic API key missing. Add it in Settings.');
    return chatAnthropic(cfg, model, system, messages, tools, maxTokens, retries);
  }
  if (!cfg.no_key && !cfg.api_key) throw new LLMError(`${cfg.label} API key missing. Add it in Settings.`);
  if (cfg.min_interval_ms && !cfg.api_key) await throttle(provider, cfg.min_interval_ms);
  return chatOpenAI(cfg, model, system, messages, tools, maxTokens, provider, retries);
}

function parseJson(text) {
  let t = String(text || '').trim();
  if (t.startsWith('```')) t = t.replace(/^```[a-zA-Z]*\n?/, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch (_) { /* try to find the JSON inside */ }
  for (const [o, c] of [['{', '}'], ['[', ']']]) {
    const s = t.indexOf(o), e = t.lastIndexOf(c);
    if (s !== -1 && e > s) { try { return JSON.parse(t.slice(s, e + 1)); } catch (_) { /* next */ } }
  }
  throw new LLMError(`The AI did not return valid JSON:\n${t.slice(0, 600)}`);
}

// ---------------------------------------------------------------- cost counter
// USD per 1M tokens: [input, output, cache read, cache write]. First match wins. These are estimates from public
// price lists (Nov 2026); prices change, so Settings → AI models lets you correct any model's price.
const PRICE_TABLE = [
  [/claude-haiku-5/i, [0.10, 0.50, 0.01, 0.125]],
  [/claude-sonnet-5/i, [2, 10, 0.10, 2.5]],
  [/claude-opus-5/i, [4, 20, 0.20, 5]],
  [/claude-fable-5|claude-mythos-5/i, [8, 40, 0.20, 10]],
  [/deepseek.*flash/i, [0.3, 1.2, 0.006, 0]], // official peak rates (off-peak is half), Nov 2026
  [/deepseek.*pro/i, [1.32, 3.96, 0.044, 0]],
];
const FREE_PROVIDERS = { pollinations: 'free', gemini: 'free tier', nvidia: 'free (NVIDIA Build)' }; // Gemini: set a price if billing is on
function priceFor(provider, model) {
  const own = (store.getSetting('llm_prices', {}) || {})[model];
  if (own && own.in !== '' && own.in != null) return { p: [+own.in || 0, +own.out || 0, own.cache != null && own.cache !== '' ? +own.cache : (+own.in || 0) * 0.1, (+own.in || 0) * 1.25], source: 'yours' };
  if (FREE_PROVIDERS[provider]) return { p: [0, 0, 0, 0], source: FREE_PROVIDERS[provider] };
  const hit = PRICE_TABLE.find(([re]) => re.test(model || ''));
  return hit ? { p: hit[1], source: 'estimate' } : null;
}
function costOf(provider, model, u) {
  if (typeof u.cost === 'number') return { cost: u.cost, known: true };
  const pr = priceFor(provider, model);
  if (!pr) return { cost: 0, known: false };
  const [i, o, cr, cw] = pr.p;
  return { cost: ((u.in || 0) * i + (u.out || 0) * o + (u.cache_read || 0) * cr + (u.cache_write || 0) * cw) / 1e6, known: true };
}
const blankUsage = () => ({ calls: 0, in: 0, out: 0, cache_read: 0, cache_write: 0, cost: 0, unpriced_calls: 0 });
function addTo(t, u, c) {
  t.calls++; for (const k of ['in', 'out', 'cache_read', 'cache_write']) t[k] += u[k] || 0;
  t.cost += c.cost; if (!c.known) t.unpriced_calls++;
  return t;
}
// Adds one AI call to the monthly total, and to the film's total when pid is given. Returns the call's cost.
function recordUsage(res, pid = null) {
  if (!res || !res.usage) return 0;
  const key = `${res.provider}:${res.model}`;
  const c = costOf(res.provider, res.model, res.usage);
  const month = new Date().toISOString().slice(0, 7);
  const all = store.getSetting('usage_monthly', {}) || {};
  const m = all[month] || { ...blankUsage(), by_model: {} };
  addTo(m, res.usage, c); m.by_model[key] = addTo(m.by_model[key] || blankUsage(), res.usage, c);
  const months = Object.keys({ ...all, [month]: m }).sort().slice(-12); // keep a year
  store.setSetting('usage_monthly', Object.fromEntries(months.map((k) => [k, k === month ? m : all[k]])));
  // the day's total too (in the Telegram time zone), for the daily summary; kept for 62 days
  bumpDay((d) => { addTo(d, res.usage, c); d.by_model[key] = addTo(d.by_model[key] || blankUsage(), res.usage, c); });
  if (pid != null) {
    const p = store.getProject(pid);
    if (p) {
      const t = p.usage || { ...blankUsage(), by_model: {} };
      addTo(t, res.usage, c); t.by_model = t.by_model || {}; t.by_model[key] = addTo(t.by_model[key] || blankUsage(), res.usage, c);
      store.updateProject(pid, { usage: t });
    }
  }
  return c.cost;
}

// The local date (YYYY-MM-DD) in the Telegram time zone (where the daily summary is sent), else Asia/Kolkata
function dayKey(at = new Date()) {
  const tz = ((store.getSetting('telegram', {}) || {}).timezone) || 'Asia/Kolkata';
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at); }
  catch (_) { return at.toISOString().slice(0, 10); }
}
function bumpDay(fn, day = dayKey()) {
  const all = store.getSetting('usage_daily', {}) || {};
  const d = all[day] || { ...blankUsage(), by_model: {}, voice: {} };
  d.by_model = d.by_model || {}; d.voice = d.voice || {};
  fn(d);
  const days = Object.keys({ ...all, [day]: d }).sort().slice(-62);
  store.setSetting('usage_daily', Object.fromEntries(days.map((k) => [k, k === day ? d : all[k]])));
}
// Narration made by a voice service: characters per provider (ElevenLabs and AI Awaaz bill by characters)
function recordVoice(provider, chars, pid = null) {
  chars = Math.max(0, Math.round(+chars || 0));
  if (!chars || !provider) return;
  bumpDay((d) => { const v = d.voice[provider] || { chars: 0, lines: 0 }; v.chars += chars; v.lines += 1; d.voice[provider] = v; });
  const month = new Date().toISOString().slice(0, 7);
  const all = store.getSetting('usage_monthly', {}) || {};
  if (all[month]) { const v = (all[month].voice = all[month].voice || {}); v[provider] = (v[provider] || 0) + chars; store.setSetting('usage_monthly', all); }
  if (pid != null) { const p = store.getProject(pid); if (p) { const v = { ...(p.voice_usage || {}) }; v[provider] = (v[provider] || 0) + chars; store.updateProject(pid, { voice_usage: v }); } }
}
const usageDay = (day = dayKey()) => (store.getSetting('usage_daily', {}) || {})[day] || null;

// One-shot JSON answer (metadata, ideas). Tests may replace this function.
const api = {
  async completeJson(prompt, system = 'You are a helpful assistant. Reply with JSON only.', provider = null, model = null, pid = null) {
    const list = chain(provider, model);
    const res = await api.chatChain(list, system, [{ role: 'user', text: prompt }], null, 4096);
    try { recordUsage(res, pid); } catch (_) {}
    return parseJson(res.text);
  },
  chat,
  chatChain: (...a) => chatChain(...a),
  async test(provider, model) {
    const res = await api.chat(provider, model, 'Reply with the single word: OK', [{ role: 'user', text: 'ping' }], null, 20);
    return res.text;
  },
};

module.exports = Object.assign(api, { PROVIDERS, LLMError, providerConfig, defaultProviderModel, toAnthropic, toOpenAI, parseJson, listModels, chain, priorityList, modelFor, hasAccess, providerStatus, safeId, recordUsage, recordVoice, usageDay, dayKey, costOf, priceFor, PRICE_TABLE });
