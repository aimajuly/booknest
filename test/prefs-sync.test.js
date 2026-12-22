import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { webdavFixture } from './fixtures/webdav.js';

test('smart shelves, appearance and sync history travel through WebDAV reading sync', async t => {
  const fixture = await webdavFixture();
  t.after(() => fixture.close());
  const a = await fixture.start('prefs-a');
  const b = await fixture.start('prefs-b');
  await a.api('webdav/settings', fixture.config);
  await b.api('webdav/settings', fixture.config);

  // 设备 A：两个智能书架 + 暗色主题 + 书库网格 + 搜索列表
  const saved = await a.api('library/shelves', { action: 'save', name: '哲学书架', criteria: { query: '哲学' } });
  const shelfId = saved.shelves[0].id;
  await a.api('library/shelves', { action: 'save', name: '临时书架', criteria: { query: '临时' } });
  await a.api('appearance', { theme: 'dark' });
  await a.api('library/layout', { layout: 'grid' });
  await a.api('search/layout', { layout: 'list' });
  const first = await a.api('webdav/reader-sync', {});
  assert.equal(first.readingSync.shelves, 2);
  assert.equal(first.readingSync.history.length, 1);
  assert.equal(first.readingSync.history.at(-1).ok, true);
  assert.equal(first.readingSync.history.at(-1).shelves, 2);
  const remote = JSON.parse(fixture.files.get('.booknest-reading.json').toString('utf8'));
  assert.equal(remote.shelves.shelves.length, 2);
  assert.equal(remote.shelves.tombstones.length, 0);
  assert.equal(remote.appearance.theme, 'dark');
  assert.equal(remote.appearance.libraryLayout, 'grid');
  assert.equal(remote.appearance.searchLayout, 'list');

  // 设备 B 首次同步即拿到书架与外观偏好
  const onB = await b.api('webdav/reader-sync', {});
  assert.equal(onB.readingSync.shelves, 2);
  assert.equal(onB.readingSync.history.at(-1).localChanged, true);
  assert.deepEqual((await b.api('library/shelves')).shelves.map(shelf => shelf.name).sort(), ['临时书架', '哲学书架'].sort());
  const stateB = await b.api('state');
  assert.equal(stateB.appearance.theme, 'dark');
  assert.equal(stateB.appearance.libraryLayout, 'grid');
  assert.equal((await b.api('search/layout')).layout, 'list');

  // B 更新书架并切回明亮主题；A 删除临时书架；双向合并后两端一致
  await delay(25);
  const shelvesB = (await b.api('library/shelves')).shelves;
  const tempId = shelvesB.find(shelf => shelf.name === '临时书架').id;
  await b.api('library/shelves', { action: 'save', id: shelfId, name: '哲学与存在', criteria: { query: '存在', reading: 'reading' } });
  await b.api('appearance', { theme: 'light' });
  await b.api('webdav/reader-sync', {});
  await delay(25);
  await a.api('library/shelves', { action: 'remove', id: tempId });
  const mergedA = await a.api('webdav/reader-sync', {});
  const lastA = mergedA.readingSync.history.at(-1);
  assert.equal(lastA.ok, true);
  assert.equal(lastA.localChanged, true, 'A 的删除应标记本地变化');
  assert.equal(lastA.remoteChanged, true, 'B 的更新应标记远端变化');
  const shelvesA = (await a.api('library/shelves')).shelves;
  assert.equal(shelvesA.length, 1);
  assert.equal(shelvesA[0].name, '哲学与存在');
  assert.deepEqual(shelvesA[0].criteria, { query: '存在', reading: 'reading' });
  assert.equal((await a.api('state')).appearance.theme, 'light');
  const payloadAfterMerge = JSON.parse(fixture.files.get('.booknest-reading.json').toString('utf8'));
  assert.equal(payloadAfterMerge.shelves.tombstones.length, 1, '删除墓碑应写入远端');
  await b.api('webdav/reader-sync', {});
  assert.equal((await b.api('library/shelves')).shelves.length, 1, 'B 应同步到 A 的删除');

  // 旧版本地同步数据没有 shelves/appearance 字段时保持兼容
  fixture.files.set('.booknest-reading.json', Buffer.from(JSON.stringify({ version: 1, settings: null, books: {} })));
  const legacy = await b.api('webdav/reader-sync', {});
  assert.equal(legacy.readingSync.shelves, 1);
  assert.equal(JSON.parse(fixture.files.get('.booknest-reading.json').toString('utf8')).shelves.shelves.length, 1);

  // 失败记录写入同步历史
  const original = fixture.files.get('.booknest-reading.json');
  fixture.files.set('.booknest-reading.json', Buffer.from('{broken'));
  await assert.rejects(a.api('webdav/reader-sync', {}), /无法解析/);
  const snapshot = await a.api('webdav');
  const last = snapshot.readingSync.history.at(-1);
  assert.equal(last.ok, false);
  assert.match(last.error, /无法解析/);
  assert.ok(snapshot.readingSync.lastError.includes('无法解析'));
  fixture.files.set('.booknest-reading.json', original);

  // 远端书架载荷非法：拒绝覆盖并保留原文件
  const broken = Buffer.from(JSON.stringify({ version: 1, settings: null, books: {}, shelves: { bad: true } }));
  fixture.files.set('.booknest-reading.json', broken);
  await assert.rejects(a.api('webdav/reader-sync', {}), /智能书架格式/);
  assert.equal(fixture.files.get('.booknest-reading.json').toString('utf8'), broken.toString('utf8'));
});
