// 浮窗阅读：把阅读页作为独立浮窗，而不是手机外壳里的整套应用界面。
// - Electron 桌面端：通过主进程打开真正的系统浮窗（无边框、可拖边角缩放、始终置顶、按桌面大小记忆位置）。
// - 浏览器预览：使用页内浮窗容器（仅加载阅读页），可拖动、拖四角缩放，并始终浮在应用之上。
import { closeReader, isReaderOpen, readerBookId, flushReaderForFloat } from './reader.js';

const FLOAT_KEY = 'booknest.float';
const FLOAT_GEOM_KEY = 'booknest.float.geom';
const FLOAT_DEFAULT = { bg: '#fbf7ef', opacity: 0.88, pinned: true };
const MIN_W = 300;
const MIN_H = 420;

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function sanitizePrefs(input, base = FLOAT_DEFAULT) {
  const source = input && typeof input === 'object' ? input : {};
  const bg = /^#[0-9a-f]{6}$/i.test(source.bg || '') ? String(source.bg).toLowerCase() : base.bg;
  const opacity = Math.round(clampNumber(source.opacity, 0.35, 1, base.opacity) * 100) / 100;
  const pinned = source.pinned === undefined ? base.pinned : Boolean(source.pinned);
  return { bg, opacity, pinned };
}

function readPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(FLOAT_KEY) || 'null');
    if (saved && typeof saved === 'object') return sanitizePrefs(saved);
  } catch { /* 使用默认值 */ }
  return { ...FLOAT_DEFAULT };
}

function writePrefs(prefs) {
  try { localStorage.setItem(FLOAT_KEY, JSON.stringify(sanitizePrefs(prefs))); } catch { /* ignore */ }
}

function hexToRgb(hex) {
  const value = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex : FLOAT_DEFAULT.bg;
  return [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)];
}

function toneFor(hex) {
  const [r, g, b] = hexToRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.52 ? 'dark' : 'light';
}

function applyPrefsToDocument(prefs) {
  const root = document.documentElement;
  const [r, g, b] = hexToRgb(prefs.bg);
  root.style.setProperty('--float-bg-rgb', `${r} ${g} ${b}`);
  root.style.setProperty('--float-opacity', String(prefs.opacity));
  root.dataset.floatTone = toneFor(prefs.bg);
  return { bg: prefs.bg, opacity: prefs.opacity, tone: toneFor(prefs.bg) };
}

function floatWindowMode() {
  return new URLSearchParams(location.search).get('float') === '1';
}

export function installFloating({ view, refresh, toast } = {}) {
  if (floatWindowMode()) return installFloatWindowPage();
  return installParentWindow({ view, refresh, toast });
}

/* ============================================================
   浮窗阅读页（?float=1）：只显示阅读器；处理置顶、底色/不透明度与关闭请求
   ============================================================ */
