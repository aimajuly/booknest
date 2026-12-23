import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createLibraryShelves } from '../src/library-shelves.js';

test('smart shelves persist named filter criteria and validate input', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'booknest-shelves-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const shelves = await createLibraryShelves({ dataDir: dir });
  assert.deepEqual(shelves.snapshot().shelves, []);
  await assert.rejects(shelves.save({ name: '', criteria: { query: '哲学' } }), /请填写/);
  await assert.rejects(shelves.save({ name: '空书架', criteria: { sort: 'title' } }), /筛选条件/);
  const saved = await shelves.save({ name: '哲学书架', criteria: { query: '哲学', reading: 'unread', tag: '待读', sort: 'title', direction: 'asc', bogus: 'x' } });
  assert.equal(saved.shelves.length, 1);
  assert.deepEqual(saved.shelves[0].criteria, { query: '哲学', reading: 'unread', tag: '待读', sort: 'title', direction: 'asc' });
  const id = saved.shelves[0].id;
  await assert.rejects(shelves.save({ name: '哲学书架', criteria: { query: 'x' } }), /同名/);
  const updated = await shelves.save({ id, name: '哲学书架 2', criteria: { author: '萨特' } });
  assert.equal(updated.shelves[0].name, '哲学书架 2');
  assert.deepEqual(updated.shelves[0].criteria, { author: '萨特' });
  const reloaded = await createLibraryShelves({ dataDir: dir });
  assert.equal(reloaded.snapshot().shelves[0].name, '哲学书架 2');
  const removed = await reloaded.remove({ id });
  assert.deepEqual(removed.shelves, []);
  assert.match(await readFile(path.join(dir, 'library-shelves.json'), 'utf8'), /"shelves":\s*\[\]/);
});

test('smart shelves merge across devices with newer-wins updates and tombstones', async t => {
  const dirA = await mkdtemp(path.join(tmpdir(), 'booknest-shelves-a-'));
  const dirB = await mkdtemp(path.join(tmpdir(), 'booknest-shelves-b-'));
  t.after(async () => { await rm(dirA, { recursive: true, force: true }); await rm(dirB, { recursive: true, force: true }); });
  const a = await createLibraryShelves({ dataDir: dirA });
  const b = await createLibraryShelves({ dataDir: dirB });

  const saved = await a.save({ name: '哲学书架', criteria: { query: '哲学' } });
  const shelfId = saved.shelves[0].id;
  await a.save({ name: '临时书架', criteria: { query: '临时' } });
  // 空远端不应覆盖本地：应要求把本地书架写到远端
  const first = await a.mergeRemote(null);
  assert.equal(first.invalid, false);
  assert.equal(first.localChanged, false);
  assert.equal(first.remoteChanged, true);
  assert.equal(first.payload.shelves.length, 2);

  // B 拉取远端载荷
  const onB = await b.mergeRemote(first.payload);
  assert.equal(onB.localChanged, true);
  assert.equal(onB.remoteChanged, false);
  assert.equal(b.snapshot().shelves.length, 2);
  assert.equal((await a.mergeRemote(first.payload)).remoteChanged, false, '写入后再合并应无变化');

  // B 更新其中一本，A 删除另一本；时间更新者生效，删除通过墓碑传播
  await new Promise(resolve => setTimeout(resolve, 15));
  const tempId = b.snapshot().shelves.find(shelf => shelf.name === '临时书架').id;
  const updatedB = await b.save({ id: shelfId, name: '哲学与存在', criteria: { query: '存在', reading: 'reading' } });
  const fromB = await b.mergeRemote(first.payload);
  assert.equal(fromB.remoteChanged, true);
  await new Promise(resolve => setTimeout(resolve, 15));
  const removedA = await a.remove({ id: tempId });
  assert.equal(removedA.shelves.length, 1);
  const mergedA = await a.mergeRemote(fromB.payload);
  assert.equal(mergedA.localChanged, true);
  assert.equal(a.snapshot().shelves.length, 1);
  assert.equal(a.snapshot().shelves[0].name, '哲学与存在');
  assert.deepEqual(a.snapshot().shelves[0].criteria, { query: '存在', reading: 'reading' });
  const mergedA2 = await a.mergeRemote(fromB.payload);
  assert.equal(mergedA2.localChanged, false, '重复合并不应再次修改');
  assert.equal(mergedA2.remoteChanged, true, 'A 的删除需要同步回远端');
  assert.equal(mergedA2.payload.tombstones.length, 1, '删除应写入墓碑');
  // B 收到带墓碑的合并结果后也删除
  const mergedB = await b.mergeRemote(mergedA2.payload);
  assert.equal(mergedB.localChanged, true);
  assert.equal(b.snapshot().shelves.length, 1);
  assert.equal(b.snapshot().shelves[0].id, shelfId);
  // 重新加载后墓碑仍生效（不会从旧远端复活）
  const reloadedB = await createLibraryShelves({ dataDir: dirB });
  const stale = await reloadedB.mergeRemote(first.payload);
  assert.equal(stale.invalid, false);
  assert.equal(reloadedB.snapshot().shelves.length, 1, '已删除书架不应被旧远端数据复活');
  assert.equal(stale.payload.tombstones.length, 1);

  // 非法远端载荷
  const invalid = await a.mergeRemote({ version: 1, shelves: 'oops' });
  assert.equal(invalid.invalid, true);
  assert.equal((await a.mergeRemote({ shelves: [{ id: 'bad-id', name: 'x', criteria: { query: 'x' } }] })).payload.shelves.length, 1, '非法条目应被忽略');
});
