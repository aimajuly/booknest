import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFulltextIndex, findMatches, normalizeFulltextQuery } from '../src/fulltext.js';

test('findMatches locates case-insensitive matches with snippets and limits per book', () => {
  const chapters = [
    { title: '第一章', text: 'Apple pie is nice. Another APPLE here. apple apple apple apple apple' },
    { title: '第二章', text: '没有匹配的内容。' },
    { title: '第三章', text: '最后还有一个 apple。' },
  ];
  assert.equal(normalizeFulltextQuery('  apple \n pie '), 'apple pie');
  const hits = findMatches(chapters, 'apple');
  assert.equal(hits.length, 4, '默认每本书最多返回 4 处');
  assert.equal(hits[0].chapter, 0);
  assert.equal(hits[0].offset, 0);
  assert.equal(hits[0].match, 'Apple');
  assert.equal(hits[0].after.startsWith(' pie'), true);
  assert.equal(hits[1].offset, 27);
  assert.equal(hits[1].match, 'APPLE');
  assert.equal(hits[0].chapterTitle, '第一章');
  assert.deepEqual(findMatches(chapters, ''), []);
  assert.deepEqual(findMatches(chapters, '不存在'), []);
  assert.equal(findMatches(chapters, 'apple', { perBook: 10 }).length, 8);
});

test('fulltext index searches multiple books and caches parsed content in memory and on disk', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-fulltext-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sources = {
    'book-a': { id: 'book-a', path: 'a.epub', bytes: 100, mtime: 1 },
    'book-b': { id: 'book-b', path: 'b.txt', bytes: 200, mtime: 1 },
  };
  const books = {
    'book-a': { kind: 'chapters', chapters: [
      { title: '起点', html: '<h1>起点</h1><p>这是关于星辰大海的故事。</p>' },
      { title: '转折', html: '<p>星辰大海并不遥远。</p>' },
    ] },
    'book-b': { kind: 'chapters', chapters: [{ title: '正文', html: '<p>另一本书也提到了星辰。</p>' }] },
  };
  let fetches = 0;
  const library = {
    readerSource: async id => sources[id] || null,
    fulltextCandidates: async () => [
      { id: 'book-a', title: '书 A', author: '作者甲', format: 'EPUB' },
      { id: 'book-b', title: '书 B', author: '', format: 'TXT' },
      { id: 'book-c', title: '缺失的书', author: '', format: 'TXT' },
    ],
  };
  const fetchBook = async source => { fetches++; return books[source.id]; };
  const index = createFulltextIndex({ dataDir: dir, library, fetchBook });

  await assert.rejects(() => index.search('   '), /请输入要搜索的内容/);
  const result = await index.search('星辰');
  assert.equal(result.query, '星辰');
  assert.equal(result.total, 3);
  assert.equal(result.scanned, 3);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.books.map(book => [book.id, book.count]), [['book-a', 2], ['book-b', 1]]);
  assert.deepEqual(result.hits.map(hit => [hit.bookId, hit.chapter]), [['book-a', 0], ['book-a', 1], ['book-b', 0]]);
  assert.equal(result.hits[0].match, '星辰');
  assert.match(result.hits[0].before, /关于/);
  assert.equal(result.hits[0].chapterTitle, '起点');
  assert.equal(result.hits[0].bookTitle, '书 A');
  assert.equal(fetches, 2, '缺失文件的书不解析，其余各解析一次');

  // 内存缓存：再次搜索不重新解析
  const second = await index.search('大海');
  assert.equal(second.total, 2);
  assert.equal(fetches, 2);

  // 磁盘缓存：新实例直接读取，不再解析
  const restarted = createFulltextIndex({ dataDir: dir, library, fetchBook: async () => { fetches++; return books['book-a']; } });
  const third = await restarted.search('星辰');
  assert.equal(third.total, 3);
  assert.equal(fetches, 2, '重启后应复用磁盘缓存');

  // 源文件变化后自动重建
  sources['book-a'] = { ...sources['book-a'], bytes: 999 };
  books['book-a'] = { kind: 'chapters', chapters: [{ title: '新版', html: '<p>改版后的星辰内容。</p>' }] };
  const fourth = await restarted.search('星辰');
  assert.equal(fourth.hits.filter(hit => hit.bookId === 'book-a').length, 1);
  assert.equal(fourth.hits.find(hit => hit.bookId === 'book-a').chapterTitle, '新版');

  const cached = JSON.parse(await readFile(path.join(dir, 'fulltext', 'book-a.json'), 'utf8'));
  assert.equal(cached.version, 1);
  assert.equal(cached.bookId, 'book-a');
  assert.equal(cached.stamp, 'a.epub:999:1');
  assert.equal(cached.chapters[0].text, '改版后的星辰内容。');
});

test('fulltext search skips unreadable books and respects the hit limit', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-fulltext-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const library = {
    readerSource: async id => ({ id, path: `${id}.txt`, bytes: 1, mtime: 1 }),
    fulltextCandidates: async () => [
      { id: 'good', title: '好书', author: '', format: 'TXT' },
      { id: 'bad', title: '损坏', author: '', format: 'TXT' },
      { id: 'pdf', title: 'PDF', author: '', format: 'PDF' },
    ],
  };
  const fetchBook = async source => {
    if (source.id === 'bad') throw new Error('损坏');
    if (source.id === 'pdf') return { kind: 'pdf', chapters: [] };
    return { kind: 'chapters', chapters: [{ title: '一', html: `<p>${'关键词 '.repeat(10)}</p>` }] };
  };
  const index = createFulltextIndex({ dataDir: dir, library, fetchBook });
  const result = await index.search('关键词', { limit: 2 });
  assert.equal(result.total, 2);
  assert.equal(result.truncated, true);
  assert.equal(result.books.length, 1);
  assert.equal(result.books[0].id, 'good');
});