function installFloatWindowPage() {
  const root = document.documentElement;
  const desktop = window.desktopLibrary;
  const embedded = window.parent && window.parent !== window;
  root.dataset.floatWindow = '1';
  if (embedded) root.dataset.floatEmbed = '1';
  document.body.classList.add('float-window-page');
  // 任务栏与 Alt+Tab 中与主窗口区分开
  if (!embedded) document.title = '浮窗阅读 · BookNest';

  let prefs = readPrefs();
  const pinButton = document.getElementById('reader-pin-toggle');
  const floatGroup = document.getElementById('reader-float-appearance-group');
  const colorButtons = [...document.querySelectorAll('#reader-float-colors [data-float-color]')];
  const colorInput = document.getElementById('reader-float-bg-color');
  const opacityInput = document.getElementById('reader-float-opacity');
  const opacityValue = document.getElementById('reader-float-opacity-value');

  function post(action, extra = {}) {
    if (!embedded) return;
    try { window.parent.postMessage({ type: 'booknest:float', action, ...extra }, location.origin); } catch { /* ignore */ }
  }

  function syncPinUi() {
    if (!pinButton) return;
    pinButton.setAttribute('aria-pressed', String(prefs.pinned));
    pinButton.title = prefs.pinned ? '浮窗已置顶：保持在所有窗口最前（点击取消）' : '置顶浮窗：保持在所有窗口最前';
    pinButton.setAttribute('aria-label', prefs.pinned ? '取消窗口置顶' : '置顶窗口');
  }

  function syncAppearanceControls() {
    for (const button of colorButtons) {
      const selected = String(button.dataset.floatColor || '').toLowerCase() === prefs.bg;
      button.setAttribute('aria-pressed', String(selected));
    }
    if (colorInput) colorInput.value = prefs.bg;
    if (opacityInput) opacityInput.value = String(Math.round(prefs.opacity * 100));
    if (opacityValue) opacityValue.textContent = `${Math.round(prefs.opacity * 100)}%`;
  }

  function applyLocalAppearance() {
    applyPrefsToDocument(prefs);
    syncAppearanceControls();
    syncPinUi();
  }

  applyLocalAppearance();
  if (floatGroup) floatGroup.hidden = false;

  function pushAppearance() {
    writePrefs(prefs);
    applyLocalAppearance();
    if (typeof desktop?.setFloatReaderAppearance === 'function') {
      void desktop.setFloatReaderAppearance({ bg: prefs.bg, opacity: prefs.opacity }).catch(() => {});
    }
    post('appearance', { bg: prefs.bg, opacity: prefs.opacity });
  }

  for (const button of colorButtons) button.addEventListener('click', () => {
    const bg = String(button.dataset.floatColor || '').toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(bg) || bg === prefs.bg) return;
    prefs = { ...prefs, bg };
    pushAppearance();
  });
  colorInput?.addEventListener('input', () => {
    if (!/^#[0-9a-f]{6}$/i.test(colorInput.value)) return;
    prefs = { ...prefs, bg: colorInput.value.toLowerCase() };
    pushAppearance();
  });
  opacityInput?.addEventListener('input', () => {
    prefs = { ...prefs, opacity: Math.round(clampNumber(opacityInput.value, 35, 100, 88)) / 100 };
    pushAppearance();
  });

  pinButton?.addEventListener('click', () => {
    prefs = { ...prefs, pinned: !prefs.pinned };
    writePrefs(prefs);
    syncPinUi();
    if (typeof desktop?.setFloatReaderPinned === 'function') {
      void desktop.setFloatReaderPinned(prefs.pinned).catch(() => {});
    } else {
      post('pin', { pinned: prefs.pinned });
    }
  });

  function requestClose() {
    if (typeof desktop?.closeFloatReader === 'function') {
      void desktop.closeFloatReader().catch(() => {});
      return;
    }
    post('exit');
  }

  window.addEventListener('message', event => {
    if (event.origin !== location.origin || !event.data || event.data.type !== 'booknest:float') return;
    if (event.data.action === 'prefs') {
      prefs = sanitizePrefs({ ...prefs, ...(event.data.prefs || {}) }, prefs);
      applyLocalAppearance();
    }
  });
  window.addEventListener('booknest:toggle-floating', () => requestClose());
  window.addEventListener('booknest:close-float-window', () => requestClose());

  // 关闭按钮与 Esc 在浮窗里意味着关闭浮窗窗口本身
  const closeButton = document.getElementById('reader-close');
  if (closeButton) closeButton.title = '关闭浮窗（Esc）';

  post('ready');
  window.dispatchEvent(new CustomEvent('booknest:float-state', { detail: { floating: true } }));
  return { close: requestClose };
}

/* ============================================================
   主窗口：打开 / 关闭阅读浮窗
   ============================================================ */
