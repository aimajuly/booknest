// 语音朗读辅助：把正文切分成适合逐句朗读的短文本，以及语音选择与时间格式化。
// 纯函数，不依赖 DOM，便于在 Node 单元测试中直接导入。
export const TTS_MAX_CHUNK = 150;
export const TTS_RATES = [0.75, 1, 1.25, 1.5, 2];
export const TTS_TIMER_MINUTES = [0, 15, 30, 60];
export const TTS_DEFAULT_LANG = 'zh-CN';

export function clampRate(value, fallback = 1) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const nearest = TTS_RATES.reduce((best, rate) => (
    Math.abs(rate - number) < Math.abs(best - number) ? rate : best
  ), fallback);
  return nearest;
}

export function normalizeSpeechText(text) {
  return String(text ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n[\s]*/g, '\n')
    .trim();
}

function needsSpace(left, right) {
  return /[A-Za-z0-9,.;:!?)]$/.test(left) && /^[A-Za-z0-9("']/.test(right);
}

function appendPiece(current, piece) {
  if (!current) return piece;
  if (!piece) return current;
  if (current.endsWith('\n') || piece.startsWith('\n')) return current + piece;
  return current + (needsSpace(current, piece) ? ' ' : '') + piece;
}

// 把长文本切成不超过 max 个字符的朗读片段：优先按句号/问号/感叹号/分号/换行切分，
// 过长的句子再按逗号切分，最后按长度硬切，避免单次朗读过长导致部分引擎中断。
export function splitSpeechText(text, max = TTS_MAX_CHUNK) {
  const limit = Math.max(20, Math.trunc(Number(max)) || TTS_MAX_CHUNK);
  const clean = normalizeSpeechText(text);
  if (!clean) return [];
  const sentences = clean.match(/[^。！？!?；;…\n]+[。！？!?；;…”’」』"')]*|\n+/g) || [clean];
  const chunks = [];
  let current = '';
  const push = () => {
    const value = current.trim();
    if (value) chunks.push(value);
    current = '';
  };
  const pushLong = sentence => {
    const parts = sentence.match(/[^，,、：:]+[，,、：:]?/g) || [sentence];
    let piece = '';
    for (const part of parts) {
      if (part.length > limit) {
        if (piece) { chunks.push(piece.trim()); piece = ''; }
        for (let index = 0; index < part.length; index += limit) {
          const slice = part.slice(index, index + limit).trim();
          if (slice) chunks.push(slice);
        }
      } else if ((piece + part).length > limit) {
        if (piece.trim()) chunks.push(piece.trim());
        piece = part;
      } else {
        piece += part;
      }
    }
    if (piece.trim()) chunks.push(piece.trim());
  };
  for (const raw of sentences) {
    const sentence = raw.replace(/\n+/g, ' ').trim();
    if (!sentence) { push(); continue; }
    if (sentence.length > limit) {
      push();
      pushLong(sentence);
      continue;
    }
    if ((current + sentence).length > limit) push();
    current = appendPiece(current, sentence);
  }
  push();
  return chunks;
}

// 优先使用用户指定的语音；否则优先中文（zh-CN > 其他 zh），没有中文语音时返回 null 交给系统默认。
export function pickVoice(voices, preferredURI = '', lang = TTS_DEFAULT_LANG) {
  const list = Array.isArray(voices) ? voices.filter(voice => voice && typeof voice.voiceURI === 'string') : [];
  if (preferredURI) {
    const exact = list.find(voice => voice.voiceURI === preferredURI);
    if (exact) return exact;
  }
  const prefix = String(lang || 'zh').toLowerCase().split(/[-_]/)[0];
  const matched = list.filter(voice => String(voice.lang || '').toLowerCase().startsWith(prefix));
  return matched.find(voice => /^zh[-_]cn/i.test(String(voice.lang || '')))
    || matched.find(voice => /^zh[-_]tw/i.test(String(voice.lang || '')))
    || matched[0]
    || null;
}

export function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(Number(ms) / 1000));
  if (!Number.isFinite(total)) return '';
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
