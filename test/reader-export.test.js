import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAllNotes, formatBookNotes } from '../src/reader-export.js';

const book = { id: 'book-1', title: '测试之书', author: '测试作者', format: 'EPUB' };
const notes = [
  { id: 'nt-1', chapter: 1, chapterTitle: '第二章 转折', start: 2, end: 12, text: '划线文字', note: '一段想法\n第二行', color: 'green', percent: 0.42, createdAt: '2026-12-22T03:00:00.000Z', updatedAt: '2026-12-22T04:00:00.000Z' },
  { id: 'nt-2', chapter: 0, chapterTitle: '', start: 0, end: 4, text: '另一段', note: '', color: 'yellow', percent: 0.1, createdAt: '2026-12-21T03:00:00.000Z' },
];
const bookmarks = [{ id: 'bm-1', chapter: 1, ratio: 0.42, percent: 0.42, label: '第二章', excerpt: '书签摘要', createdAt: '2026-12-22T05:00:00.000Z' }];

test('book notes export to Markdown, CSV and JSON with quotes, thoughts, bookmarks and chapter titles', () => {
  const markdown = formatBookNotes(book, notes, bookmarks, 'md');
  assert.match(markdown, /^# 《测试之书》笔记与划线/m);
  assert.match(markdown, /作者：测试作者/);
  assert.match(markdown, /### 第 2 章 · 第二章 转折/);
  assert.match(markdown, /> 划线文字/);
  assert.match(markdown, /想法：一段想法\n第二行/);
  assert.match(markdown, /绿色 · 42% · 2026-12-22 04:00/);
  assert.match(markdown, /## 书签/);
  assert.match(markdown, /书签摘要/);

  const csv = formatBookNotes(book, notes, bookmarks, 'csv');
  assert.match(csv, /^类型,书名,作者,章节,位置,颜色,引用,想法,时间/);
  assert.match(csv, /划线,测试之书,测试作者,第 2 章 · 第二章 转折,42%,绿色,划线文字,"一段想法\n第二行",2026-12-22 04:00/);
  assert.match(csv, /书签,测试之书,测试作者,第 2 章 · 第二章,42%,,书签摘要,,2026-12-22 05:00/);

  const json = JSON.parse(formatBookNotes(book, notes, bookmarks, 'json'));
  assert.equal(json.book.title, '测试之书');
  assert.equal(json.notes.length, 2);
  assert.equal(json.bookmarks.length, 1);
});

test('all notes export groups by book and handles empty sets', () => {
  const all = formatAllNotes([{ book, notes, bookmarks }], 'md');
  assert.match(all, /^# BookNest 笔记与划线/);
  assert.match(all, /## 《测试之书》/);
  assert.match(all, /#### 第 2 章 · 第二章 转折/);
  assert.match(formatAllNotes([], 'md'), /暂无划线或想法/);
  const csv = formatAllNotes([{ book, notes: [{ ...notes[0], text: 'a,b"c' }], bookmarks: [] }], 'csv');
  assert.match(csv, /"a,b""c"/);
  const parsed = JSON.parse(formatAllNotes([{ book, notes, bookmarks }], 'json'));
  assert.equal(parsed.books[0].notes.length, 2);
});
