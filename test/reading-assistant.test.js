import test from 'node:test';
import assert from 'node:assert/strict';
import {
  stripChapterHtml, sanitizeHistory, buildAssistantMessages, createReadingAssistant,
} from '../src/reading-assistant.js';

const sampleBook = {
  id: 'book-1', kind: 'chapters', title: '测试之书', author: '测试作者',
  chapters: [
    { title: '第一章 起点', html: '<section><h1>第一章 起点</h1><p>这是第一章的正文内容。</p><p>第二段。</p></section>' },
    { title: '第二章 转折', html: '<p>第二章正文。</p>' },
  ],
};

function fixture({ configured = true, book = sampleBook } = {}) {
  const calls = [];
  const aiSettings = {
    profile: async () => (configured ? { id: 'p1', model: 'mock-model', location: 'local' } : null),
    chat: async ({ messages, maxTokens }) => {
      calls.push({ messages, maxTokens });
      return 'AI 回答内容';
    },
  };
  const library = { readerSource: async id => (id === 'book-1' ? { id, path: 'book.txt', bytes: 100, format: 'TXT' } : null) };
  let reads = 0;
  const fetchBook = async () => { reads++; return book; };
  const assistant = createReadingAssistant({ library, aiSettings, fetchBook });
  return { assistant, calls, getReads: () => reads };
}

test('stripChapterHtml extracts readable text', () => {
  assert.equal(stripChapterHtml('<h1>标题</h1><p>第一段&nbsp;内容 &amp; 更多</p><script>bad()</script>'), '标题 第一段 内容 & 更多');
  assert.equal(stripChapterHtml(''), '');
  assert.equal(stripChapterHtml(null), '');
});

test('sanitizeHistory keeps valid alternating-capable messages within limits', () => {
  const history = sanitizeHistory([
    { role: 'user', content: ' 问题一 ' },
    { role: 'assistant', content: '回答一' },
    { role: 'system', content: '忽略' },
    { role: 'user', content: '' },
    null,
    { role: 'assistant', content: 'x'.repeat(5000) },
  ]);
  assert.equal(history.length, 3);
  assert.deepEqual(history[0], { role: 'user', content: '问题一' });
  assert.equal(history[2].content.length, 3000);
  assert.deepEqual(sanitizeHistory('bad'), []);
});

test('buildAssistantMessages includes book context, excerpt and history', () => {
  const messages = buildAssistantMessages({
    book: sampleBook, chapter: 1, chapterTitle: '第二章 转折', chapterText: '第二章正文。',
    excerpt: '当前页摘录', action: 'ask', question: '主角是谁？',
    history: [{ role: 'user', content: '上一问' }, { role: 'assistant', content: '上一答' }],
  });
  assert.equal(messages.length, 4);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /《测试之书》/);
  assert.match(messages[0].content, /作者：测试作者/);
  assert.match(messages[0].content, /第 2 章 · 第二章 转折/);
  assert.match(messages[0].content, /第二章正文。/);
  assert.match(messages[0].content, /当前页摘录/);
  assert.deepEqual(messages[1], { role: 'user', content: '上一问' });
  assert.deepEqual(messages[2], { role: 'assistant', content: '上一答' });
  assert.deepEqual(messages[3], { role: 'user', content: '主角是谁？' });
  const summary = buildAssistantMessages({ book: sampleBook, chapter: 0, chapterTitle: '第一章 起点', chapterText: '正文', action: 'summary' });
  assert.match(summary.at(-1).content, /总结本章/);
  const explain = buildAssistantMessages({ book: sampleBook, chapter: 0, chapterText: '正文', action: 'explain', text: '某段文字' });
  assert.match(explain.at(-1).content, /某段文字/);
});

test('assistant summarizes a chapter using configured AI and caches book parsing', async () => {
  const { assistant, calls, getReads } = fixture();
  const result = await assistant.ask({ bookId: 'book-1', chapter: 1, action: 'summary', excerpt: '当前页内容' });
  assert.equal(result.answer, 'AI 回答内容');
  assert.equal(result.model, 'mock-model');
  assert.equal(result.action, 'summary');
  assert.equal(result.chapter, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].messages[0].role, 'system');
  assert.match(calls[0].messages[0].content, /第二章正文/);
  assert.match(calls[0].messages[0].content, /当前页内容/);
  assert.match(calls[0].messages.at(-1).content, /总结本章/);
  await assistant.ask({ bookId: 'book-1', chapter: 0, action: 'ask', question: '你好' });
  assert.equal(getReads(), 1, '同一本书应复用已解析内容');
});

test('assistant validates input and AI configuration', async () => {
  const { assistant, calls } = fixture();
  await assert.rejects(() => assistant.ask({ bookId: 'bad id', question: 'x' }), /缺少书籍编号/);
  await assert.rejects(() => assistant.ask({ bookId: 'book-1', action: 'ask', question: '   ' }), /请输入你的问题/);
  await assert.rejects(() => assistant.ask({ bookId: 'book-1', action: 'explain', text: '' }), /请先选中要解释的文字/);
  await assert.rejects(() => assistant.ask({ bookId: 'missing', action: 'summary' }), /找不到这本书/);
  assert.equal(calls.length, 0);

  const unconfigured = fixture({ configured: false });
  await assert.rejects(() => unconfigured.assistant.ask({ bookId: 'book-1', action: 'summary' }), /请先在「设置 → AI 配置」中配置 AI 服务/);

  const pdf = fixture({ book: { id: 'book-1', kind: 'pdf', chapters: [] } });
  await assert.rejects(() => pdf.assistant.ask({ bookId: 'book-1', action: 'summary' }), /PDF 保持原版式/);

  const empty = fixture({ book: { id: 'book-1', kind: 'chapters', chapters: [] } });
  await assert.rejects(() => empty.assistant.ask({ bookId: 'book-1', action: 'summary' }), /没有可用的章节内容/);
});

test('assistant passes sanitized history and clamps long chapter text', async () => {
  const longBook = {
    id: 'book-1', kind: 'chapters', title: '长书', author: '',
    chapters: [{ title: '长章', html: `<p>${'字'.repeat(20000)}</p>` }],
  };
  const { assistant, calls } = fixture({ book: longBook });
  await assistant.ask({
    bookId: 'book-1', chapter: 0, action: 'ask', question: '问题', chapter: 99,
    history: [{ role: 'user', content: '之前的问题' }, { role: 'assistant', content: '之前的回答' }, { role: 'system', content: '忽略' }],
  });
  const messages = calls[0].messages;
  assert.equal(messages.length, 4);
  assert.deepEqual(messages[1], { role: 'user', content: '之前的问题' });
  assert.deepEqual(messages[2], { role: 'assistant', content: '之前的回答' });
  assert.deepEqual(messages[3], { role: 'user', content: '问题' });
  const chapterPart = messages[0].content.split('章节正文（节选）：\n')[1].split('\n\n读者当前页')[0];
  assert.equal(chapterPart.length, 8000);
});
