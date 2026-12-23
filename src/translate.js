// 划词翻译 / 词典：优先使用已配置的 AI 服务，未配置或失败时回退到公开词典接口。
// 不落盘、不记录查询历史，仅在内存中缓存最近的结果以减少重复请求。
const MAX_TEXT = 1000;
const MAX_CACHE = 200;
const DEFAULT_TIMEOUT_MS = 8000;
const YOUDAO_ENDPOINT = 'https://dict.youdao.com/jsonapi?q=';
const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';

export function normalizeTranslateText(input) {
  return String(input ?? '').replace(/\s+/g, ' ').trim();
}

export function hasCjk(text) {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(text || ''));
}

export function translateDirection(text) {
  return hasCjk(text) ? { from: 'zh-CN', to: 'en' } : { from: 'en', to: 'zh-CN' };
}

export function parseYoudaoDict(payload, text = '') {
  if (!payload || typeof payload !== 'object') return null;
  const word = Array.isArray(payload?.ec?.word) ? payload.ec.word[0] : null;
  const phoneticParts = [];
  if (word?.usphone) phoneticParts.push(`美 /${String(word.usphone).trim()}/`);
  if (word?.ukphone) phoneticParts.push(`英 /${String(word.ukphone).trim()}/`);
  const meanings = [];
  const trs = Array.isArray(word?.trs) ? word.trs : [];
  for (const entry of trs.slice(0, 8)) {
    const items = Array.isArray(entry?.tr) ? entry.tr : [];
    for (const item of items.slice(0, 6)) {
      const lines = Array.isArray(item?.l?.i) ? item.l.i : [item?.l?.i];
      for (const line of lines) {
        if (typeof line !== 'string') continue;
        const value = line.trim();
        if (!value) continue;
        const match = /^([a-z]{1,6}\.\s*)(.+)$/i.exec(value);
        if (match) meanings.push({ pos: match[1].trim(), defs: [match[2].trim()] });
        else meanings.push({ pos: '', defs: [value] });
      }
    }
  }
  let translation = typeof payload?.fanyi?.tran === 'string' ? payload.fanyi.tran.trim() : '';
  if (!translation && meanings.length) translation = meanings.map(item => `${item.pos} ${item.defs.join('；')}`.trim()).join('\n');
  if (!translation && !meanings.length) return null;
  if (!translation && text) translation = text;
  const web = Array.isArray(payload?.['web_trans']?.['web-trans'])
    ? payload['web_trans']['web-trans']
      .map(item => (Array.isArray(item?.translations) ? item.translations[0] : ''))
      .filter(value => typeof value === 'string' && value.trim())
      .slice(0, 2)
    : [];
  return {
    translation: translation || text,
    phonetic: phoneticParts.join(' · '),
    meanings,
    alternatives: web,
    provider: 'youdao',
    providerLabel: meanings.length || phoneticParts.length ? '有道词典' : '有道翻译',
  };
}

export function parseMyMemory(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const status = Number(payload.responseStatus);
  const translated = payload?.responseData?.translatedText;
  if (typeof translated !== 'string' || !translated.trim()) return null;
  if (Number.isFinite(status) && status !== 200) return null;
  if (/MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(translated)) return null;
  return {
    translation: translated.trim(),
    phonetic: '',
    meanings: [],
    alternatives: [],
    provider: 'mymemory',
    providerLabel: 'MyMemory 翻译',
  };
}

