import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReadingStats, dateKey, shiftDateKey } from '../src/reading-stats.js';

const at = (year, month, day, hour = 10) => new Date(year, month - 1, day, hour, 0, 0);

test('dateKey and shiftDateKey use local calendar dates', () => {
  assert.equal(dateKey(at(2026, 12, 22)), '2026-12-22');
  assert.equal(shiftDateKey('2026-12-22', -1), '2026-12-21');
  assert.equal(shiftDateKey('2026-01-01', -1), '2025-12-31');
  assert.equal(shiftDateKey('2026-03-01', 1), '2026-03-02');
  assert.equal(shiftDateKey('bad', 1), '');
});

test('reading stats accumulate seconds and pages per day and persist', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-stats-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let current = at(2026, 12, 22, 9);
  const stats = await createReadingStats({ dataDir: dir, now: () => current });
  const empty = stats.summary({ days: 7 });
  assert.equal(empty.today.seconds, 0);
  assert.equal(empty.streak, 0);
  assert.equal(empty.daily.length, 7);
  assert.equal(empty.daily.at(-1).date, '2026-12-22');

  const first = await stats.add({ bookId: 'book-a', seconds: 120, pages: 4 });
  assert.equal(first.added, true);
  assert.equal(first.date, '2026-12-22');
  assert.equal(first.today.seconds, 120);
  await stats.add({ bookId: 'book-a', seconds: 90, pages: 3 });
  await stats.add({ bookId: 'book-b', seconds: 300, pages: 0 });
  // 超出单次上限的输入会被裁剪；无时长且无翻页时不记录
  const capped = await stats.add({ bookId: 'book-c', seconds: 99999, pages: 0 });
  assert.equal(capped.added, true);
  assert.equal((await stats.add({ bookId: 'book-a', seconds: 0, pages: 0 })).added, false);
  await assert.rejects(() => stats.add({ bookId: '', seconds: 10 }), /缺少书籍编号/);
  await assert.rejects(() => stats.add({ bookId: 'bad id!', seconds: 10 }), /缺少书籍编号/);

  current = at(2026, 12, 23, 21);
  await stats.add({ bookId: 'book-b', seconds: 600, pages: 12 });

  const summary = stats.summary({ days: 7 });
  assert.equal(summary.today.date, '2026-12-23');
  assert.equal(summary.today.seconds, 600);
  assert.equal(summary.today.pages, 12);
  assert.equal(summary.week.seconds, 120 + 90 + 300 + 3600 + 600);
  assert.equal(summary.week.days, 2);
  assert.equal(summary.total.books, 3);
  assert.equal(summary.streak, 2);
  assert.deepEqual(summary.topBooks.map(entry => entry.bookId), ['book-c', 'book-b', 'book-a']);
  assert.equal(summary.topBooks[1].seconds, 900);
  assert.equal(summary.topBooks[1].pages, 12);
  const daily23 = summary.daily.find(entry => entry.date === '2026-12-23');
  assert.deepEqual(daily23, { date: '2026-12-23', seconds: 600, pages: 12 });

  const saved = JSON.parse(await readFile(path.join(dir, 'reading-stats.json'), 'utf8'));
  assert.equal(saved.version, 1);
  assert.equal(saved.days['2026-12-22'].seconds, 120 + 90 + 300 + 3600);
  assert.equal(saved.days['2026-12-22'].books['book-a'].pages, 7);

  // 重新载入后数据一致
  const reloaded = await createReadingStats({ dataDir: dir, now: () => current });
  const again = reloaded.summary({ days: 7 });
  assert.equal(again.week.seconds, summary.week.seconds);
  assert.equal(again.streak, 2);
});

test('reading stats streak counts from yesterday when today has no reading yet', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-stats-streak-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let current = at(2026, 12, 20);
  const stats = await createReadingStats({ dataDir: dir, now: () => current });
  await stats.add({ bookId: 'book-a', seconds: 60, pages: 1 });
  current = at(2026, 12, 21);
  await stats.add({ bookId: 'book-a', seconds: 120, pages: 2 });
  current = at(2026, 12, 22, 8);
  let summary = stats.summary();
  assert.equal(summary.today.seconds, 0);
  assert.equal(summary.streak, 2, '今天尚未阅读时连续天数从昨天起算');
  await stats.add({ bookId: 'book-a', seconds: 30, pages: 1 });
  summary = stats.summary();
  assert.equal(summary.streak, 2, '今天不足 1 分钟不计入连续天数，但也不打断');
  await stats.add({ bookId: 'book-a', seconds: 40, pages: 1 });
  summary = stats.summary();
  assert.equal(summary.streak, 3);
});

test('reading stats ignore malformed entries and clamp summary span', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-stats-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'reading-stats.json'), JSON.stringify({
    version: 1,
    days: {
      '2026-12-22': { seconds: 100, pages: 2, books: { 'book-a': { seconds: 100, pages: 2 }, 'bad id': { seconds: 5 } } },
      'not-a-date': { seconds: 10 },
      '2026-12-21': 'broken',
    },
  }));
  const stats = await createReadingStats({ dataDir: dir, now: () => at(2026, 12, 22) });
  const summary = stats.summary({ days: 9999 });
  assert.equal(summary.days, 365);
  assert.equal(summary.today.seconds, 100);
  assert.equal(summary.daily.length, 365);
  assert.equal(summary.daily.at(-1).seconds, 100);
  assert.deepEqual(summary.topBooks, [{ bookId: 'book-a', seconds: 100, pages: 2 }]);
});
