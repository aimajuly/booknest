// 设置中心「备份与恢复」：导出备份 / 合并恢复 / 覆盖恢复 / 导出诊断包。
import { confirmAction } from './confirm-dialog.js';

const exportLink = document.getElementById('backup-export');
const mergeButton = document.getElementById('backup-restore-merge');
const replaceButton = document.getElementById('backup-restore-replace');
const fileInput = document.getElementById('backup-file');
const statusEl = document.getElementById('backup-status');
const noticeEl = document.getElementById('backup-notice');
const diagnosticsLink = document.getElementById('diagnostics-export');

let pendingMode = 'merge';
let busy = false;

function setStatus(message) {
  if (statusEl) statusEl.textContent = message;
}

function setNotice(message, tone = '') {
  if (!noticeEl) return;
  noticeEl.textContent = message || '';
  noticeEl.hidden = !message;
  noticeEl.classList.toggle('danger', tone === 'error');
}

function describeResult(result) {
  const parts = [];
  const detail = result?.result || {};
  if (detail.reader?.counts) {
    const counts = detail.reader.counts;
    parts.push(`阅读数据 ${counts.books} 本 / ${counts.notes} 条笔记 / ${counts.bookmarks} 个书签`);
  }
  if (detail.stats) parts.push(`统计 ${detail.stats.days} 天`);
  if (detail.shelves) parts.push(`智能书架 ${detail.shelves.shelves} 个`);
  if (detail.watch) parts.push(`监视目录 ${detail.watch.folders} 个`);
  if (detail.library) parts.push(`书库记录 ${detail.library.total} 条（新增 ${detail.library.added}）`);
  return parts.join('；');
}

function pickFile(mode) {
  if (busy || !fileInput) return;
  pendingMode = mode;
  fileInput.value = '';
  fileInput.click();
}

async function restoreFile(file) {
  if (!file) return;
  const mode = pendingMode;
  const replace = mode === 'replace';
  const confirmed = await confirmAction({
    title: replace ? '覆盖恢复备份' : '合并恢复备份',
    message: replace
      ? `将用备份「${file.name}」整体替换当前的书库索引、阅读进度 / 笔记、阅读统计、智能书架与自动入库目录。此操作不可撤销，建议先导出当前备份。`
      : `将把备份「${file.name}」合并到当前数据：阅读进度 / 书签 / 笔记按较新版本合并，书架、监视目录与书库记录只补充缺少的项。`,
    confirmText: replace ? '覆盖恢复' : '合并恢复',
    tone: replace ? 'danger' : 'default',
  });
  if (!confirmed) return;
  busy = true;
  setNotice('');
  setStatus(`正在${replace ? '覆盖' : '合并'}恢复备份…`);
  try {
    const response = await fetch(`/api/backup/restore?mode=${mode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', 'X-Local-Client': '1' },
      body: file,
      signal: AbortSignal.timeout(60000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) throw new Error(data?.error || `恢复失败（HTTP ${response.status}）`);
    const summary = describeResult(data);
    setStatus(`已完成${replace ? '覆盖' : '合并'}恢复${summary ? '：' + summary : ''}`);
    const created = typeof data.createdAt === 'string' && data.createdAt ? `（备份创建于 ${data.createdAt.slice(0, 10)}）` : '';
    setNotice(`已从「${file.name}」恢复${created}，书库与阅读数据已刷新。`);
    window.dispatchEvent(new Event('library:update'));
  } catch (error) {
    setStatus('恢复失败');
    setNotice(error?.message || '恢复失败，请检查备份文件后重试', 'error');
  } finally {
    busy = false;
  }
}

mergeButton?.addEventListener('click', () => pickFile('merge'));
replaceButton?.addEventListener('click', () => pickFile('replace'));
fileInput?.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void restoreFile(file);
});
exportLink?.addEventListener('click', () => setNotice('已开始导出备份，请在浏览器下载中查看。'));
diagnosticsLink?.addEventListener('click', () => setNotice('已开始导出诊断包（不含账号、Cookie 与密钥）。'));