export function createTranslate({ aiSettings = null, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const cache = new Map();
  const inFlight = new Map();

  function remember(key, value) {
    if (cache.size >= MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, value);
  }

  function requestSignal(signal) {
    const timeout = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  async function viaAi({ text, mode, direction, signal }) {
    if (!aiSettings || typeof aiSettings.chat !== 'function') throw new Error('未配置 AI 服务');
    const profile = await aiSettings.profile();
    if (!profile) throw new Error('未配置 AI 服务');
    const target = direction.to === 'zh-CN' ? '简体中文' : '英文';
    const instructions = mode === 'dict'
      ? `你是一个精炼的词典助手。请把用户给出的词语翻译为${target}。输出格式：第一行是简明译文；如果原文是英文单词，第二行写音标（用 / / 包裹）；之后每行写一个「词性 释义」，最多 5 行。不要输出多余说明或 Markdown。`
      : `你是一个精炼的翻译助手。请把用户给出的文本翻译为${target}，保持原文语气与专有名词；只输出译文，不要解释，不要 Markdown。`;
    const content = await aiSettings.chat({
      messages: [{ role: 'system', content: instructions }, { role: 'user', content: text }],
      signal,
      maxTokens: mode === 'dict' ? 384 : 768,
    });
    const clean = String(content || '').trim();
    if (!clean) throw new Error('AI 未返回译文');
    const lines = clean.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    let translation = clean;
    let phonetic = '';
    const meanings = [];
    if (mode === 'dict' && lines.length > 1) {
      const phoneticLine = lines.find(line => /^\/[^/]+\/$/.test(line) || /^[\[(]?[a-zɑːəɪʊeæʌɒɔɜːθðʃʒŋˈˌ. ]+[\])]?$/i.test(line) && !/^[a-z]{1,5}\.\s/.test(line));
      if (phoneticLine) phonetic = phoneticLine;
      const rest = lines.filter(line => line !== phoneticLine);
      if (rest.length) translation = rest[0];
      for (const line of rest.slice(1)) {
        const match = /^([a-z]{1,6}\.\s*)(.+)$/i.exec(line);
        if (match) meanings.push({ pos: match[1].trim(), defs: [match[2].trim()] });
        else meanings.push({ pos: '', defs: [line] });
      }
    }
    return { translation, phonetic, meanings, alternatives: [], provider: 'ai', providerLabel: `AI 翻译 · ${profile.model}` };
  }

  async function viaYoudao({ text, signal }) {
    const response = await fetchImpl(`${YOUDAO_ENDPOINT}${encodeURIComponent(text)}`, {
      method: 'GET', headers: { accept: 'application/json' }, signal: requestSignal(signal), redirect: 'error',
    });
    if (!response.ok) throw new Error(`有道返回 HTTP ${response.status}`);
    const payload = await response.json();
    const parsed = parseYoudaoDict(payload, text);
    if (!parsed) throw new Error('有道未返回可用结果');
    return parsed;
  }

  async function viaMyMemory({ text, direction, signal }) {
    const url = `${MYMEMORY_ENDPOINT}?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(`${direction.from}|${direction.to}`)}`;
    const response = await fetchImpl(url, {
      method: 'GET', headers: { accept: 'application/json' }, signal: requestSignal(signal), redirect: 'error',
    });
    if (!response.ok) throw new Error(`MyMemory 返回 HTTP ${response.status}`);
    const payload = await response.json();
    const parsed = parseMyMemory(payload);
    if (!parsed) throw new Error('MyMemory 未返回可用结果');
    return parsed;
  }

  async function run({ text, mode, direction, signal }) {
    const errors = [];
    if (aiSettings) {
      try {
        return await viaAi({ text, mode, direction, signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        errors.push(String(error?.message || 'AI 翻译失败'));
      }
    }
    try {
      return await viaYoudao({ text, signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      errors.push(String(error?.message || '有道词典不可用'));
    }
    try {
      return await viaMyMemory({ text, direction, signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      errors.push(String(error?.message || 'MyMemory 不可用'));
    }
    throw new Error(`翻译服务暂时不可用（${errors.slice(0, 2).join('；')}）`);
  }

  async function translate(input = {}, { signal } = {}) {
    const text = normalizeTranslateText(input?.text);
    if (!text) throw new Error('请先选中要翻译的文字');
    if (text.length > MAX_TEXT) throw new Error(`选中的文字过长，请分段翻译（最多 ${MAX_TEXT} 字）`);
    const mode = input?.mode === 'dict' ? 'dict' : 'translate';
    const direction = translateDirection(text);
    const key = `${mode}:${direction.to}:${text}`;
    if (cache.has(key)) return { ...cache.get(key), cached: true };
    if (inFlight.has(key)) return inFlight.get(key);
    const task = (async () => {
      const result = await run({ text, mode, direction, signal });
      const payload = {
        text, mode, from: direction.from, to: direction.to,
        translation: result.translation, phonetic: result.phonetic || '', meanings: result.meanings || [],
        alternatives: result.alternatives || [], provider: result.provider, providerLabel: result.providerLabel,
      };
      remember(key, payload);
      return { ...payload, cached: false };
    })();
    inFlight.set(key, task);
    try {
      return await task;
    } finally {
      inFlight.delete(key);
    }
  }

  function clearCache() {
    cache.clear();
  }

  return { translate, clearCache };
}
