import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runElectronTransfer } from '../src/electron-transfer.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

class FakeDownloadItem extends EventEmitter {
  constructor({ filename = 'book.epub', total = 1000, canResume = true } = {}) {
    super();
    this.filename = filename;
    this.total = total;
    this.received = 0;
    this._canResume = canResume;
    this.savePath = '';
    this.cancelled = false;
    this.paused = 0;
    this.resumed = 0;
    this.state = 'progressing';
  }
  getFilename() { return this.filename; }
  setSavePath(target) { this.savePath = target; }
  getTotalBytes() { return this.total; }
  getReceivedBytes() { return this.received; }
  getState() { return this.state; }
  canResume() { return this._canResume; }
  pause() { this.paused++; }
  resume() { this.resumed++; this.state = 'progressing'; }
  cancel() { this.cancelled = true; this.state = 'cancelled'; }
  progress(bytes) { this.received = bytes; this.state = 'progressing'; this.emit('updated'); }
  complete() { this.state = 'completed'; this.emit('done', {}, 'completed'); }
  interrupt() { this.state = 'interrupted'; this.emit('done', {}, 'interrupted'); }
  interruptUpdate() { this.state = 'interrupted'; this.emit('updated'); }
}

async function setup(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'booknest-electron-transfer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const item = options.item || new FakeDownloadItem();
  const session = new EventEmitter();
  const page = {
    wc: {}, childIds: new Set(), evaluateCalls: 0,
    async evaluate() {
      page.evaluateCalls++;
      if (options.trigger === 'none') return true;
      if (options.evaluate) return options.evaluate();
      setTimeout(() => session.emit('will-download', {}, item, page.wc), options.triggerDelay ?? 2);
      return true;
    },
  };
  const controller = options.controller || new AbortController();
  const events = [];
  const run = runElectronTransfer({
    page, session, book: { title: '测试书' }, directory: dir, signal: controller.signal,
    anchor: { href: 'https://example.test/download' },
    onProgress: update => events.push(update),
    reserve: async (_dir, suggested) => suggested,
    checkLimit: options.checkLimit || (async () => null),
    startTimeoutMs: options.startTimeoutMs ?? 200,
    stallTimeoutMs: options.stallTimeoutMs ?? 500,
    maxResume: options.maxResume ?? 3,
    resumeDelays: options.resumeDelays ?? [0, 0, 0],
  });
  const written = target => writeFile(target, Buffer.from('epub-bytes'));
  return { dir, item, session, page, controller, events, run, written };
}

test('a long transfer is not aborted by the start timeout once the download begins', async t => {
  const item = new FakeDownloadItem({ total: 100 });
  const { run, written, events, page } = await setup(t, { item, startTimeoutMs: 20, stallTimeoutMs: 200 });
  await delay(10);
  assert.ok(item.savePath, '应在 will-download 时设置临时保存路径');
  // 传输耗时明显超过 startTimeoutMs（20ms）
  for (let received = 10; received <= 100; received += 10) {
    item.progress(received);
    await delay(5);
  }
  await written(item.savePath);
  item.complete();
  const outcome = await run;
  assert.equal(outcome.error, undefined, `不应因启动计时器误判超时：${outcome.error?.message}`);
  assert.equal(outcome.filename, 'book.epub');
  assert.equal(page.evaluateCalls, 1);
  const saved = await readFile(path.join(outcome.savedPath || path.join(path.dirname(item.savePath), 'book.epub')), 'utf8');
  assert.equal(saved, 'epub-bytes');
  assert.equal(events.some(event => event.state === 'completed' || event.percent === 100), false, '完成进度由队列层补写');
});

test('no download start reports a retryable start timeout in the starting stage', async t => {
  const { run } = await setup(t, { trigger: 'none', startTimeoutMs: 20 });
  const outcome = await run;
  assert.ok(outcome.error);
  assert.equal(outcome.error.code, 'DOWNLOAD_START_TIMEOUT');
  assert.equal(outcome.error.downloadStage, 'starting');
  assert.match(outcome.error.message, /下载等待超时：点击下载后 \d+ 秒内没有开始接收文件/);
  assert.match(outcome.error.message, /稍后会自动重试/);
});

test('a page-level download limit takes priority over the start timeout', async t => {
  const limit = Object.assign(new Error('今日下载额度已用完'), { code: 'DOWNLOAD_QUOTA_EXHAUSTED' });
  const { run } = await setup(t, { trigger: 'none', startTimeoutMs: 15, checkLimit: async () => limit });
  const outcome = await run;
  assert.equal(outcome.error, limit);
});

