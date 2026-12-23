// PDF 应用内阅读器：使用本地打包的 pdfjs-dist 离线渲染页面。
// 支持单页 / 双页布局、适宽 / 适页 / 百分比缩放、旋转、目录、页码跳转与阅读进度。
// 仅在打开 PDF 时动态加载 vendor 运行时，不影响文字书的启动体积。

const VENDOR_ROOT = '/vendor/pdfjs/';
const PREFS_KEY = 'booknest.pdf.prefs';
const ZOOM_MODES = new Set(['fit-width', 'fit-page', 'actual']);
const ZOOM_STEPS = [25, 33, 50, 67, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400];
const MIN_ZOOM = 25;
const MAX_ZOOM = 400;
const SPREAD_GAP = 16;

export const PDF_PREFS_DEFAULTS = Object.freeze({
  layout: 'single',
  zoomMode: 'fit-page',
  zoomPercent: 100,
  rotation: 0,
});

export function sanitizePdfPrefs(input = {}) {
  const raw = input && typeof input === 'object' ? input : {};
  const zoom = Math.round(Number(raw.zoomPercent));
  const rotation = Number(raw.rotation);
  return {
    layout: raw.layout === 'double' ? 'double' : 'single',
    zoomMode: ZOOM_MODES.has(raw.zoomMode) ? raw.zoomMode : 'fit-page',
    zoomPercent: Number.isFinite(zoom) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) : 100,
    rotation: [0, 90, 180, 270].includes(rotation) ? rotation : 0,
  };
}

export function loadPdfPrefs() {
  try {
    return sanitizePdfPrefs(JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'));
  } catch {
    return { ...PDF_PREFS_DEFAULTS };
  }
}

export function savePdfPrefs(prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(sanitizePdfPrefs(prefs))); } catch { /* ignore */ }
}

// 双页布局：封面（第 1 页）单独显示，其后每两页一组；返回当前页所在的可见页（0 起始）。
export function spreadPages(page, total, layout) {
  const target = Math.min(Math.max(0, Math.trunc(Number(page) || 0)), Math.max(0, total - 1));
  if (layout !== 'double' || total <= 1) return [target];
  if (target === 0) return [0];
  const start = target % 2 === 1 ? target : target - 1;
  return start + 1 < total ? [start, start + 1] : [start];
}

export function spreadStartOf(page, total, layout) {
  return spreadPages(page, total, layout)[0];
}

export function nextSpreadPage(page, total, layout) {
  const spread = spreadPages(page, total, layout);
  const next = spread[spread.length - 1] + 1;
  return next < total ? spreadPages(next, total, layout)[0] : null;
}

export function prevSpreadPage(page, total, layout) {
  const spread = spreadPages(page, total, layout);
  if (spread[0] <= 0) return null;
  return spreadPages(spread[0] - 1, total, layout)[0];
}

export function parsePageInput(value, total) {
  const text = String(value ?? '').trim();
  if (!text || !/^\d{1,6}$/.test(text)) return null;
  const page = Number(text);
  if (!Number.isFinite(page) || page < 1 || page > total) return null;
  return page - 1;
}

export function clampZoomPercent(value) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(Number(value) || 100)));
}

export function nextZoomStep(current, direction) {
  const value = Number(current) || 100;
  if (direction > 0) return ZOOM_STEPS.find(step => step > value + 0.5) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find(step => step < value - 0.5) ?? MIN_ZOOM;
}

function outlineTitleAt(outline, page) {
  let title = '';
  for (const entry of outline) {
    if (entry.page <= page) title = entry.title;
    else break;
  }
  return title;
}

