import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { webdavFixture } from './fixtures/webdav.js';

test('reading state syncs through WebDAV across two devices and merges conflicts', async t => {
  const fixture = await webdavFixture();
  t.after(() => fixture.close());
  const a = await fixture.start('first');
  const b = await fixture.start('second');
  await a.api('webdav/settings', fixture.config);
  await b.api('webdav/settings', fixture.config);

  // 设备 A 阅读：状态、进度、书签、划线想法与阅读设置
  await a.api('reader/state', { bookId: 'book-a', status: 'reading' });
  await a.api('reader/state', { bookId: 'book-a', favorite: true });
  await a.api('reader/state', { bookId: 'book-a', tags: ['哲学', '待读'] });
  await a.api('reader/state', { bookId: 'book-a', progress: { chapter: 2, ratio: 0.4, percent: 0.55 } });
  await a.api('reader/state', { bookId: 'book-a', bookmarks: [{ id: 'bm-1', chapter: 2, ratio: 0.4, percent: 0.55, label: '第二章', excerpt: '摘录', createdAt: '2026-12-22T03:00:00.000Z' }] });
  await a.api('reader/state', { bookId: 'book-a', notes: [{ id: 'nt-1', chapter: 2, start: 10, end: 24, text: '划线文字', note: 'A 的想法', color: 'green', ratio: 0.4, percent: 0.55, createdAt: '2026-12-22T03:00:00.000Z', updatedAt: '2026-12-22T03:00:00.000Z' }] });
  await a.api('reader/state', { settings: { theme: 'sepia', fontSize: 21, fontFamily: 'sans', lineHeight: 2.1, textIndent: 2 } });
  const syncedA = await a.api('webdav/reader-sync', {});
  assert.equal(syncedA.readingSync.books, 1);
  assert.ok(syncedA.readingSync.lastSync);
  assert.ok(fixture.files.has('.booknest-reading.json'), '远端应写入阅读数据文件');

  // 设备 B 首次同步即拉到 A 的全部数据
  await b.api('webdav/reader-sync', {});
  const onB = await b.api('reader/state?bookId=book-a');
  assert.equal(onB.book.status, 'reading');
  assert.equal(onB.book.favorite, true, '收藏状态应随阅读数据同步到另一台设备');
  assert.deepEqual(onB.book.tags, ['哲学', '待读'], '标签应随阅读数据同步到另一台设备');
  assert.equal(onB.book.progress.chapter, 2);
  assert.equal(onB.book.bookmarks.length, 1);
  assert.equal(onB.book.notes.length, 1);
  assert.equal(onB.book.notes[0].note, 'A 的想法');
  assert.equal(onB.settings.theme, 'sepia');
  assert.equal(onB.settings.fontSize, 21);
  assert.equal(onB.settings.textIndent, 2);

  // B 修改同一条笔记并新增书签；A 随后产生更新的阅读进度 => 合并后两边都有
  await delay(20);
  await b.api('reader/state', { bookId: 'book-a', notes: [{ id: 'nt-1', chapter: 2, start: 10, end: 24, text: '划线文字', note: 'B 修改后的想法', color: 'blue', ratio: 0.4, percent: 0.55, createdAt: '2026-12-22T03:00:00.000Z', updatedAt: '2026-12-22T04:00:00.000Z' }] });
  await b.api('reader/state', { bookId: 'book-a', bookmarks: [{ id: 'bm-b', chapter: 2, ratio: 0.6, percent: 0.7, label: '第二章', excerpt: 'B 书签', createdAt: '2026-12-22T04:01:00.000Z' }, { id: 'bm-1', chapter: 2, ratio: 0.4, percent: 0.55, label: '第二章', excerpt: '摘录', createdAt: '2026-12-22T03:00:00.000Z' }] });
  await b.api('webdav/reader-sync', {});
  await delay(20);
  await a.api('reader/state', { bookId: 'book-a', progress: { chapter: 3, ratio: 0.1, percent: 0.8 } });
  await a.api('webdav/reader-sync', {});

  const onA = await a.api('reader/state?bookId=book-a');
  assert.equal(onA.book.progress.chapter, 3, '进度以较新的 A 为准');
  assert.equal(onA.book.bookmarks.length, 2, '书签取并集');
  assert.equal(onA.book.notes.length, 1);
  assert.equal(onA.book.notes[0].note, 'B 修改后的想法', '同一条笔记取更新时间较新者');
  assert.equal(onA.book.notes[0].color, 'blue');

  await b.api('webdav/reader-sync', {});
  const onB2 = await b.api('reader/state?bookId=book-a');
  assert.equal(onB2.book.progress.chapter, 3, 'B 同步后拿到 A 的最新进度');
  assert.equal(onB2.book.notes[0].note, 'B 修改后的想法');

  // 远端文件损坏：拒绝覆盖并保留原文件
  const original = fixture.files.get('.booknest-reading.json');
  fixture.files.set('.booknest-reading.json', Buffer.from('{broken'));
  await assert.rejects(a.api('webdav/reader-sync', {}), /无法解析/);
  assert.equal(fixture.files.get('.booknest-reading.json').toString('utf8'), '{broken', '损坏的远端文件不应被覆盖');
  fixture.files.set('.booknest-reading.json', original);
});
