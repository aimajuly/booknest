import test from 'node:test';
import assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import yazl from 'yazl';
import { decodeText, readBookForReader, readerAsset, splitTextChapters } from '../src/reader-content.js';
import { createReaderStore, READER_DEFAULTS } from '../src/reader-state.js';

async function makeEpub(destination, { chapters, nav = null, title = '测试之书', author = '测试作者' } = {}) {
  const zip = new yazl.ZipFile();
  const add = (name, content, compress = true) => zip.addBuffer(Buffer.from(content), name, { compress, forceDosTimestamp: true });
  const items = chapters.map((chapter, index) => `<item id="c${index + 1}" href="${chapter.name}" media-type="application/xhtml+xml"/>`).join('');
  const spine = chapters.map((_, index) => `<itemref idref="c${index + 1}"/>`).join('');
  add('mimetype', 'application/epub+zip', false);
  add('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  add('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:reader-test</dc:identifier><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>zh</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="img" href="cover.jpg" media-type="image/jpeg"/>${items}</manifest><spine>${spine}</spine></package>`);
  if (nav) add('OEBPS/nav.xhtml', nav);
  add('OEBPS/cover.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]), false);
  for (const chapter of chapters) add(`OEBPS/${chapter.name}`, chapter.html);
  zip.end();
  await new Promise((resolve, reject) => {
    const stream = zip.outputStream.pipe(createWriteStream(destination));
    stream.on('finish', resolve);
    stream.on('error', reject);
  });
}

const sampleChapters = [
  { name: 'ch1.xhtml', html: '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head><body><h1>第一章 起点</h1><p>这是第一段正文。</p><p>第二段。</p><img src="cover.jpg" alt="插图"/></body></html>' },
  { name: 'ch2.xhtml', html: '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章</title></head><body><h1>第二章 转折</h1><p>第二章内容。</p><h2 id="sec2">小节二</h2><p>小节内容。</p></body></html>' },
];

const sampleNav = '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">第一章 起点</a></li><li><a href="ch2.xhtml#sec2">第二章 转折</a></li></ol></nav></body></html>';

test('splitTextChapters detects common Chinese headings and preserves paragraphs', () => {
  const chapters = splitTextChapters('序言\n这是开头。\n\n第一章 起点\n内容一\n内容二\n\n第二章 终章\n结尾。', '测试书');
  assert.deepEqual(chapters.map(chapter => chapter.title), ['序言', '第一章 起点', '第二章 终章']);
  assert.match(chapters[1].text, /内容一/);
  const long = splitTextChapters(Array.from({ length: 90 }, (_, i) => `段落 ${i} `.repeat(30)).join('\n\n'), '长文');
  assert.ok(long.length > 1, '长文本应按段落切分');
  assert.match(long[0].title, /长文（1\//);
});

test('decodeText handles UTF-8 BOM and GB18030 fallback', () => {
  assert.equal(decodeText(Buffer.from([0xef, 0xbb, 0xbf, 0xe4, 0xb8, 0xad])), '中');
  assert.equal(decodeText(Buffer.from('中文正文', 'utf8')), '中文正文');
  const gb = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
  assert.equal(decodeText(gb), '中文');
});

test('readBookForReader extracts EPUB chapters, TOC anchors and inline images', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-reader-epub-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'book.epub');
  await makeEpub(file, { chapters: sampleChapters, nav: sampleNav });
  const book = await readBookForReader({ id: 'epub-1', title: '测试之书', author: '测试作者', language: 'zh', format: 'EPUB', filename: 'book.epub', bytes: 1024, path: file }, {});
  assert.equal(book.kind, 'chapters');
  assert.equal(book.format, 'EPUB');
  assert.equal(book.chapters.length, 2);
  assert.equal(book.chapters[0].title, '第一章 起点');
  const imageSource = book.chapters[0].html.match(/<img src="([^"]+)"/)[1];
  assert.match(imageSource, /^\/api\/reader\/asset\/epub-1\/epub-[a-f0-9]{24}\.jpg$/);
  const imageName = decodeURIComponent(imageSource.split('/').pop());
  const image = readerAsset('epub-1', imageName);
  assert.equal(image.mime, 'image/jpeg');
  assert.equal(image.data.subarray(0, 3).toString('hex'), 'ffd8ff');
  assert.equal(readerAsset('epub-1', '../bad'), null);
  assert.match(book.chapters[1].html, /<h2 id="epub-/);
  assert.equal(book.toc.length, 2);
  assert.deepEqual(book.toc.map(entry => entry.chapter), [0, 1]);
  const anchor = book.chapters[1].html.match(/<h2 id="([^"]+)"/)[1];
  assert.equal(book.toc[1].anchor, anchor);
});

test('readBookForReader splits TXT and reports unsupported formats', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-reader-txt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'book.txt');
  await writeFile(file, '第一章 开始\n第一段。\n\n第二段。\n\n第二章 继续\n内容。', 'utf8');
  const book = await readBookForReader({ id: 'txt-1', title: '文本之书', author: '', language: 'zh', format: 'TXT', filename: 'book.txt', bytes: 100, path: file }, {});
  assert.equal(book.kind, 'chapters');
  assert.equal(book.chapters.length, 2);
  assert.equal(book.toc[0].title, '第一章 开始');
  assert.match(book.chapters[0].html, /<p>第一段。<\/p>/);
  const pdf = await readBookForReader({ id: 'pdf-1', title: '论文', author: '', language: '', format: 'PDF', filename: 'paper.pdf', bytes: 100, path: file }, {});
  assert.equal(pdf.kind, 'pdf');
  assert.equal(pdf.fileUrl, '/api/library/files/pdf-1?inline=1');
  await assert.rejects(() => readBookForReader({ id: 'mobi-1', title: '旧书', author: '', language: '', format: 'MOBI', filename: 'old.mobi', bytes: 100, path: file }, {}), /暂不支持应用内阅读/);
});

test('reader store persists sanitized settings, progress and bookmarks per book', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-reader-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await createReaderStore({ dataDir: dir });
  assert.deepEqual(store.snapshot('').settings, { ...READER_DEFAULTS });
  const saved = await store.save({
    settings: { theme: 'sepia', fontSize: 999, fontFamily: 'kai', lineHeight: 2.1, textIndent: 4 },
    bookId: 'book-1',
    progress: { chapter: 4, ratio: 0.52, percent: 0.31 },
    bookmarks: [
      { id: 'bm-1', chapter: 4, ratio: 0.52, percent: 0.31, label: '第二章', excerpt: '一段摘要', createdAt: '2026-12-22T03:00:00.000Z' },
      { id: 'bad id', chapter: 0, ratio: 0 },
      { id: 'bm-2', chapter: -3, ratio: 9, percent: 2, label: 'x'.repeat(400) },
    ],
  });
  assert.equal(saved.settings.theme, 'sepia');
  assert.equal(saved.settings.fontSize, 30);
  assert.equal(saved.settings.fontFamily, 'kai');
  assert.equal(saved.settings.lineHeight, 2.1);
  assert.equal(saved.settings.textIndent, 4);
  assert.equal(saved.book.progress.chapter, 4);
  assert.equal(saved.book.bookmarks.length, 2);
  assert.equal(saved.book.bookmarks[1].chapter, 0);
  assert.equal(saved.book.bookmarks[1].ratio, 1);
  assert.equal(saved.book.bookmarks[1].label.length, 160);
  const reloaded = await createReaderStore({ dataDir: dir });
  const snapshot = reloaded.snapshot('book-1');
  assert.equal(snapshot.settings.theme, 'sepia');
  assert.equal(snapshot.settings.textIndent, 4);
  const invalidIndent = await reloaded.save({ settings: { textIndent: 3 } });
  assert.equal(invalidIndent.settings.textIndent, 4, '非法首行缩进应沿用之前的有效值');
  const savedDefault = await reloaded.save({ settings: { ...snapshot.settings, textIndent: 0 } });
  assert.equal(savedDefault.settings.textIndent, 0);
  assert.equal(snapshot.book.progress.ratio, 0.52);
  assert.equal(snapshot.book.bookmarks[0].excerpt, '一段摘要');
  assert.equal(reloaded.snapshot('other').book, null);
  await assert.rejects(() => reloaded.save({ bookId: '../escape', progress: { chapter: 0 } }), /书籍编号无效/);
  const onDisk = JSON.parse(await readFile(path.join(dir, 'reader-state.json'), 'utf8'));
  assert.equal(onDisk.books['book-1'].bookmarks.length, 2);
});

test('reader store tracks reading status, favorites, notes and recent books', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-reader-notes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await createReaderStore({ dataDir: dir });
  // 没有阅读记录的书默认归为「未读」，且未收藏
  let summary = store.summary('book-a');
  assert.equal(summary.status, 'unread');
  assert.equal(summary.favorite, false);
  assert.equal(summary.hasProgress, false);
  // 旧版「想读」并入「未读」
  await store.save({ bookId: 'book-a', status: 'want' });
  assert.equal(store.summary('book-a').status, 'unread');
  assert.equal(store.summary('book-a').storedStatus, 'unread');
  assert.equal(store.recent().length, 0, '只有未读状态、未开始阅读的书不应出现在继续阅读');
  // 手动标记为未读后开始阅读：分类保持手动标签
  await store.save({ bookId: 'book-a', progress: { chapter: 1, ratio: 0.5, percent: 0.6 } });
  summary = store.summary('book-a');
  assert.equal(summary.status, 'unread');
  assert.equal(summary.hasProgress, true);
  assert.ok(summary.lastReadAt);
  assert.equal(store.recent({ limit: 5 })[0].bookId, 'book-a');
  await store.save({ bookId: 'book-b', progress: { chapter: 2, ratio: 0.1, percent: 0.2 } });
  assert.deepEqual(store.recent({ limit: 5 }).map(item => item.bookId), ['book-b', 'book-a']);
  // 收藏开关
  let savedFavorite = await store.save({ bookId: 'book-a', favorite: true });
  assert.equal(savedFavorite.book.favorite, true);
  assert.equal(store.summary('book-a').favorite, true);
  assert.ok(savedFavorite.book.favoriteUpdatedAt);

  const saved = await store.save({
    bookId: 'book-a',
    notes: [
      { id: 'nt-1', chapter: 0, start: 10, end: 20, text: '  选中   文字 ', note: ' 一段想法 ', color: 'green', ratio: 0.2, percent: 0.3 },
      { id: 'nt-2', chapter: 0, start: 20, end: 20, text: 'bad' },
      { id: 'nt-3', chapter: 1, start: 5, end: 12, text: 'x'.repeat(900), note: 'n'.repeat(2000), color: 'weird' },
      { id: 'bad id', chapter: 0, start: 1, end: 3, text: 'x' },
    ],
  });
  assert.equal(saved.book.notes.length, 2);
  assert.equal(saved.book.notes[0].color, 'green');
  assert.equal(saved.book.notes[0].text, '选中 文字');
  assert.equal(saved.book.notes[0].note, '一段想法');
  assert.equal(saved.book.notes[1].color, 'yellow');
  assert.equal(saved.book.notes[1].text.length, 600);
  assert.equal(saved.book.notes[1].note.length, 1000);
  assert.equal(saved.book.bookmarks.length, 0, '保存笔记不应影响书签');

  const reloaded = await createReaderStore({ dataDir: dir });
  const snapshot = reloaded.snapshot('book-a');
  assert.equal(snapshot.book.notes.length, 2);
  assert.equal(snapshot.book.status, 'unread');
  assert.equal(snapshot.book.favorite, true);
  assert.equal(snapshot.book.progress.chapter, 1);
  await reloaded.save({ bookId: 'book-a', status: 'done' });
  assert.equal(reloaded.summary('book-a').status, 'done');
  assert.equal(reloaded.summary('book-a').favorite, true, '修改阅读状态不影响收藏');
  await reloaded.save({ bookId: 'book-a', status: 'reading' });
  assert.equal(reloaded.summary('book-a').status, 'reading');
  await reloaded.save({ bookId: 'book-a', status: 'invalid-status' });
  assert.equal(reloaded.summary('book-a').status, 'unread', '清除或非法状态回到未读');
  await reloaded.save({ bookId: 'book-a', favorite: false });
  assert.equal(reloaded.summary('book-a').favorite, false);
});

test('mergeRemote merges reading states from two devices without losing notes or bookmarks', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'booknest-reader-merge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'a'), { recursive: true });
  await mkdir(path.join(root, 'b'), { recursive: true });
  const first = await createReaderStore({ dataDir: path.join(root, 'a') });
  const second = await createReaderStore({ dataDir: path.join(root, 'b') });
  await first.save({ bookId: 'book-a', progress: { chapter: 1, ratio: 0.2, percent: 0.3 } });
  await first.save({ bookId: 'book-a', bookmarks: [{ id: 'bm-1', chapter: 1, ratio: 0.2, percent: 0.3, label: '一', excerpt: 'a' }] });
  await first.save({ bookId: 'book-a', notes: [{ id: 'nt-1', chapter: 1, start: 1, end: 4, text: 'abc', note: 'from first', color: 'yellow' }] });
  await first.save({ bookId: 'book-a', favorite: true, status: 'reading' });

  const pulledBySecond = await second.mergeRemote(first.exportState());
  assert.equal(pulledBySecond.invalid, false);
  assert.equal(pulledBySecond.localChanged, true);
  const onSecond = second.snapshot('book-a');
  assert.equal(onSecond.book.progress.chapter, 1);
  assert.equal(onSecond.book.notes[0].note, 'from first');
  assert.equal(onSecond.book.favorite, true, 'favorites sync to the other device');
  assert.equal(onSecond.book.status, 'reading');

  await second.save({ bookId: 'book-a', notes: [{ id: 'nt-1', chapter: 1, start: 1, end: 4, text: 'abc', note: 'from second', color: 'pink', updatedAt: '2030-01-01T00:00:00.000Z' }] });
  await second.save({ bookId: 'book-a', bookmarks: [{ id: 'bm-2', chapter: 1, ratio: 0.5, percent: 0.6, label: '二', excerpt: 'b' }, { id: 'bm-1', chapter: 1, ratio: 0.2, percent: 0.3, label: '一', excerpt: 'a' }] });
  await first.save({ bookId: 'book-a', progress: { chapter: 3, ratio: 0.5, percent: 0.9 } });

  const merged = await first.mergeRemote(second.exportState());
  assert.equal(merged.localChanged, true);
  assert.equal(merged.remoteChanged, true);
  assert.equal(merged.counts.books, 1);
  assert.equal(merged.counts.bookmarks, 2);
  const after = first.snapshot('book-a');
  assert.equal(after.book.progress.chapter, 3, 'newer progress wins');
  assert.equal(after.book.bookmarks.length, 2, 'bookmarks are unioned');
  assert.equal(after.book.notes.length, 1);
  assert.equal(after.book.notes[0].note, 'from second', 'newer note revision wins');
  assert.equal(after.book.notes[0].color, 'pink');
  assert.equal(after.book.favorite, true);
  assert.equal(after.book.status, 'reading');

  // 另一台设备取消收藏且时间更晚 => 合并后收藏取较新状态
  await new Promise(resolve => setTimeout(resolve, 8));
  await second.save({ bookId: 'book-a', favorite: false });
  const unfavorited = await first.mergeRemote(second.exportState());
  assert.equal(unfavorited.localChanged, true);
  assert.equal(first.summary('book-a').favorite, false, 'newer favorite change wins');

  const invalid = await first.mergeRemote({ version: 2, books: {} });
  assert.equal(invalid.invalid, true);
  // 再次合并相同远端内容时本地与远端都不需要变化
  const payloadFromSecond = await second.mergeRemote(first.exportState());
  const stable = await first.mergeRemote(payloadFromSecond.payload);
  assert.equal(stable.localChanged, false);
  assert.equal(stable.remoteChanged, false);
});


test('reader store tags support batch add/remove/replace and merge by newer timestamp', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-reader-tags-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await createReaderStore({ dataDir: dir });
  const added = await store.updateTags({ ids: ['book-a', 'book-b'], add: ['哲学', '待读', '哲学', '  '] });
  assert.equal(added.updated, 2);
  assert.deepEqual(store.summary('book-a').tags, ['哲学', '待读']);
  assert.deepEqual(store.summary('book-b').tags, ['哲学', '待读']);
  await store.updateTags({ ids: ['book-a'], remove: ['待读'] });
  assert.deepEqual(store.summary('book-a').tags, ['哲学']);
  await store.updateTags({ ids: ['book-a'], tags: ['科幻', '科幻', ' 历史 '] });
  assert.deepEqual(store.summary('book-a').tags, ['科幻', '历史']);
  await assert.rejects(store.updateTags({ ids: [], add: ['x'] }), /1–200/);
  await assert.rejects(store.updateTags({ ids: ['book-a'] }), /请填写/);
  // 合并：较新的标签数组覆盖旧值（包含清空）
  const second = await createReaderStore({ dataDir: path.join(dir, 'other') });
  await second.mergeRemote(store.exportState());
  assert.deepEqual(second.summary('book-a').tags, ['科幻', '历史']);
  await new Promise(resolve => setTimeout(resolve, 8));
  await second.updateTags({ ids: ['book-a'], tags: [] });
  const merged = await store.mergeRemote(second.exportState());
  assert.equal(merged.localChanged, true);
  assert.deepEqual(store.summary('book-a').tags, [], 'newer empty tags should clear');
});

test('reader store keeps text anchors for progress and bookmarks', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-reader-anchor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await createReaderStore({ dataDir: dir });
  const saved = await store.save({
    bookId: 'book-a',
    progress: { chapter: 1, ratio: 0.4, percent: 0.5, offset: 1234, anchor: '这一段是文本锚点' },
    bookmarks: [{ id: 'bm-a', chapter: 1, ratio: 0.4, percent: 0.5, offset: 1234, anchor: '这一段是文本锚点', label: '第二章', excerpt: '摘录' }],
  });
  assert.equal(saved.book.progress.offset, 1234);
  assert.equal(saved.book.progress.anchor, '这一段是文本锚点');
  assert.equal(saved.book.bookmarks[0].offset, 1234);
  assert.equal(saved.book.bookmarks[0].anchor, '这一段是文本锚点');
  const reloaded = await createReaderStore({ dataDir: dir });
  assert.equal(reloaded.snapshot('book-a').book.progress.offset, 1234);
  assert.equal(reloaded.snapshot('book-a').book.bookmarks[0].anchor, '这一段是文本锚点');
  // 非法锚点被丢弃/清理，旧数据没有锚点仍可读取
  const sanitized = await reloaded.save({ bookId: 'book-a', progress: { chapter: 0, ratio: 0, percent: 0, offset: -5, anchor: 'x'.repeat(200) } });
  assert.equal(sanitized.book.progress.offset, undefined);
  assert.equal(sanitized.book.progress.anchor.length, 80);
});
