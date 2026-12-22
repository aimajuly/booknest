// 界面外观偏好（主题、书库/搜索视图布局）：本地持久化并支持随 WebDAV 按更新时间合并。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './utils.js';

export const APPEARANCE_LAYOUTS = new Set(['cover', 'grid', 'list']);

function isoOr(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

function clean(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  if (input.theme === 'light' || input.theme === 'dark') out.theme = input.theme;
  if (APPEARANCE_LAYOUTS.has(input.libraryLayout)) out.libraryLayout = input.libraryLayout;
  if (APPEARANCE_LAYOUTS.has(input.searchLayout)) out.searchLayout = input.searchLayout;
  out.updatedAt = isoOr(input.updatedAt);
  return out;
}

function fileRecord(value) {
  return {
    theme: value.theme,
    libraryLayout: value.libraryLayout,
    ...(value.searchLayout ? { searchLayout: value.searchLayout } : {}),
    ...(value.updatedAt ? { updatedAt: value.updatedAt } : {}),
  };
}

function stateRecord(value) {
  return {
    theme: value.theme === 'dark' ? 'dark' : 'light',
    libraryLayout: APPEARANCE_LAYOUTS.has(value.libraryLayout) ? value.libraryLayout : 'cover',
    ...(APPEARANCE_LAYOUTS.has(value.searchLayout) ? { searchLayout: value.searchLayout } : {}),
    updatedAt: isoOr(value.updatedAt),
  };
}

function canonical(value = {}) {
  return JSON.stringify([
    value.theme === 'dark' ? 'dark' : 'light',
    APPEARANCE_LAYOUTS.has(value.libraryLayout) ? value.libraryLayout : 'cover',
    APPEARANCE_LAYOUTS.has(value.searchLayout) ? value.searchLayout : '',
    isoOr(value.updatedAt),
  ]);
}

export async function createAppearanceStore({ dataDir, onThemeChange = () => {} }) {
  const file = path.join(dataDir, 'appearance.json');
  let state = { theme: 'light', libraryLayout: 'cover', updatedAt: '' };
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (saved && typeof saved === 'object') {
      if (saved.theme === 'dark') state.theme = 'dark';
      if (APPEARANCE_LAYOUTS.has(saved.libraryLayout)) state.libraryLayout = saved.libraryLayout;
      if (APPEARANCE_LAYOUTS.has(saved.searchLayout)) state.searchLayout = saved.searchLayout;
      state.updatedAt = isoOr(saved.updatedAt);
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) console.warn('无法读取外观设置：', error.code);
  }
  onThemeChange(state.theme);
  let saves = Promise.resolve();

  function current() {
    return {
      theme: state.theme,
      libraryLayout: state.libraryLayout,
      ...(state.searchLayout ? { searchLayout: state.searchLayout } : {}),
    };
  }

  function payload() {
    return { version: 1, ...current(), updatedAt: state.updatedAt || '' };
  }

  function save(update = {}) {
    const task = saves.then(async () => {
      const next = { ...state };
      if (update.theme === 'light' || update.theme === 'dark') next.theme = update.theme;
      if (APPEARANCE_LAYOUTS.has(update.libraryLayout)) next.libraryLayout = update.libraryLayout;
      if (APPEARANCE_LAYOUTS.has(update.searchLayout)) next.searchLayout = update.searchLayout;
      const themeChanged = next.theme !== state.theme;
      if (canonical({ ...next, updatedAt: '' }) !== canonical({ ...state, updatedAt: '' })) {
        next.updatedAt = new Date().toISOString();
        await atomicJson(file, fileRecord(next));
        state = next;
        if (themeChanged) onThemeChange(next.theme);
      }
      return current();
    });
    saves = task.catch(() => {});
    return task;
  }

  // 与远端外观偏好合并：整组偏好按 updatedAt 取新；没有写入时间的远端值忽略。
  async function mergeRemote(remoteInput) {
    const localCanonical = canonical(state);
    let remote = null;
    if (remoteInput !== null && remoteInput !== undefined) {
      remote = clean(remoteInput);
      if (!remote) return { invalid: true };
      if (!remote.updatedAt) remote = null;
    }
    if (remote && (!state.updatedAt || remote.updatedAt > state.updatedAt)) {
      const next = stateRecord({
        theme: remote.theme ?? state.theme,
        libraryLayout: remote.libraryLayout ?? state.libraryLayout,
        searchLayout: remote.searchLayout ?? state.searchLayout,
        updatedAt: remote.updatedAt,
      });
      const themeChanged = next.theme !== state.theme;
      await atomicJson(file, fileRecord(next));
      state = next;
      if (themeChanged) onThemeChange(next.theme);
    }
    const merged = payload();
    const remoteCanonical = remote ? canonical(remote) : canonical({ theme: 'light', libraryLayout: 'cover', searchLayout: '', updatedAt: '' });
    const mergedCanonical = canonical(merged);
    return {
      invalid: false,
      localChanged: mergedCanonical !== localCanonical,
      remoteChanged: mergedCanonical !== remoteCanonical,
      payload: merged,
    };
  }

  return { current, payload, save, mergeRemote };
}
