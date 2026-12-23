import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { createBackupService } from '../src/backup.js';
import { createReaderStore } from '../src/reader-state.js';
import { createReadingStats } from '../src/reading-stats.js';
import { createLibraryShelves } from '../src/library-shelves.js';
import { createLibraryWatch } from '../src/library-watch.js';
import { createLocalLibrary } from '../src/local-library.js';

const pdf = '%PDF-1.7\n演示用书页\n%%EOF\n';

async function listZip(buffer) {
  const zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, autoClose: false });
  const names = [];
  for await (const entry of zip.eachEntry()) names.push(entry.fileName);
  try { zip.close(); } catch { /* ignore */ }
  return names.sort();
}

async function readZipJson(buffer, name) {
  const zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, autoClose: false });
  let found = null;
  for await (const entry of zip.eachEntry()) {
    if (entry.fileName !== name) continue;
    const stream = await zip.openReadStreamPromise(entry);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    found = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    break;
  }
  try { zip.close(); } catch { /* ignore */ }
  return found;
}

async function makeZip(entries) {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const [name, value] of entries) zip.addBuffer(Buffer.from(value), name);
    const chunks = [];
    zip.outputStream.on('data', chunk => chunks.push(chunk));
    zip.outputStream.on('error', reject);
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.end();
  });
}