test('interrupted downloads resume the same file without requesting a new download link', async t => {
  const item = new FakeDownloadItem({ total: 100 });
  const { run, written, page } = await setup(t, { item, startTimeoutMs: 100, stallTimeoutMs: 300 });
  await delay(10);
  item.progress(40);
  item.interrupt();
  await delay(20);
  assert.equal(item.resumed, 1, '中断后应调用 DownloadItem.resume() 续传同一文件');
  assert.equal(item.cancelled, false, '续传期间不应取消下载');
  assert.equal(page.evaluateCalls, 1, '续传不应重新点击下载按钮或重新获取链接');
  item.progress(100);
  await written(item.savePath);
  item.complete();
  const outcome = await run;
  assert.equal(outcome.error, undefined, outcome.error?.message);
  assert.equal(outcome.filename, 'book.epub');
  assert.equal(item.resumed, 1);
});

test('resumable interruptions reported through updated events are resumed automatically', async t => {
  const item = new FakeDownloadItem({ total: 100 });
  const { run, written, page, events } = await setup(t, { item, resumeDelays: [0, 0, 0], stallTimeoutMs: 500 });
  await delay(10);
  item.progress(30);
  item.interruptUpdate();
  await delay(15);
  assert.equal(item.resumed, 1, 'updated(interrupted) 应自动续传');
  assert.equal(item.cancelled, false);
  assert.equal(page.evaluateCalls, 1, '续传不重新点击下载链接');
  assert.ok(events.some(event => /网络中断，正在自动续传（1\/3）/.test(event.message || '')));
  item.progress(100);
  await written(item.savePath);
  item.complete();
  const outcome = await run;
  assert.equal(outcome.error, undefined, outcome.error?.message);
  assert.equal(outcome.filename, 'book.epub');
});

test('exhausted resume attempts fail clearly without spending another download request', async t => {
  const item = new FakeDownloadItem({ total: 100 });
  const { run, dir, page, events } = await setup(t, { item, maxResume: 2, resumeDelays: [0, 0], stallTimeoutMs: 500 });
  await delay(10);
  item.progress(30);
  for (let attempt = 0; attempt < 3; attempt++) {
    item.interrupt();
    await delay(15);
  }
  const outcome = await run;
  assert.ok(outcome.error);
  assert.match(outcome.error.message, /浏览器下载中断/);
  assert.match(outcome.error.message, /避免重复占用每日下载额度/);
  assert.equal(outcome.error.downloadStage, 'transferring');
  assert.equal(item.resumed, 2, '最多续传 maxResume 次');
  assert.equal(item.cancelled, true, '失败后应取消下载项，避免后台继续写入');
  assert.equal(page.evaluateCalls, 1, '全程只点击一次下载链接');
  assert.deepEqual(await readdir(dir), [], '失败后应清理临时文件');
  assert.ok(events.some(event => /自动续传（1\/2）/.test(event.message || '')));
});

test('a stalled transfer tries to resume the same download before failing', async t => {
  const item = new FakeDownloadItem({ total: 100, canResume: true });
  const { run, written } = await setup(t, { item, stallTimeoutMs: 25, startTimeoutMs: 100 });
  await delay(8);
  item.progress(50);
  await delay(60);
  assert.ok(item.resumed >= 1, '长时间无新数据时先尝试续传');
  item.progress(100);
  await written(item.savePath);
  item.complete();
  const outcome = await run;
  assert.equal(outcome.error, undefined, outcome.error?.message);
});

test('html responses, unclickable links and aborts are reported with clear stages', async t => {
  const html = new FakeDownloadItem({ filename: 'download.php' });
  const htmlRun = await setup(t, { item: html });
  await delay(10);
  const htmlOutcome = await htmlRun.run;
  assert.match(htmlOutcome.error.message, /网站返回了网页而非电子书/);
  assert.equal(htmlOutcome.error.downloadStage, 'starting');
  assert.equal(html.cancelled, true, '网页响应应取消下载项');

  const notClickable = await setup(t, { evaluate: async () => false });
  const notClickableOutcome = await notClickable.run;
  assert.match(notClickableOutcome.error.message, /下载链接不可点击/);
  assert.equal(notClickableOutcome.error.downloadStage, 'starting');

  const item = new FakeDownloadItem({ total: 100 });
  const { run, controller, dir } = await setup(t, { item });
  await delay(10);
  item.progress(10);
  controller.abort();
  const aborted = await run;
  assert.equal(aborted.error.message, '已取消');
  assert.equal(item.cancelled, true);
  assert.deepEqual(await readdir(dir), [], '取消后应清理临时文件');
});
