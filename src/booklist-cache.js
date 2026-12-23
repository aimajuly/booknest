// 主题书单的磁盘缓存：搜索分页与书单详情按 TTL 复用，应用重启后仍可展示上次结果。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './utils.js';

const MAX_SEARCH_ENTRIES = 60;
const MAX_DETAIL_ENTRIES = 12;
const MAX_DETAIL_BYTES = 4 * 1024 * 1024;

export function createBooklistCache({ dataDir, searchTtl = 10 * 60 * 1000, detailTtl = 30 * 60 * 1000 } = {}) {
  const file = path.join(dataDir, 'booklist-cache.json');
  let data = { version: 1, search: {}, details: {} };
  let loaded = false;
  let saving = Promise.resolve();

  async function ensure() {
    if (loaded) return;
    loaded = true;
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      if (parsed?.version === 1 && parsed.search && typeof parsed.search === 'object' && !Array.isArray(parsed.search)
          && parsed.details && typeof parsed.details === 'object' && !Array.isArray(parsed.details)) {
        data = { version: 1, search: { ...parsed.search }, details: { ...parsed.details } };
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }

  function prune() {
    data.search = Object.fromEntries(Object.entries(data.search).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0)).slice(0, MAX_SEARCH_ENTRIES));
    data.details = Object.fromEntries(Object.entries(data.details).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0)).slice(0, MAX_DETAIL_ENTRIES));
  }

  function persist() {
    prune();
    const task = saving.then(() => atomicJson(file, data));
    saving = task.catch(() => {});
    return task;
  }

  async function getSearch(key) {
    await ensure();
    const record = data.search[key];
    if (!record || !Number.isFinite(record.at) || !record.value) return null;
    if (searchTtl >= 0 && Date.now() - record.at > searchTtl) return null;
    return record.value;
  }

  async function setSearch(key, value) {
    await ensure();
    data.search[key] = { at: Date.now(), value };
    try { await persist(); } catch { /* 缓存写入失败不影响搜索 */ }
  }

  async function getDetail(url, { allowStale = false } = {}) {
    await ensure();
    const record = data.details[url];
    if (!record || !record.entry || typeof record.entry !== 'object' || !Number.isFinite(record.at)) return null;
    if (!allowStale && detailTtl >= 0 && Date.now() - record.at > detailTtl) return null;
    return record.entry;
  }

  async function setDetail(url, entry) {
    await ensure();
    try {
      if (Buffer.byteLength(JSON.stringify(entry)) > MAX_DETAIL_BYTES) return;
    } catch { return; }
    data.details[url] = { at: Date.now(), entry };
    try { await persist(); } catch { /* 缓存写入失败不影响读取 */ }
  }

  async function clear() {
    await ensure();
    data = { version: 1, search: {}, details: {} };
    try { await persist(); } catch { /* ignore */ }
  }

  return { getSearch, setSearch, getDetail, setDetail, clear, file };
}
