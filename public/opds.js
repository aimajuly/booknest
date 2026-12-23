// 设置中心「OPDS 目录」：启用 / 停用、显示与复制带口令的目录地址、重置口令。
import { confirmAction } from './confirm-dialog.js';

const toggle = document.getElementById('opds-toggle');
const rotate = document.getElementById('opds-rotate');
const urlRow = document.getElementById('opds-url-row');
const urlInput = document.getElementById('opds-url');
const copyButton = document.getElementById('opds-copy');
const statusEl = document.getElementById('opds-status');
const noticeEl = document.getElementById('opds-notice');

let state = { available: false, enabled: false, token: '' };
let busy = false;

function setNotice(message, error = false) {
  if (!noticeEl) return;
  noticeEl.textContent = message || '';
  noticeEl.hidden = !message;
  noticeEl.classList.toggle('danger', error);
}

function render() {
  if (statusEl) {
    statusEl.textContent = !state.available
      ? '演示模式下不可用，请在真实书库中启用。'
      : state.enabled
        ? '已启用：仅本机可访问，请妥善保管目录地址中的口令。'
        : '未启用';
  }
  if (toggle) {
    toggle.textContent = state.enabled ? '停用' : '启用';
    toggle.disabled = !state.available || busy;
  }
  if (rotate) rotate.hidden = !(state.available && state.enabled);
  const active = state.available && state.enabled && state.token;
  if (urlRow) urlRow.hidden = !active;
  if (urlInput) urlInput.value = active ? `${location.origin}/opds?token=${state.token}` : '';
}

async function load() {
  try {
    const response = await fetch('/api/opds', { signal: AbortSignal.timeout(8000) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || '无法读取 OPDS 设置');
    state = { available: Boolean(data.available), enabled: Boolean(data.enabled), token: typeof data.token === 'string' ? data.token : '' };
  } catch (error) {
    if (statusEl) statusEl.textContent = error?.message || '无法读取 OPDS 设置';
    return;
  }
  render();
}

async function save(payload, message) {
  if (busy) return;
  busy = true;
  render();
  try {
    const response = await fetch('/api/opds/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Client': '1' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || '无法保存 OPDS 设置');
    state = { available: Boolean(data.available), enabled: Boolean(data.enabled), token: typeof data.token === 'string' ? data.token : '' };
    setNotice(message);
  } catch (error) {
    setNotice(error?.message || '无法保存 OPDS 设置', true);
  } finally {
    busy = false;
    render();
  }
}

toggle?.addEventListener('click', () => {
  if (!state.available || busy) return;
  void save(
    { enabled: !state.enabled },
    state.enabled ? '已停用 OPDS 目录。' : '已启用 OPDS 目录，复制下方地址到阅读软件。',
  );
});
rotate?.addEventListener('click', async () => {
  const confirmed = await confirmAction({
    title: '重置 OPDS 口令',
    message: '重置后旧的目录地址会立即失效，需要在阅读软件中重新添加新的地址。',
    confirmText: '重置口令',
  });
  if (confirmed) void save({ rotate: true }, '已重置口令，请复制新的目录地址。');
});
copyButton?.addEventListener('click', async () => {
  const value = urlInput?.value || '';
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    setNotice('已复制 OPDS 目录地址。');
  } catch {
    setNotice('复制失败，请手动选择地址复制。', true);
  }
});

void load();
