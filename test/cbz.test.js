import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import yazl from 'yazl';
import { readBookForReader, readComicPage, readerSupportsFormat } from '../src/reader-content.js';
import { fileFormat, inspectLibraryImport } from '../src/local-library.js';

async function makeCbz(destination, entries) {
  const zip = new yazl.ZipFile();
  for (const [name, content] of entries) zip.addBuffer(Buffer.from(content), name);
  zip.end();
  await new Promise((resolve, reject) => {
    const chunks = [];
    zip.outputStream.on('data', chunk => chunks.push(chunk));
    zip.outputStream.on('error', reject);
    zip.outputStream.on('end', async () => {
      try { await writeFile(destination, Buffer.concat(chunks)); resolve(); }
      catch (error) { reject(error); }
    });
  });
}

test('CBZ comics are listed in natural page order and pages can be read back', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-cbz-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'comic.cbz');
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]);
  const webp = Buffer.from('RIFFxxxxWEBP789');
  await makeCbz(file, [
    ['pages/10.jpg', jpg],
    ['pages/2.png', png],
    ['pages/1.webp', webp],
    ['__MACOSX/pages/._1.webp', 'junk'],
    ['readme.txt', 'not an image'],
  ]);
  assert.equal(fileFormat('comic.cbz'), 'CBZ');
  assert.equal(readerSupportsFormat('CBZ'), true);
  const inspected = await inspectLibraryImport(file);
  assert.equal(inspected?.format, 'CBZ');

  const source = { id: 'cbz-1', format: 'CBZ', path: file, filename: 'comic.cbz', title: '测试漫画', author: '作者', bytes: 100, mtime: 1 };
  const book = await readBookForReader(source);
  assert.equal(book.kind, 'chapters');
  assert.equal(book.format, 'CBZ');
  assert.equal(book.title, '测试漫画');
  assert.deepEqual(book.comic, { pages: 3 });
  assert.deepEqual(book.chapters.map(chapter => chapter.title), ['第 1 页', '第 2 页', '第 3 页']);
  assert.match(book.chapters[0].html, /\/api\/library\/comic\/cbz-1\/0/);
  assert.match(book.chapters[2].html, /alt="第 3 页"/);
  assert.equal(book.toc.length, 3);

  const first = await readComicPage(source, 0);
  assert.equal(first.contentType, 'image/webp');
  assert.deepEqual(first.data, webp);
  const second = await readComicPage(source, 1);
  assert.equal(second.contentType, 'image/png');
  assert.deepEqual(second.data, png);
  const third = await readComicPage(source, 2);
  assert.equal(third.contentType, 'image/jpeg');
  assert.equal(await readComicPage(source, 3), null);
  assert.equal(await readComicPage(source, -1), null);
  assert.equal(await readComicPage(source, 'x'), null);
});

test('CBZ without images or with corrupt archive reports clear errors', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-cbz-bad-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const empty = path.join(dir, 'empty.cbz');
  await makeCbz(empty, [['readme.txt', 'nothing here']]);
  await assert.rejects(
    () => readBookForReader({ id: 'cbz-2', format: 'CBZ', path: empty, filename: 'empty.cbz', title: '空漫画' }),
    /没有可显示的图片/,
  );
  const broken = path.join(dir, 'broken.cbz');
  await writeFile(broken, 'not a zip');
  await assert.rejects(
    () => readBookForReader({ id: 'cbz-3', format: 'CBZ', path: broken, filename: 'broken.cbz', title: '损坏漫画' }),
    /无法读取这本漫画压缩包/,
  );
  const bytes = await readFile(empty);
  assert.ok(bytes.length > 0);
});
