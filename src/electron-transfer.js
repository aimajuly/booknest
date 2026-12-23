// 内置 Chromium（Electron）文件传输：等待下载开始、跟踪进度、网络中断自动续传同一文件。
// 续传复用 Chromium 的 DownloadItem.resume()（对同一 URL 发起 Range 请求），
// 不重新打开书籍页面或重新获取下载链接，避免失败重试重复占用每日下载额度。
import { randomUUID } from 'node:crypto';
import { rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { atDownloadStage } from './download-errors.js';

const RESUME_DELAYS = [1000, 3000, 6000];

function bytesLabel(received, total) {
  return total > 0 ? `已收到 ${received} / ${total} 字节` : `已收到 ${received} 字节`;
}

export function runElectronTransfer({
  page, session, book, directory, signal, onProgress = () => {}, anchor,
  reserve, checkLimit,
  startTimeoutMs = 30000, stallTimeoutMs = 90000, maxResume = 3, resumeDelays = RESUME_DELAYS,
}) {
  return new Promise(resolve => {
    let settled = false, item = null, tempPath = '';
    let startTimer = null, stallTimer = null, resumeTimer = null;
    let resumeAttempts = 0, lastReceived = 0, lastReportAt = 0;

    let suggestedName = '';
    const cleanup = () => {
      if (startTimer) clearTimeout(startTimer);
      if (stallTimer) clearTimeout(stallTimer);
      if (resumeTimer) clearTimeout(resumeTimer);
      startTimer = stallTimer = resumeTimer = null;
      try { session.removeListener('will-download', onWill); } catch { /* ignore */ }
      signal?.removeEventListener('abort', onAbort);
    };
    const succeed = value => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const fail = (error, { cancel = true } = {}) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (cancel) { try { item?.cancel(); } catch { /* ignore */ } }
      if (tempPath) void unlink(tempPath).catch(() => {});
      resolve({ error });
    };
    const measure = () => ({
      receivedBytes: Number(item?.getReceivedBytes?.() || 0),
      totalBytes: Number(item?.getTotalBytes?.() || 0),
    });
    const progress = (message, extra = {}) => {
      const { receivedBytes, totalBytes } = measure();
      onProgress({
        state: 'inProgress', message, transferStarted: true, receivedBytes, totalBytes,
        percent: totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : null,
        ...extra,
      });
    };
    const resumeSameFile = (reason, { fromDone = false } = {}) => {
      if (settled) return true;
      if (resumeTimer) return true;
      const { receivedBytes, totalBytes } = measure();
      if (resumeAttempts >= maxResume) return false;
      resumeAttempts++;
      const label = reason === 'stall' ? `下载长时间没有新数据，正在自动续传（${resumeAttempts}/${maxResume}）…`
        : `网络中断，正在自动续传（${resumeAttempts}/${maxResume}）…`;
      progress(label);
      const delay = fromDone ? (resumeDelays[Math.min(resumeAttempts - 1, resumeDelays.length - 1)] ?? 0) : 0;
      const attempt = () => {
        resumeTimer = null;
        if (settled) return;
        try {
          if (item.getState?.() === 'completed') { finishCompleted(); return; }
          if (!item.canResume?.() && typeof item.pause === 'function') item.pause();
          if (typeof item.resume !== 'function') throw new Error('当前下载不支持续传');
          item.resume();
          armStall();
        } catch (error) {
          fail(atDownloadStage(new Error(`浏览器下载中断（${bytesLabel(receivedBytes, totalBytes)}），自动续传失败：${error?.message || '未知错误'}。请检查网络后重试。`), 'transferring'));
        }
      };
      if (delay > 0) resumeTimer = setTimeout(attempt, delay);
      else attempt();
      return true;
    };
    const armStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (settled || !item) return;
        if (resumeSameFile('stall')) return;
        const { receivedBytes, totalBytes } = measure();
        fail(atDownloadStage(new Error(`文件传输中断：${Math.ceil(stallTimeoutMs / 1000)} 秒没有收到新数据（${bytesLabel(receivedBytes, totalBytes)}），已续传 ${resumeAttempts} 次仍未完成。请检查网络后重试。`), 'transferring'));
      }, stallTimeoutMs);
    };

    const finishCompleted = () => {
      if (settled) return;
      if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
      if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
      const finishedTemp = tempPath;
      void (async () => {
        try {
          const info = await stat(finishedTemp);
          if (!info.size) throw atDownloadStage(new Error('下载的文件为空'), 'saving');
          const filename = await reserve(directory, suggestedName);
          const savedPath = path.join(directory, filename);
          await rename(finishedTemp, savedPath);
          tempPath = '';
          succeed({ savedPath, filename });
        } catch (error) {
          fail(atDownloadStage(error, 'saving'), { cancel: false });
        }
      })();
    };

    const accepts = wc => Boolean(wc && (wc === page.wc || page.childIds?.has?.(wc.id)));
    const onAbort = () => fail(new Error('已取消'));
    const onWill = (event, downloadItem, wc) => {
      if (!accepts(wc) || item) return;
      item = downloadItem;
      if (startTimer) { clearTimeout(startTimer); startTimer = null; }
      suggestedName = String(item.getFilename?.() || '');
      if (/\.(html?|aspx?|php)$/i.test(suggestedName)) {
        fail(atDownloadStage(new Error('网站返回了网页而非电子书，请检查登录状态或下载额度'), 'starting'));
        return;
      }
      // 必须在 will-download 内同步 setSavePath，否则 Chromium 会因无保存路径而取消/弹框。
      tempPath = path.join(directory, `.booknest-${randomUUID()}.part`);
      try { item.setSavePath(tempPath); }
      catch (error) {
        fail(atDownloadStage(error, 'starting'));
        return;
      }
      progress('内置 Chromium 正在传输文件，等待浏览器报告完成…');
      armStall();
      item.on?.('updated', () => {
        if (settled || !item) return;
        // 可续传的中断在 Electron 中表现为 state = 'interrupted' 的 updated 事件（不会触发 done）。
        if (typeof item.getState === 'function' && item.getState() === 'interrupted') {
          if (!resumeSameFile('interrupted', { fromDone: true })) {
            const { receivedBytes, totalBytes } = measure();
            fail(atDownloadStage(new Error(`浏览器下载中断（${bytesLabel(receivedBytes, totalBytes)}），自动续传 ${resumeAttempts} 次后仍未完成。为避免重复占用每日下载额度，不会重新获取下载链接；请检查网络后重试。`), 'transferring'));
          }
          return;
        }
        const { receivedBytes, totalBytes } = measure();
        const now = Date.now();
        if (receivedBytes !== lastReceived) {
          lastReceived = receivedBytes;
          if (receivedBytes > 0) armStall();
          if (now - lastReportAt >= 500 || receivedBytes === totalBytes) {
            lastReportAt = now;
            progress('内置 Chromium 正在传输文件，等待浏览器报告完成…');
          }
        }
      });
      item.on?.('done', (event2, state) => {
        if (settled || !item) return;
        if (state === 'completed') { finishCompleted(); return; }
        if (state === 'cancelled') { fail(new Error('已取消'), { cancel: false }); return; }
        // interrupted：先尝试续传同一文件，不重新获取下载链接
        if (!resumeSameFile('interrupted', { fromDone: true })) {
          const { receivedBytes, totalBytes } = measure();
          fail(atDownloadStage(new Error(`浏览器下载中断（${bytesLabel(receivedBytes, totalBytes)}），自动续传 ${resumeAttempts} 次后仍未完成。为避免重复占用每日下载额度，不会重新获取下载链接；请检查网络后重试。`), 'transferring'));
        }
      });
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    session.on('will-download', onWill);
    startTimer = setTimeout(async () => {
      if (settled || item) return;
      let limit = null;
      try { limit = await checkLimit?.(); } catch { limit = null; }
      if (settled || item) return;
      fail(limit || atDownloadStage(
        Object.assign(new Error(`下载等待超时：点击下载后 ${Math.ceil(startTimeoutMs / 1000)} 秒内没有开始接收文件（请检查登录状态、页面验证或是否仍可下载），稍后会自动重试。`), { name: 'TimeoutError', code: 'DOWNLOAD_START_TIMEOUT' }),
        'starting',
      ));
    }, startTimeoutMs);
    onProgress('正在请求文件…');
    Promise.resolve().then(() => page.evaluate(href => {
      const visible = el => Boolean(el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]'));
      const target = [...document.querySelectorAll('a[href]')].find(el => visible(el) && el.getAttribute('href') === href);
      if (target) { target.click(); return true; }
      return false;
    }, anchor.href)).then(clicked => {
      if (!clicked) fail(atDownloadStage(new Error('下载链接不可点击，请重试'), 'starting'));
    }).catch(error => fail(atDownloadStage(error, 'starting')));
  });
}