async function makeFixture(t, label) {
  const root = await realpath(os.tmpdir());
  const dir = await mkdtemp(path.join(root, `booknest-backup-${label}-`));
  const readerStore = await createReaderStore({ dataDir: dir });
  const readingStats = await createReadingStats({ dataDir: dir });
  const libraryShelves = await createLibraryShelves({ dataDir: dir });
  const watchDir = path.join(dir, 'watched');
  await mkdir(watchDir, { recursive: true });
  const libraryWatch = await createLibraryWatch({
    dataDir: dir, demo: false,
    importer: { isWorking: () => false, start: async () => ({ added: 0, duplicate: 0, failed: 0 }) },
  });
  t.after(async () => {
    libraryWatch.close();
    assert.equal(path.dirname(await realpath(dir)), root);
    // 关闭监听后再清理；Windows 上文件句柄/索引器偶尔短暂占用目录，重试几次避免 ENOTEMPTY 假失败。
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const jobs = [];
  const library = await createLocalLibrary({ dataDir: dir, demo: false, getJobs: () => jobs, filePath: job => job.path });
  const backup = createBackupService({
    dataDir: dir, version: '1.1.18', appId: 'booknest-local-library',
    readerStore, readingStats, libraryShelves, libraryWatch, library,
    getDiagnostics: async () => ({ report: 'BookNest 诊断报告\n站点：正常', status: { demo: false, library: { total: 1 } } }),
  });
  return { dir, readerStore, readingStats, libraryShelves, libraryWatch, library, jobs, backup, watchDir };
}

test('backup export contains reading data, stats, shelves, watch folders and library index but no secrets', async t => {
  const source = await makeFixture(t, 'export');
  const bookFile = path.join(source.dir, 'saved.pdf');
  await writeFile(bookFile, pdf);
  source.jobs.push({
    id: 'job-1', status: 'completed', path: bookFile, filename: 'saved.pdf', finishedAt: '2026-12-01T00:00:00.000Z',
    book: { url: 'https://books.example/book/1', title: '备份测试书', author: '作者', year: '2024', format: 'PDF' },
  });
  await source.library.sync();
  const bookId = (await source.library.list()).items[0].id;
  await source.readerStore.save({
    bookId, progress: { chapter: 1, ratio: 0.25, percent: 0.3, offset: 12, anchor: '文本锚点' },
    status: 'reading', favorite: true, tags: ['哲学', '待读'],
    bookmarks: [{ id: 'bm-1', chapter: 1, ratio: 0.25, percent: 0.3, label: '第一章', excerpt: '摘录', offset: 12, anchor: '文本锚点' }],
    notes: [{ id: 'nt-1', chapter: 1, chapterTitle: '第一章', start: 2, end: 8, text: '划线内容', note: '想法', color: 'yellow' }],
  });
  await source.readingStats.add({ bookId, seconds: 300, pages: 6 });
  await source.libraryShelves.save({ name: '哲学书架', criteria: { reading: 'reading', tag: '哲学' } });
  await source.libraryWatch.add({ path: source.watchDir, mode: 'copy' });
  // 敏感文件与日志不应进入备份
  await writeFile(path.join(source.dir, 'account.json'), JSON.stringify({ email: 'secret@example.com' }));
  await writeFile(path.join(source.dir, 'ai-settings.json'), JSON.stringify({ sealedKey: 'secret' }));
  await mkdir(path.join(source.dir, 'logs'), { recursive: true });
  await writeFile(path.join(source.dir, 'logs', 'runtime.jsonl'), '{"event":"ready"}\n');

  const exported = await source.backup.buildBackup();
  assert.match(exported.filename, /^booknest-backup-\d{4}-\d{2}-\d{2}\.zip$/);
  const names = await listZip(exported.buffer);
  assert.deepEqual(names, [
    'data/library-shelves.json', 'data/library-watch.json', 'data/local-library.json',
    'data/reader-state.json', 'data/reading-stats.json', 'manifest.json',
  ]);
  assert.ok(!names.some(name => /account|ai-settings|logs|webdav/.test(name)), '备份不应包含账号、凭据与日志');
  const manifest = await readZipJson(exported.buffer, 'manifest.json');
  assert.equal(manifest.format, 'booknest-backup');
  assert.equal(manifest.version, 1);
  assert.equal(manifest.appVersion, '1.1.18');
  assert.equal(manifest.files.length, 5);
  assert.ok(manifest.excluded.some(item => item.includes('账号')));
  const reader = await readZipJson(exported.buffer, 'data/reader-state.json');
  assert.equal(reader.books[bookId].notes[0].note, '想法');
  assert.equal(reader.books[bookId].tags.includes('哲学'), true);
  const library = await readZipJson(exported.buffer, 'data/local-library.json');
  assert.equal(library.entries.length, 1);
});

test('restore merges into an empty profile and merges again without duplicating or inflating stats', async t => {
  const source = await makeFixture(t, 'src');
  const target = await makeFixture(t, 'dst');
  const bookFile = path.join(source.dir, 'saved.pdf');
  await writeFile(bookFile, pdf);
  source.jobs.push({
    id: 'job-1', status: 'completed', path: bookFile, filename: 'saved.pdf', finishedAt: '2026-12-01T00:00:00.000Z',
    book: { url: 'https://books.example/book/1', title: '备份测试书', author: '作者', year: '2024', format: 'PDF' },
  });
  await source.library.sync();
  const bookId = (await source.library.list()).items[0].id;
  await source.readerStore.save({
    bookId, progress: { chapter: 0, ratio: 0.5, percent: 0.2 },
    status: 'reading', favorite: true, tags: ['哲学'],
    notes: [{ id: 'nt-1', chapter: 0, start: 0, end: 4, text: '划线', note: '想法', color: 'yellow' }],
  });
  await source.readingStats.add({ bookId, seconds: 240, pages: 5 });
  await source.libraryShelves.save({ name: '哲学书架', criteria: { tag: '哲学' } });
  await source.libraryWatch.add({ path: source.watchDir, mode: 'copy' });
  const exported = await source.backup.buildBackup();

  const merged = await target.backup.restoreStream(Readable.from(exported.buffer), { mode: 'merge' });
  assert.equal(merged.ok, true);
  assert.equal(merged.mode, 'merge');
  assert.equal(merged.files.length, 5);
  const snapshot = target.readerStore.snapshot(bookId);
  assert.equal(snapshot.book.progress.ratio, 0.5);
  assert.equal(snapshot.book.favorite, true);
  assert.deepEqual(snapshot.book.tags, ['哲学']);
  assert.equal(snapshot.book.notes[0].note, '想法');
  assert.equal(snapshot.book.status, 'reading');
  assert.equal(target.readingStats.summary({ days: 7 }).today.seconds, 240);
  assert.deepEqual(target.libraryShelves.snapshot().shelves.map(shelf => shelf.name), ['哲学书架']);
  assert.equal(target.libraryWatch.snapshot().folders[0].path, source.watchDir);
  assert.equal((await target.library.list()).total, 1);

  // 再次合并同一份备份：数据不变、统计不翻倍
  const again = await target.backup.restoreStream(Readable.from(exported.buffer), { mode: 'merge' });
  assert.equal(again.ok, true);
  assert.equal(target.readingStats.summary({ days: 7 }).today.seconds, 240, '重复恢复不应累加统计');
  assert.equal((await target.library.list()).total, 1, '重复恢复不应重复添加书库记录');
  assert.equal(target.libraryShelves.snapshot().shelves.length, 1);
  assert.equal(target.libraryWatch.snapshot().folders.length, 1);
  assert.equal(target.readerStore.snapshot(bookId).book.notes.length, 1);

  // 本地新增笔记后再合并：保留本地并集
  await target.readerStore.save({ bookId, notes: [
    { id: 'nt-1', chapter: 0, start: 0, end: 4, text: '划线', note: '想法', color: 'yellow' },
    { id: 'nt-2', chapter: 0, start: 5, end: 9, text: '本地', note: '本地笔记', color: 'blue' },
  ] });
  await target.backup.restoreStream(Readable.from(exported.buffer), { mode: 'merge' });
  assert.equal(target.readerStore.snapshot(bookId).book.notes.length, 2);
});

test('restore replace overwrites existing data and reports counts', async t => {
  const source = await makeFixture(t, 'src2');
  const target = await makeFixture(t, 'dst2');
  await source.libraryShelves.save({ name: '来源书架', criteria: { favorite: true } });
  const exported = await source.backup.buildBackup();
  await target.libraryShelves.save({ name: '本地书架', criteria: { reading: 'done' } });
  const replaced = await target.backup.restoreStream(Readable.from(exported.buffer), { mode: 'replace' });
  assert.equal(replaced.ok, true);
  assert.equal(replaced.mode, 'replace');
  assert.deepEqual(target.libraryShelves.snapshot().shelves.map(shelf => shelf.name), ['来源书架']);
  assert.equal(replaced.result.shelves.replaced, true);
  assert.equal(replaced.result.library.replaced, true);
});

test('restore rejects invalid, incomplete and tampered backups', async t => {
  const target = await makeFixture(t, 'bad');
  await assert.rejects(() => target.backup.restoreStream(Readable.from(Buffer.from('not a zip')), {}));
  await assert.rejects(() => target.backup.restoreStream(Readable.from(Buffer.alloc(0)), {}), /备份文件为空/);

  const manifest = {
    format: 'booknest-backup', version: 1, createdAt: new Date().toISOString(),
    files: [{ name: 'data/reader-state.json', sha256: '0'.repeat(64) }],
  };
  const tampered = await makeZip([
    ['manifest.json', JSON.stringify(manifest)],
    ['data/reader-state.json', JSON.stringify({ version: 1, books: {} })],
  ]);
  await assert.rejects(() => target.backup.restoreStream(Readable.from(tampered), {}), /校验失败/);

  const wrongFormat = await makeZip([['manifest.json', JSON.stringify({ format: 'other', version: 1 })]]);
  await assert.rejects(() => target.backup.restoreStream(Readable.from(wrongFormat), {}), /不是有效的 BookNest 备份文件/);

  const missing = await makeZip([['manifest.json', JSON.stringify({
    format: 'booknest-backup', version: 1, files: [{ name: 'data/reader-state.json', sha256: createHash('sha256').update('{}').digest('hex') }],
  })]]);
  await assert.rejects(() => target.backup.restoreStream(Readable.from(missing), {}), /备份文件不完整/);
});

test('diagnostics package includes environment, status, report and log tail without secrets', async t => {
  const fixture = await makeFixture(t, 'diag');
  await mkdir(path.join(fixture.dir, 'logs'), { recursive: true });
  await writeFile(path.join(fixture.dir, 'logs', 'runtime.jsonl'), Array.from({ length: 400 }, (_, i) => JSON.stringify({ event: 'tick', i })).join('\n'));
  const bundle = await fixture.backup.buildDiagnostics();
  assert.match(bundle.filename, /^booknest-diagnostics-\d{4}-\d{2}-\d{2}\.zip$/);
  const names = await listZip(bundle.buffer);
  assert.deepEqual(names, ['diagnostics-report.txt', 'environment.json', 'logs/runtime.jsonl', 'status.json']);
  const environment = await readZipJson(bundle.buffer, 'environment.json');
  assert.equal(environment.app, 'booknest-local-library');
  assert.equal(environment.appVersion, '1.1.18');
  assert.equal(environment.platform, process.platform);
  assert.equal(environment.node, process.version);
  const status = await readZipJson(bundle.buffer, 'status.json');
  assert.equal(status.demo, false);
  assert.equal(status.library.total, 1);
  const zip = await yauzl.fromBufferPromise(bundle.buffer, { lazyEntries: true, autoClose: false });
  let report = '';
  for await (const entry of zip.eachEntry()) {
    if (entry.fileName !== 'diagnostics-report.txt') continue;
    const stream = await zip.openReadStreamPromise(entry);
    for await (const chunk of stream) report += chunk.toString('utf8');
  }
  try { zip.close(); } catch { /* ignore */ }
  assert.match(report, /BookNest 诊断报告/);
});
