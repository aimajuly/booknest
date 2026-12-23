// AI 读书助手：结合当前书籍与章节正文回答读者提问、总结本章或解释选中文字。
// 只把必要的书名、章节与选中片段发送给用户自己配置的 AI 服务；不在服务端保存对话。
import { readBookForReader } from './reader-content.js';

const BOOK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_QUESTION = 500;
const MAX_TEXT = 1200;
const MAX_EXCERPT = 1500;
const MAX_CHAPTER_CHARS = 8000;
const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_CONTENT = 3000;
const MAX_CACHED_BOOKS = 3;

function clean(value, limit) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

export function stripChapterHtml(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeHistory(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input.slice(-MAX_HISTORY_TURNS * 2)) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : '';
    const content = clean(item.content, MAX_HISTORY_CONTENT);
    if (!role || !content) continue;
    out.push({ role, content });
  }
  return out;
}

export function buildAssistantMessages({ book, chapter, chapterTitle, chapterText, excerpt, action, question, text, history = [] }) {
  const system = [
    '你是一个严谨、友好的中文读书助手。请只依据下面提供的书籍内容回答；书中没有提到的信息不要编造，不确定时请明确说明。回答使用简体中文，简洁清晰，必要时分点说明。',
    '',
    `书名：《${book?.title || '未知书名'}》${book?.author ? `，作者：${book.author}` : ''}`,
    `当前章节：第 ${(chapter ?? 0) + 1} 章${chapterTitle ? ` · ${chapterTitle}` : ''}`,
    '章节正文（节选）：',
    chapterText || '（本章暂无正文）',
    ...(excerpt ? ['', '读者当前页附近的内容：', excerpt] : []),
  ].join('\n');
  let user;
  if (action === 'summary') {
    user = '请总结本章的主要内容与关键观点（5 条以内），最后用 1–2 句话给出阅读提示。';
  } else if (action === 'explain') {
    user = `请结合上下文解释这段文字的含义、作用或难点：\n“${text}”`;
  } else {
    user = question;
  }
  return [
    { role: 'system', content: system },
    ...history.map(item => ({ role: item.role, content: item.content })),
    { role: 'user', content: user },
  ];
}

export function createReadingAssistant({ library, aiSettings, fetchBook = readBookForReader, maxBooks = MAX_CACHED_BOOKS } = {}) {
  const cache = new Map();

  async function loadBook(bookId, source) {
    const stamp = `${source.path || ''}:${source.bytes || 0}:${source.format || ''}`;
    const cached = cache.get(bookId);
    if (cached && cached.stamp === stamp) return cached.book;
    const book = await fetchBook(source, {});
    if (cache.size >= maxBooks) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(bookId, { stamp, book });
    return book;
  }

  async function ask(input = {}, { signal } = {}) {
    const bookId = typeof input?.bookId === 'string' && BOOK_ID.test(input.bookId) ? input.bookId : '';
    if (!bookId) throw new Error('缺少书籍编号');
    if (!aiSettings || typeof aiSettings.chat !== 'function') throw new Error('请先在「设置 → AI 配置」中配置 AI 服务后再使用读书助手。');
    const profile = await aiSettings.profile().catch(() => null);
    if (!profile) throw new Error('请先在「设置 → AI 配置」中配置 AI 服务后再使用读书助手。');
    const action = ['summary', 'explain', 'ask'].includes(input?.action) ? input.action : 'ask';
    const question = clean(input.question, MAX_QUESTION);
    const text = clean(input.text, MAX_TEXT);
    const excerpt = clean(input.excerpt, MAX_EXCERPT);
    if (action === 'ask' && !question) throw new Error('请输入你的问题');
    if (action === 'explain' && !text) throw new Error('请先选中要解释的文字');
    const source = await library.readerSource(bookId);
    if (!source) throw new Error('找不到这本书，或本地文件已不可用');
    let book;
    try { book = await loadBook(bookId, source); }
    catch { throw new Error('无法读取这本书的内容'); }
    if (book.kind !== 'chapters') throw new Error('PDF 保持原版式，暂不支持读书助手');
    if (book.format === 'CBZ' || book.comic) throw new Error('图片/漫画类书籍暂不支持读书助手');
    const total = book.chapters?.length || 0;
    if (!total) throw new Error('这本书没有可用的章节内容');
    const chapterIndex = Math.min(total - 1, Math.max(0, Number.isInteger(input.chapter) ? input.chapter : 0));
    const chapter = book.chapters[chapterIndex];
    const chapterText = stripChapterHtml(chapter?.html).slice(0, MAX_CHAPTER_CHARS);
    const messages = buildAssistantMessages({
      book, chapter: chapterIndex, chapterTitle: chapter?.title || '', chapterText, excerpt,
      action, question, text, history: sanitizeHistory(input.history),
    });
    let answer;
    try {
      answer = await aiSettings.chat({ messages, signal, maxTokens: action === 'summary' ? 1200 : 1024 });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error(String(error?.message || 'AI 服务暂时不可用，请稍后重试'));
    }
    const cleanAnswer = String(answer || '').trim();
    if (!cleanAnswer) throw new Error('AI 没有返回内容，请稍后重试');
    return { answer: cleanAnswer, model: profile.model, action, chapter: chapterIndex };
  }

  return { ask };
}
