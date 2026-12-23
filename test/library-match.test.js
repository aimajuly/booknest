import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalLibrary } from '../src/local-library.js';
import { createLibraryImporter } from '../src/library-import.js';
import { nameSimilarity } from '../src/library-match.js';
import { writeEpub } from '../src/convert-ebook.js';
import { startLibrary } from '../src/server.js';

async function fixture(t) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(path.join(temp, 'booknest-match-'));
  const dataDir = path.join(root, 'data'), folder = path.join(root, '待导入'), books = path.join(root, 'downloads');
  await mkdir(dataDir);
  await mkdir(folder);
  const jobs = [];
  const options = { dataDir, filePath: job => job.path, getJobs: () => jobs };
  let library; let importer;
  t.after(async () => {
    await importer?.close();
    assert.equal(path.dirname(await realpath(root)), temp);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return { dataDir, folder, books, jobs, options, root,
    async open(customJobs = jobs) {
      library = await createLocalLibrary({ ...options, getJobs: () => customJobs });
      importer = createLibraryImporter({ library, getDirectory: () => books });
      return { library, importer };
    } };
}

test('name similarity matches keyword containment and rejects sequels or unrelated books', () => {
  const matched = nameSimilarity(
    { title: '克苏鲁神话', filename: '克苏鲁神话(洛夫克拉夫特).epub', author: 'H.P.洛夫克拉夫特' },
    { title: '克苏鲁神话：图像小说（全四册）', author: 'H.P.洛夫克拉夫特' },
  );
  assert.equal(matched?.kind, 'contained');
  // 标点、大小写与全半角差异不影响同一书名
  assert.equal(nameSimilarity(
    { title: 'Walden', filename: 'Walden.txt', author: 'Henry David Thoreau' },
    { title: 'WALDEN', author: 'Henry David Thoreau' },
  )?.kind, 'exact');
  // 续作不能当成同一本
  assert.equal(nameSimilarity(
    { title: '三体', filename: '三体.epub', author: '刘慈欣' },
    { title: '三体前传', author: '刘慈欣' },
  ), null);
  // 无关书名不匹配；短书名作者明显不同也不当同一本
  assert.equal(nameSimilarity(
    { title: '活着', filename: '活着.epub', author: '余华' },
    { title: '许三观卖血记', author: '余华' },
  ), null);
  assert.equal(nameSimilarity(
    { title: '活着', filename: '活着.epub', author: '余华' },
    { title: '活着', author: '乙' },
  ), null);
});

test('owned / known / findExisting treat near-identical names as already in library, respecting format filter', async t => {
  const { folder, open } = await fixture(t);
  const file = path.join(folder, '深空彼岸.txt');
  await writeFile(file, '书名：深空彼岸\n作者：甲\n正文');
  const { library, importer } = await open();
  assert.equal((await importer.start([file], 'link')).added, 1);
  const { items } = await library.list();
  const original = items[0];

  const sameBook = { url: 'https://site.example/book/999/other-edition', title: '深空彼岸（精校版）', author: '甲', format: 'TXT' };
  const ownedAny = await library.owned([sameBook], { anyFormat: true });
  assert.equal(ownedAny.get(sameBook.url)?.matchedBy, 'name');
  assert.equal(ownedAny.get(sameBook.url)?.matchedTitle, '深空彼岸');
  assert.equal(ownedAny.get(sameBook.url)?.file, await realpath(file));
  const known = await library.known([sameBook]);
  assert.deepEqual(known, [{ url: sameBook.url, format: 'TXT' }]);
  assert.equal((await library.findExisting([sameBook])).get(sameBook.url).file, await realpath(file));

  // 仅同格式算已有：书库只有 TXT，PDF 版本不算已有
  const otherFormat = { ...sameBook, format: 'PDF' };
  assert.equal((await library.owned([otherFormat], { anyFormat: false })).size, 0);
  assert.deepEqual(await library.known([otherFormat]), []);
  // 原始条目未被更改
  assert.equal((await library.list()).items[0].id, original.id);
});

test('re-importing a moved local file relinks the existing library entry instead of adding a duplicate', async t => {
  const { folder, books, open } = await fixture(t);
  const oldFile = path.join(folder, '旧名.txt');
  await writeFile(oldFile, '书名：旧名\n作者：甲\n一份会移动的文件');
  const { library, importer } = await open();
  assert.equal((await importer.start([oldFile], 'link')).added, 1);
  const before = (await library.list()).items[0];
  const movedFile = path.join(folder, '旧名（作者精校版）.txt');
  await rename(oldFile, movedFile);
  assert.equal((await library.list()).items[0].availability, 'missing');

  const result = await importer.start([movedFile], 'copy');
  assert.equal(result.added, 0);
  assert.equal(result.relinked, 1);
  const { items, total } = await library.list();
  assert.equal(total, 1);
  assert.equal(items[0].id, before.id, '重新关联应保留原书库记录（进度、标签与下载历史）');
  assert.equal(items[0].availability, 'available');
  assert.equal(items[0].filename, '旧名（作者精校版）.txt');
  const resolved = (await library.resolve(before.id))?.file;
  assert.ok(resolved?.startsWith(await realpath(books)));
});

test('re-importing a moved download by name relinks it, keeps job history and does not resurrect it', async t => {
  const { dataDir, folder, books, open } = await fixture(t);
  const missingPath = path.join(dataDir, 'moved-away', '十日终焉(24年番茄年度巅峰榜TOP1)-2024.epub');
  const download = {
    id: randomUUID(), title: '十日终焉(24年番茄年度巅峰榜TOP1;2024 年度推荐)', author: '杀虫队队员',
    year: '2024', language: 'chinese', filename: path.basename(missingPath), format: 'EPUB', file: missingPath,
    jobs: ['job-ten'], editions: [], completedAt: '2026-12-01T00:00:00.000Z',
  };
  const localFile = path.join(dataDir, 'existing.txt');
  await writeFile(localFile, '书名：另一本书\n作者：乙\n正文');
  const local = {
    id: randomUUID(), title: '另一本书', author: '乙', year: '', language: 'zh', filename: 'existing.txt', format: 'TXT',
    file: localFile, digest: 'a'.repeat(64), source: 'local', mode: 'link', jobs: [], editions: [], completedAt: '2026-12-02T00:00:00.000Z', addedAt: '2026-12-02T00:00:00.000Z',
  };
  await writeFile(path.join(dataDir, 'local-library.json'), JSON.stringify({ version: 1, entries: [download, local] }));
  const completedJob = { id: 'job-ten', status: 'completed', filename: path.basename(missingPath), path: missingPath,
    finishedAt: '2026-12-01T00:00:00.000Z', book: { url: 'https://site.example/book/123/x', title: download.title, author: download.author, format: 'EPUB' } };
  const { library, importer } = await open([completedJob]);
  let { items } = await library.list({ query: '十日终焉' });
  assert.equal(items.length, 1);

  const incoming = path.join(folder, '十日终焉.epub');
  await writeEpub(incoming, [{ text: '第一章 正文' }], { title: '十日终焉', author: '杀虫队队员', language: 'chinese' });
  const result = await importer.start([incoming], 'copy');
  assert.equal(result.added, 0);
  assert.equal(result.relinked, 1);
  ({ items } = await library.list({ query: '十日终焉' }));
  assert.equal(items.length, 1);
  assert.equal(items[0].id, download.id, '保留原下载记录编号与历史');
  assert.equal(items[0].availability, 'available');
  const resolved = (await library.resolve(download.id))?.file;
  assert.ok(resolved?.startsWith(await realpath(books)));
  assert.ok(resolved?.includes('本地导入'));
  const stored = JSON.parse(await readFile(path.join(dataDir, 'local-library.json'), 'utf8'));
  const entry = stored.entries.find(item => item.id === download.id);
  assert.deepEqual(entry.jobs, ['job-ten']);
  assert.equal(entry.source, undefined, '下载来源不应被改成导入来源');
  // 同步仍然认得这个下载任务，不会再生成一条新记录
  assert.equal(await library.sync([completedJob]), false);
  assert.equal((await library.list()).total, 2);
});

test('startup merges historical moved duplicates: missing download entries fold into available copies', async t => {
  const { dataDir, open } = await fixture(t);
  const availableFile = path.join(dataDir, '十日终焉.epub');
  await writeEpub(availableFile, [{ text: '正文' }], { title: '十日终焉', author: '杀虫队队员', language: 'chinese' });
  const local = {
    id: randomUUID(), title: '十日终焉', author: '杀虫队队员', year: '', language: 'zh', filename: '十日终焉.epub', format: 'EPUB',
    file: availableFile, digest: 'b'.repeat(64), source: 'local', mode: 'copy', jobs: [], editions: [],
    completedAt: '2026-12-02T00:00:00.000Z', addedAt: '2026-12-02T00:00:00.000Z',
  };
  const missingDownload = {
    id: randomUUID(), title: '十日终焉(24年番茄年度巅峰榜TOP1)', author: '杀虫队队员', year: '2024', language: 'chinese',
    filename: '十日终焉(24年番茄年度巅峰榜TOP1)-2024.epub', format: 'EPUB', file: path.join(dataDir, 'gone', '十日终焉-2024.epub'),
    jobs: ['job-1'], editions: [{ key: 'https://site.example/book/1/x', format: 'EPUB' }], completedAt: '2026-12-01T00:00:00.000Z',
  };
  const unrelatedMissing = {
    id: randomUUID(), title: '没有任何副本的旧书', author: '丙', year: '', language: 'zh', filename: '旧书.txt', format: 'TXT',
    file: path.join(dataDir, 'gone', '旧书.txt'), jobs: [], editions: [], completedAt: '2026-12-01T00:00:00.000Z',
  };
  await writeFile(path.join(dataDir, 'local-library.json'), JSON.stringify({ version: 1, entries: [local, missingDownload, unrelatedMissing] }));
  const { library } = await open();
  const { items } = await library.list();
  assert.equal(items.length, 2, '重复的下载记录与可用的导入记录应合并为一条，其他缺失记录保留');
  const merged = items.find(item => item.title === '十日终焉');
  assert.equal(merged.id, local.id);
  assert.equal(merged.availability, 'available');
  const stored = JSON.parse(await readFile(path.join(dataDir, 'local-library.json'), 'utf8'));
  assert.equal(stored.entries.length, 2);
  const kept = stored.entries.find(item => item.id === local.id);
  assert.deepEqual(kept.jobs, ['job-1'], '下载历史应并入保留的记录，防止重新下载任务复活出重复项');
  assert.equal(stored.entries.some(item => item.id === missingDownload.id), false);
  assert.ok(stored.entries.some(item => item.id === unrelatedMissing.id));
});

test('themed booklist marks name-overlap entries as owned, skips by default and allows explicit force re-download', async t => {
  const temp = await realpath(tmpdir());
  const dataDir = await mkdtemp(path.join(temp, 'booknest-force-'));
  let service;
  t.after(async () => {
    await service?.close().catch(() => {});
    assert.equal(path.dirname(await realpath(dataDir)), temp);
    await rm(dataDir, { recursive: true, force: true });
  });
  const file = path.join(dataDir, 'Walden.txt');
  await writeFile(file, 'Walden 正文');
  await writeFile(path.join(dataDir, 'local-library.json'), JSON.stringify({ version: 1, entries: [{
    id: randomUUID(), title: 'Walden', author: 'Henry David Thoreau', year: '1854', language: 'english',
    filename: 'Walden.txt', format: 'TXT', file, completedAt: '2026-01-01T00:00:00.000Z', jobs: [], editions: [],
  }] }));
  service = await startLibrary({ demo: true, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const post = async (route, input) => {
    const response = await fetch(new URL(route, service.origin), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' }, body: JSON.stringify(input),
    });
    return { status: response.status, ...await response.json() };
  };
  const search = await post('/api/booklists/search', { query: '科学', refresh: true });
  const url = search.booklists[0].url;
  const opened = await post('/api/booklists/books', { url });
  const walden = opened.books.find(book => book.title === 'Walden');
  assert.equal(walden.owned, true, '书库 TXT 版 Walden 与演示书单 EPUB 版名称重合，应视为已入库');
  assert.equal(walden.ownedBy, 'name');
  assert.equal(walden.ownedTitle, 'Walden');
  assert.equal(opened.books.filter(book => book.title === 'Walden').every(book => book.owned && book.ownedBy === 'name'), true);

  const strict = await post('/api/booklists/books', { url, sameFormatOnly: true });
  assert.equal(strict.books.find(book => book.title === 'Walden').owned, false, '仅同格式时 TXT 不能让 EPUB 算已有');

  const skipped = await post('/api/booklists/download', { url, ids: [walden.id] });
  assert.equal(skipped.added, 0);
  assert.equal(skipped.skippedLibrary, 1);
  assert.equal(skipped.skippedByName, 1);
  assert.match(skipped.message, /已全部在书库中/);

  const forced = await post('/api/booklists/download', { url, ids: [walden.id], force: true });
  assert.equal(forced.added, 1);
  assert.equal(forced.forced, 1);
  assert.equal(forced.skippedLibrary, 0);
  const state = await (await fetch(new URL('/api/state', service.origin))).json();
  assert.ok(state.queue.jobs.some(job => job.book.url === walden.url && job.redownload === true));
});
