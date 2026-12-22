import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAppearanceStore } from '../src/appearance.js';

test('appearance store persists theme/layout with updatedAt and notifies theme changes', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'booknest-appearance-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const themes = [];
  const store = await createAppearanceStore({ dataDir: dir, onThemeChange: value => themes.push(value) });
  assert.deepEqual(themes, ['light']);
  assert.deepEqual(store.current(), { theme: 'light', libraryLayout: 'cover' });
  assert.equal(store.payload().updatedAt, '');
  const saved = await store.save({ theme: 'dark' });
  assert.equal(saved.theme, 'dark');
  assert.deepEqual(themes, ['light', 'dark']);
  const updatedAt = store.payload().updatedAt;
  assert.ok(updatedAt);
  // 重复保存相同值不应刷新 updatedAt
  await store.save({ theme: 'dark' });
  assert.equal(store.payload().updatedAt, updatedAt);
  await store.save({ libraryLayout: 'grid' });
  await store.save({ searchLayout: 'list' });
  const file = JSON.parse(await readFile(path.join(dir, 'appearance.json'), 'utf8'));
  assert.equal(file.theme, 'dark');
  assert.equal(file.libraryLayout, 'grid');
  assert.equal(file.searchLayout, 'list');
  assert.ok(file.updatedAt);
  // 重新加载保留设置
  const reloaded = await createAppearanceStore({ dataDir: dir, onThemeChange: value => themes.push('reload:' + value) });
  assert.deepEqual(reloaded.current(), { theme: 'dark', libraryLayout: 'grid', searchLayout: 'list' });
  assert.deepEqual(themes.slice(-1), ['reload:dark']);
});

test('appearance mergeRemote adopts newer remote values and reports changes', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'booknest-appearance-merge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const themes = [];
  const store = await createAppearanceStore({ dataDir: dir, onThemeChange: value => themes.push(value) });
  // 空远端 + 默认本地 → 无变化
  const empty = await store.mergeRemote(null);
  assert.equal(empty.invalid, false);
  assert.equal(empty.localChanged, false);
  assert.equal(empty.remoteChanged, false);
  // 本地修改后，远端为空 → 需要写入远端
  await store.save({ theme: 'dark', libraryLayout: 'list' });
  const localPayload = store.payload();
  const pushed = await store.mergeRemote(null);
  assert.equal(pushed.localChanged, false);
  assert.equal(pushed.remoteChanged, true);
  assert.equal(pushed.payload.theme, 'dark');
  assert.equal(pushed.payload.libraryLayout, 'list');
  // 远端更新（时间更晚）→ 合并采用远端并触发主题回调
  const newer = { version: 1, theme: 'light', libraryLayout: 'grid', searchLayout: 'grid', updatedAt: new Date(Date.parse(localPayload.updatedAt) + 5000).toISOString() };
  const merged = await store.mergeRemote(newer);
  assert.equal(merged.localChanged, true);
  assert.equal(merged.remoteChanged, false);
  assert.deepEqual(store.current(), { theme: 'light', libraryLayout: 'grid', searchLayout: 'grid' });
  assert.equal(themes.at(-1), 'light');
  // 更旧的远端值不应覆盖本地
  const older = { version: 1, theme: 'dark', libraryLayout: 'list', updatedAt: localPayload.updatedAt };
  const keep = await store.mergeRemote(older);
  assert.equal(keep.localChanged, false);
  assert.equal(keep.remoteChanged, true);
  assert.equal(store.current().theme, 'light');
  // 没有 updatedAt 的远端值忽略；非法载荷报错
  const untimed = await store.mergeRemote({ theme: 'dark', libraryLayout: 'list' });
  assert.equal(untimed.invalid, false);
  assert.equal(store.current().theme, 'light');
  assert.equal((await store.mergeRemote('oops')).invalid, true);
});
