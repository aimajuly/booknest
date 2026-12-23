import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readBookForReader, readComicPage, readerSupportsFormat } from '../src/reader-content.js';
import { buildRar } from './fixtures/rar.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

async function withCbr(entries, run) {
  const dir = await mkdtemp(path.join(tmpdir(), 'booknest-cbr-'));
  try {
    const file = path.join(dir, '测试漫画.cbr');
    await writeFile(file, buildRar(entries));
    const source = { id: 'cbr-test', format: 'CBR', path: file, filename: '测试漫画.cbr', title: '测试漫画', author: '', language: '' };
    return await run(source);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('CBR format is recognized as readable comic format', () => {
  assert.equal(readerSupportsFormat('CBR'), true);
});

test('CBR archive lists image entries in natural order and extracts page bytes', async () => {
  await withCbr([
    { name: 'comic\\page 10.png', data: png },
    { name: 'readme.txt', data: Buffer.from('not a page') },
    { name: 'comic\\page 2.jpg', data: Buffer.from('fake-jpg') },
    { name: 'comic\\page 1.gif', data: gif },
    { name: 'comic\\__MACOSX\\._page 1.gif', data: gif },
  ], async source => {
    const book = await readBookForReader(source);
    assert.equal(book.kind, 'chapters');
    assert.equal(book.format, 'CBR');
    assert.equal(book.title, '测试漫画');
    assert.equal(book.chapters.length, 3, '仅图片条目作为漫画页');
    assert.equal(book.comic.pages, 3);
    assert.deepEqual(book.toc.map(item => item.title), ['第 1 页', '第 2 页', '第 3 页']);
    assert.match(book.chapters[0].html, /\/api\/library\/comic\/cbr-test\/0/);
    // 自然排序：page 1 → page 2 → page 10
    const page0 = await readComicPage(source, 0);
    assert.equal(page0.contentType, 'image/gif');
    assert.equal(page0.data.equals(gif), true);
    const page1 = await readComicPage(source, 1);
    assert.equal(page1.contentType, 'image/jpeg');
    assert.equal(page1.data.toString(), 'fake-jpg');
    const page2 = await readComicPage(source, 2);
    assert.equal(page2.contentType, 'image/png');
    assert.equal(page2.data.equals(png), true);
    assert.equal(await readComicPage(source, 3), null);
    assert.equal(await readComicPage(source, -1), null);
  });
});

test('CBR without images fails with a clear message', async () => {
  await withCbr([{ name: 'notes.txt', data: Buffer.from('hello') }], async source => {
    await assert.rejects(() => readBookForReader(source), /没有可显示的图片/);
  });
});

test('corrupted RAR fails cleanly when opened or read', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'booknest-cbr-bad-'));
  try {
    const file = path.join(dir, '坏漫画.cbr');
    await writeFile(file, Buffer.from('Rar!\x1a\x07\x00broken-data'));
    const source = { id: 'bad', format: 'CBR', path: file, filename: '坏漫画.cbr', title: '坏漫画' };
    await assert.rejects(() => readBookForReader(source), /无法读取这本漫画压缩包/);
    assert.equal(await readComicPage(source, 0), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
