// 书库全文检索：按需解析 EPUB / TXT / FB2 正文并缓存到 dataDir/fulltext/<bookId>.json，
// 源文件大小或修改时间变化时自动重建；搜索只在内存中进行，不落盘查询词。
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './utils.js';
import { readBookForReader } from './reader-content.js';
import { stripChapterHtml } from './reading-assistant.js';

const BOOK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_QUERY = 80;
const MAX_HITS = 60;
const PER_BOOK_HITS = 4;
const SNIPPET_RADIUS = 42;
const MAX_BOOKS = 300;

export function normalizeFulltextQuery(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
}

export function findMatches(chapters, query, { perBook = PER_BOOK_HITS } = {}) {
  const needle = normalizeFulltextQuery(query).toLocaleLowerCase();
  if (!needle || !Array.isArray(chapters)) return [];
  const hits = [];
  for (let chapter = 0; chapter < chapters.length && hits.length < perBook; chapter++) {
    const text = chapters[chapter]?.text || '';
    if (!text) continue;
    const lower = text.toLocaleLowerCase();
    let from = 0;
    while (hits.length < perBook) {
      const index = lower.indexOf(needle, from);
      if (index < 0) break;
      const start = Math.max(0, index - SNIPPET_RADIUS);
      const end = Math.min(text.length, index + needle.length + SNIPPET_RADIUS);
      hits.push({
        chapter,
        chapterTitle: chapters[chapter]?.title || '',
        offset: index,
        end: index + needle.length,
        before: text.slice(start, index),
        match: text.slice(index, index + needle.length),
        after: text.slice(index + needle.length, end),
      });
      from = index + Math.max(1, needle.length);
    }
  }
  return hits;
}

export function createFulltextIndex({ dataDir, library, fetchBook = readBookForReader, concurrency = 2 } = {}) {
  const dir = path.join(dataDir, 'fulltext');
  const memory = new Map();
  const building = new Map();

  async function buildBook(entry) {
    const source = await library.readerSource(entry.id);
    if (!source) return null;
    const stamp = `${source.path}:${source.bytes}:${source.mtime || ''}`;
    const cached = memory.get(entry.id);
    if (cached && cached.stamp === stamp) return cached;
    if (building.has(entry.id)) return building.get(entry.id);
    const task = (async () => {
      try {
        const saved = JSON.parse(await readFile(path.join(dir, `${entry.id}.json`), 'utf8'));
        if (saved?.version === 1 && saved.stamp === stamp && Array.isArray(saved.chapters)) {
          const record = { stamp, chapters: saved.chapters };
          memory.set(entry.id, record);
          return record;
        }
      } catch { /* 缓存不存在或损坏时重建 */ }
      let book;
      try { book = await fetchBook(source, {}); } catch { return null; }
      if (book?.kind !== 'chapters' || !Array.isArray(book.chapters)) return null;
      const chapters = book.chapters.map(chapter => ({
        title: String(chapter?.title || '').slice(0, 200),
        text: stripChapterHtml(chapter?.html),
      }));
      const record = { stamp, chapters };
      memory.set(entry.id, record);
      try {
        await mkdir(dir, { recursive: true });
        await atomicJson(path.join(dir, `${entry.id}.json`), {
          version: 1, bookId: entry.id, stamp, updatedAt: new Date().toISOString(), chapters,
        });
      } catch { /* 缓存写入失败不影响本次搜索 */ }
      return record;
    })().finally(() => { building.delete(entry.id); });
    building.set(entry.id, task);
    return task;
  }

  async function search(queryInput, { limit = MAX_HITS, signal } = {}) {
    const query = normalizeFulltextQuery(queryInput);
    if (!query) throw new Error('请输入要搜索的内容');
    const cap = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || MAX_HITS));
    const candidates = (await library.fulltextCandidates()).slice(0, MAX_BOOKS);
    const hits = [];
    const books = [];
    let scanned = 0;
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        if (signal?.aborted) return;
        const index = cursor++;
        if (index >= candidates.length) return;
        const entry = candidates[index];
        scanned++;
        let record = null;
        try { record = await buildBook(entry); } catch { record = null; }
        if (!record || signal?.aborted) continue;
        const found = findMatches(record.chapters, query, { perBook: PER_BOOK_HITS });
        if (!found.length) continue;
        books.push({ id: entry.id, title: entry.title, author: entry.author, format: entry.format, count: found.length });
        for (const hit of found) {
          if (hits.length >= cap) break;
          hits.push({
            bookId: entry.id, bookTitle: entry.title, bookAuthor: entry.author, format: entry.format, ...hit,
          });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, worker));
    const order = new Map(candidates.map((entry, index) => [entry.id, index]));
    hits.sort((a, b) => (order.get(a.bookId) ?? 0) - (order.get(b.bookId) ?? 0) || a.chapter - b.chapter || a.offset - b.offset);
    books.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, 'zh-CN'));
    return { query, total: hits.length, truncated: hits.length >= cap, scanned, hits, books };
  }

  function clear() {
    memory.clear();
  }

  return { search, clear };
}

export function isSearchableFormat(format) {
  return ['EPUB', 'TXT', 'FB2', 'DEMO'].includes(String(format || '').toUpperCase());
}