function installParentWindow({ refresh, toast } = {}) {
  const desktop = window.desktopLibrary;
  const frame = document.getElementById('floatFrame');
  const iframe = document.getElementById('floatApp');
  const toggleButton = document.getElementById('float-mode-toggle');
  let prefs = readPrefs();
  let open = false;
  let electronFloatOpen = false;
  let geom = null;
  let dragBase = null;
  let resizeBase = null;
  let previousFocus = null;

  function lastBookId() {
    try { return localStorage.getItem('booknest.reader.lastBook') || ''; } catch { return ''; }
  }

  function syncToggle() {
    if (!toggleButton) return;
    const active = open || electronFloatOpen;
    toggleButton.setAttribute('aria-pressed', String(active));
    toggleButton.setAttribute('aria-label', active ? '关闭浮窗阅读' : '浮窗阅读');
    toggleButton.title = active ? '关闭浮窗阅读' : '浮窗阅读（手机大小的独立浮窗，可置顶、拖角缩放）';
  }

  function prefsForFrame() {
    return { bg: prefs.bg, opacity: prefs.opacity, pinned: prefs.pinned };
  }

  function postToFrame(data) {
    if (!iframe?.contentWindow) return;
    try { iframe.contentWindow.postMessage({ type: 'booknest:float', ...data }, location.origin); } catch { /* ignore */ }
  }

  /* ---------- 浏览器 fallback：窗口位置与尺寸 ---------- */
  function readGeometry() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(FLOAT_GEOM_KEY) || 'null'); } catch { saved = null; }
    const width = Math.max(MIN_W, Math.min(520, Number(saved?.w) || 392));
    const height = Math.max(MIN_H, Math.min(960, Number(saved?.h) || 780));
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(width, Math.max(MIN_W, vw - 16));
    const h = Math.min(height, Math.max(MIN_H, vh - 16));
    const x = Number.isFinite(Number(saved?.x)) ? Number(saved.x) : vw - w - 24;
    const y = Number.isFinite(Number(saved?.y)) ? Number(saved.y) : Math.round((vh - h) / 2);
    return { x, y, w, h };
  }

  function clampGeom(input) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.max(MIN_W, Math.min(Math.max(MIN_W, vw - 16), Math.round(input.w)));
    const h = Math.max(MIN_H, Math.min(Math.max(MIN_H, vh - 16), Math.round(input.h)));
    const minX = Math.min(8, vw - w - 8), maxX = Math.max(8, vw - w - 8);
    const minY = Math.min(8, vh - h - 8), maxY = Math.max(8, vh - h - 8);
    return {
      x: Math.round(Math.min(maxX, Math.max(minX, input.x))),
      y: Math.round(Math.min(maxY, Math.max(minY, input.y))),
      w, h,
    };
  }

  function applyGeom() {
    if (!frame || !geom) return;
    geom = clampGeom(geom);
    frame.style.setProperty('--float-x', `${geom.x}px`);
    frame.style.setProperty('--float-y', `${geom.y}px`);
    frame.style.setProperty('--float-w', `${geom.w}px`);
    frame.style.setProperty('--float-h', `${geom.h}px`);
  }

  function saveGeom() {
    if (!geom) return;
    try { localStorage.setItem(FLOAT_GEOM_KEY, JSON.stringify(geom)); } catch { /* ignore */ }
  }

  function syncFramePrefs() {
    applyPrefsToDocument(prefs);
  }

  /* ---------- 打开 / 关闭 ---------- */
  async function openFloating() {
    let bookId = '';
    if (isReaderOpen()) {
      bookId = readerBookId();
      try { await flushReaderForFloat(); } catch { /* ignore */ }
      closeReader({ silent: true });
    }
    if (!bookId) bookId = lastBookId();
    if (!bookId) {
      if (typeof toast === 'function') toast('先打开一本书开始阅读，再使用浮窗阅读');
      return;
    }
    if (typeof desktop?.openFloatReader === 'function') {
      try {
        const result = await desktop.openFloatReader({ bookId, prefs: prefsForFrame() });
        if (result && result.ok === false) throw new Error(result.error || '无法打开浮窗');
        electronFloatOpen = true;
        syncToggle();
        if (typeof toast === 'function') toast('已在浮窗中继续阅读（可置顶、拖动边角调整大小）');
      } catch (error) {
        if (typeof toast === 'function') toast(error?.message || '无法打开浮窗阅读');
      }
      return;
    }
    if (!frame || !iframe || open) return;
    open = true;
    previousFocus = document.activeElement;
    geom = readGeometry();
    document.body.classList.add('floating-mode');
    frame.hidden = false;
    applyGeom();
    syncFramePrefs();
    syncToggle();
    const params = new URLSearchParams({ float: '1', openBook: bookId, t: String(Date.now()) });
    iframe.addEventListener('load', () => {
      postToFrame({ action: 'prefs', prefs: prefsForFrame() });
      iframe.focus({ preventScroll: true });
    }, { once: true });
    iframe.src = `/?${params.toString()}`;
    if (typeof toast === 'function') toast('已打开浮窗阅读（拖动顶部可移动，拖四角可缩放）');
  }

  function closeFloating({ silent = false } = {}) {
    if (!open) return;
    open = false;
    dragBase = null;
    resizeBase = null;
    saveGeom();
    if (frame) frame.hidden = true;
    if (iframe) iframe.src = 'about:blank';
    document.body.classList.remove('floating-mode');
    syncToggle();
    const target = previousFocus?.isConnected ? previousFocus : null;
    previousFocus = null;
    target?.focus?.({ preventScroll: true });
    if (typeof refresh === 'function') void refresh();
    window.dispatchEvent(new Event('library:update'));
    if (!silent && typeof toast === 'function') toast('已关闭浮窗阅读');
  }

  /* ---------- 顶栏按钮与阅读器内浮窗按钮 ---------- */
  async function toggleFloating() {
    if (open) { closeFloating(); return; }
    if (electronFloatOpen) {
      if (typeof desktop?.closeFloatReader === 'function') {
        try { await desktop.closeFloatReader(); } catch { /* ignore */ }
      }
      return;
    }
    await openFloating();
  }

  toggleButton?.addEventListener('click', () => { void toggleFloating(); });
  window.addEventListener('booknest:toggle-floating', () => { void toggleFloating(); });

  if (typeof desktop?.onFloatReaderClosed === 'function') {
    desktop.onFloatReaderClosed(() => {
      electronFloatOpen = false;
      syncToggle();
      if (typeof refresh === 'function') void refresh();
      window.dispatchEvent(new Event('library:update'));
    });
  }

  /* ---------- fallback 窗口拖动 ---------- */
  const dragHandle = document.getElementById('float-window-drag');
  dragHandle?.addEventListener('pointerdown', event => {
    if (!open || event.button !== 0) return;
    dragBase = { px: event.clientX, py: event.clientY, geom: { ...geom } };
    dragHandle.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });
  dragHandle?.addEventListener('pointermove', event => {
    if (!dragBase) return;
    geom = { ...dragBase.geom, x: dragBase.geom.x + event.clientX - dragBase.px, y: dragBase.geom.y + event.clientY - dragBase.py };
    applyGeom();
  });
  const endDrag = event => {
    if (!dragBase) return;
    dragBase = null;
    try { dragHandle.releasePointerCapture?.(event.pointerId); } catch { /* ignore */ }
    saveGeom();
  };
  dragHandle?.addEventListener('pointerup', endDrag);
  dragHandle?.addEventListener('pointercancel', endDrag);

  /* ---------- fallback 四角缩放 ---------- */
  for (const handle of frame ? frame.querySelectorAll('[data-float-resize]') : []) {
    const dir = handle.dataset.floatResize || 'se';
    handle.addEventListener('pointerdown', event => {
      if (!open || event.button !== 0) return;
      resizeBase = { dir, px: event.clientX, py: event.clientY, geom: { ...geom } };
      handle.setPointerCapture?.(event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    });
    handle.addEventListener('pointermove', event => {
      if (!resizeBase) return;
      const dx = event.clientX - resizeBase.px;
      const dy = event.clientY - resizeBase.py;
      const base = resizeBase.geom;
      const next = { ...base };
      if (dir.includes('e')) next.w = base.w + dx;
      if (dir.includes('s')) next.h = base.h + dy;
      if (dir.includes('w')) {
        const w = Math.max(MIN_W, base.w - dx);
        next.x = base.x + (base.w - w);
        next.w = w;
      }
      if (dir.includes('n')) {
        const h = Math.max(MIN_H, base.h - dy);
        next.y = base.y + (base.h - h);
        next.h = h;
      }
      geom = clampGeom(next);
      applyGeom();
    });
    const endResize = event => {
      if (!resizeBase) return;
      resizeBase = null;
      try { handle.releasePointerCapture?.(event.pointerId); } catch { /* ignore */ }
      saveGeom();
    };
    handle.addEventListener('pointerup', endResize);
    handle.addEventListener('pointercancel', endResize);
  }

  /* ---------- fallback 与浮窗页通信 ---------- */
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || !iframe?.contentWindow || event.source !== iframe.contentWindow) return;
    const data = event.data;
    if (!data || data.type !== 'booknest:float') return;
    if (data.action === 'exit') { closeFloating(); return; }
    if (data.action === 'ready') { postToFrame({ action: 'prefs', prefs: prefsForFrame() }); return; }
    if (data.action === 'pin') {
      prefs = sanitizePrefs({ ...prefs, pinned: data.pinned !== false });
      writePrefs(prefs);
      postToFrame({ action: 'prefs', prefs: prefsForFrame() });
      return;
    }
    if (data.action === 'appearance') {
      prefs = sanitizePrefs({ ...prefs, bg: data.bg ?? prefs.bg, opacity: data.opacity ?? prefs.opacity });
      writePrefs(prefs);
      syncFramePrefs();
    }
  });

  window.addEventListener('resize', () => { if (open) applyGeom(); });

  prefs = readPrefs();
  syncFramePrefs();
  syncToggle();
  return { openFloating, closeFloating, toggleFloating };
}