export async function createPdfViewer({
  viewport,
  fileUrl,
  prefs,
  initialPage = 0,
  onState = () => {},
  onBusy = () => {},
  onOutline = () => {},
}) {
  const pdfjs = await import(`${VENDOR_ROOT}build/pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${VENDOR_ROOT}build/pdf.worker.min.mjs`;
  const loadingTask = pdfjs.getDocument({
    url: fileUrl,
    cMapUrl: `${VENDOR_ROOT}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${VENDOR_ROOT}standard_fonts/`,
    wasmUrl: `${VENDOR_ROOT}wasm/`,
    iccUrl: `${VENDOR_ROOT}iccs/`,
    isEvalSupported: false,
    enableXfa: false,
  });
  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    try { await loadingTask.destroy(); } catch { /* ignore */ }
    if (error?.name === 'PasswordException') throw new Error('这份 PDF 受密码保护，暂不支持在应用内打开。');
    throw new Error('无法读取这份 PDF：文件可能已损坏，或不是有效的 PDF 文档。');
  }

  const total = doc.numPages;
  const state = {
    ...sanitizePdfPrefs(prefs),
    page: spreadStartOf(initialPage, total, sanitizePdfPrefs(prefs).layout),
    scale: 1,
  };
  let destroyed = false;
  let renderToken = 0;
  let activeTask = null;
  let resizeTimer = 0;
  let outline = [];
  let outlineLoaded = false;
  let busy = false;

  function setBusy(value) {
    const next = Boolean(value);
    if (busy === next) return;
    busy = next;
    onBusy(next);
  }

  function persist() {
    savePdfPrefs(state);
  }

  function spread() {
    return spreadPages(state.page, total, state.layout);
  }

  function effectivePercent(scale = state.scale) {
    return Math.round(scale * 75);
  }

  function snapshot() {
    const visible = spread();
    const last = visible[visible.length - 1];
    return {
      page: state.page,
      total,
      spread: visible,
      percent: total ? (last + 1) / total : 0,
      ratio: total > 1 ? state.page / (total - 1) : 0,
      zoomPercent: effectivePercent(),
      zoomMode: state.zoomMode,
      layout: state.layout,
      rotation: state.rotation,
      atStart: visible[0] <= 0,
      atEnd: last >= total - 1,
    };
  }

  function availableSize() {
    const style = getComputedStyle(viewport);
    const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    return {
      width: Math.max(160, viewport.clientWidth - padX),
      height: Math.max(160, viewport.clientHeight - padY),
    };
  }

  async function measureSpread(pages) {
    const sizes = [];
    for (const index of pages) {
      const page = await doc.getPage(index + 1);
      const base = page.getViewport({ scale: 1, rotation: state.rotation });
      sizes.push({ width: base.width, height: base.height });
    }
    const width = sizes.reduce((sum, size) => sum + size.width, 0) + (pages.length > 1 ? SPREAD_GAP * (pages.length - 1) : 0);
    const height = Math.max(...sizes.map(size => size.height), 1);
    return { width: Math.max(width, 1), height, sizes };
  }

  function scaleFor(mode, base, avail) {
    if (mode === 'fit-width') return avail.width / base.width;
    if (mode === 'fit-page') return Math.min(avail.width / base.width, avail.height / base.height);
    return (state.zoomPercent / 100) * (96 / 72);
  }

  async function renderOne(index, scale, dpr, token) {
    const page = await doc.getPage(index + 1);
    if (token !== renderToken || destroyed) return null;
    const viewportMetrics = page.getViewport({ scale, rotation: state.rotation });
    const cssWidth = Math.max(1, Math.floor(viewportMetrics.width));
    const cssHeight = Math.max(1, Math.floor(viewportMetrics.height));
    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-canvas';
    canvas.width = Math.max(1, Math.floor(cssWidth * dpr));
    canvas.height = Math.max(1, Math.floor(cssHeight * dpr));
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.dataset.page = String(index + 1);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `第 ${index + 1} 页`);
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('无法创建 PDF 画布。');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const task = page.render({
      canvas,
      canvasContext: context,
      viewport: viewportMetrics,
      background: '#ffffff',
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    });
    activeTask = task;
    try {
      await task.promise;
    } catch (error) {
      if (error?.name === 'RenderingCancelledException' || token !== renderToken || destroyed) return null;
      throw error;
    } finally {
      if (activeTask === task) activeTask = null;
    }
    return canvas;
  }

  async function render({ keepScroll = false } = {}) {
    if (destroyed) return;
    const token = ++renderToken;
    if (activeTask) { try { activeTask.cancel(); } catch { /* ignore */ } activeTask = null; }
    setBusy(true);
    try {
      const pages = spreadPages(state.page, total, state.layout);
      const base = await measureSpread(pages);
      if (token !== renderToken || destroyed) return;
      const avail = availableSize();
      const rawScale = scaleFor(state.zoomMode, base, avail);
      const scale = Math.min(8, Math.max(0.1, Number.isFinite(rawScale) ? rawScale : 1));
      state.scale = scale;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const previous = {
        left: viewport.scrollLeft,
        top: viewport.scrollTop,
        width: viewport.scrollWidth || 1,
        height: viewport.scrollHeight || 1,
      };
      const canvases = [];
      for (const index of pages) {
        const canvas = await renderOne(index, scale, dpr, token);
        if (!canvas || token !== renderToken || destroyed) return;
        canvases.push(canvas);
      }
      if (token !== renderToken || destroyed) return;
      const spreadEl = document.createElement('div');
      spreadEl.className = 'pdf-spread';
      spreadEl.dataset.layout = state.layout;
      if (pages.length > 1) spreadEl.classList.add('is-double');
      if (pages.length === 1 && total > 1 && state.layout === 'double' && pages[0] === 0) spreadEl.classList.add('is-cover');
      spreadEl.append(...canvases);
      viewport.replaceChildren(spreadEl);
      if (keepScroll && previous.width > 0) {
        viewport.scrollLeft = Math.round((previous.left / previous.width) * viewport.scrollWidth);
        viewport.scrollTop = Math.round((previous.top / previous.height) * viewport.scrollHeight);
      } else {
        viewport.scrollLeft = 0;
        viewport.scrollTop = 0;
      }
      onState(snapshot());
    } finally {
      if (token === renderToken && !destroyed) setBusy(false);
    }
  }

  async function loadOutline() {
    if (outlineLoaded) return outline;
    outlineLoaded = true;
    let raw = null;
    try { raw = await doc.getOutline(); } catch { raw = null; }
    const collected = [];
    const visit = async (items, depth) => {
      for (const item of items || []) {
        if (destroyed) return;
        let page = null;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') dest = await doc.getDestination(dest);
          if (Array.isArray(dest) && dest[0] !== undefined && dest[0] !== null) {
            // dest[0] 为整数时是页索引；否则是页面对象引用（含 .num 对象号），需交给 getPageIndex 解析
            if (typeof dest[0] === 'number') page = dest[0];
            else page = await doc.getPageIndex(dest[0]);
          }
        } catch { page = null; }
        if (Number.isInteger(page) && page >= 0 && page < total) {
          const title = String(item.title || '').replace(/\s+/g, ' ').trim() || `第 ${page + 1} 页`;
          collected.push({ title, depth: Math.min(5, Math.max(1, depth)), page });
        }
        if (item.items?.length) await visit(item.items, depth + 1);
      }
    };
    await visit(raw, 1);
    collected.sort((a, b) => a.page - b.page);
    outline = collected;
    onOutline(outline.slice());
    return outline;
  }

  async function goToPage(index, { keepScroll = false } = {}) {
    const target = Math.min(total - 1, Math.max(0, Math.trunc(Number(index) || 0)));
    const start = spreadStartOf(target, total, state.layout);
    const changed = start !== state.page;
    state.page = start;
    await render({ keepScroll });
    return changed;
  }

  async function next() {
    const target = nextSpreadPage(state.page, total, state.layout);
    if (target === null) return false;
    state.page = target;
    await render();
    return true;
  }

  async function prev() {
    const target = prevSpreadPage(state.page, total, state.layout);
    if (target === null) return false;
    state.page = target;
    await render();
    return true;
  }

  async function setLayout(layout) {
    const nextLayout = layout === 'double' ? 'double' : 'single';
    if (state.layout === nextLayout) return;
    state.layout = nextLayout;
    state.page = spreadStartOf(state.page, total, state.layout);
    if (state.zoomMode !== 'actual') state.zoomPercent = 100;
    persist();
    await render();
  }

  async function setZoomMode(mode) {
    if (!ZOOM_MODES.has(mode)) return;
    if (mode === 'actual') {
      if (state.zoomMode === 'actual' && state.zoomPercent === 100) return;
      state.zoomPercent = 100;
    } else if (mode === state.zoomMode) {
      return;
    }
    state.zoomMode = mode;
    persist();
    await render({ keepScroll: true });
  }

  async function zoomToPercent(percent, { mode = 'actual' } = {}) {
    state.zoomMode = mode;
    state.zoomPercent = clampZoomPercent(percent);
    persist();
    await render({ keepScroll: true });
  }

  async function zoomStep(direction) {
    const current = state.zoomMode === 'actual' ? state.zoomPercent : effectivePercent();
    const target = nextZoomStep(current, direction);
    await zoomToPercent(target);
  }

  async function setRotation(angle) {
    const rotation = [0, 90, 180, 270].includes(Number(angle)) ? Number(angle) : 0;
    if (state.rotation === rotation) return;
    state.rotation = rotation;
    persist();
    await render({ keepScroll: true });
  }

  async function resetFit() {
    state.zoomMode = 'fit-width';
    state.zoomPercent = 100;
    persist();
    await render({ keepScroll: true });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    renderToken++;
    clearTimeout(resizeTimer);
    if (activeTask) { try { activeTask.cancel(); } catch { /* ignore */ } activeTask = null; }
    observer?.disconnect();
    viewport.replaceChildren();
    try { void loadingTask.destroy(); } catch { /* ignore */ }
    try { void doc?.destroy?.(); } catch { /* ignore */ }
  }

  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(() => {
      if (destroyed) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (!destroyed) void render({ keepScroll: true }).catch(() => {}); }, 90);
    });
    observer.observe(viewport);
  }

  await render();
  void loadOutline().catch(() => {});

  return {
    get total() { return total; },
    get page() { return state.page; },
    get prefs() { return sanitizePdfPrefs(state); },
    spread,
    snapshot,
    effectivePercent,
    goToPage,
    next,
    prev,
    setLayout,
    setZoomMode,
    zoomToPercent,
    zoomStep,
    setRotation,
    resetFit,
    outline: () => outline,
    outlineTitleFor: page => outlineTitleAt(outline, page),
    loadOutline,
    destroy,
  };
}
