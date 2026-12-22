// 书库体检：只读统计重复/多格式、失效文件、存储占用与可清理缓存；
// 文件重定位复用 local-library 的格式校验，缓存清理只触碰 dataDir 下白名单目录。
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

export const CACHE_TARGETS = [
  { id: 'cover-cache', label: '封面缓存', description: '从电子书提取的封面缩略图；清理后再次查看封面时会重新生成。' },
  { id: 'fulltext', label: '全文检索索引', description: '按需生成的正文检索缓存；清理后首次全文搜索会重新建立。' },
  { id: 'import-uploads', label: '未完成的上传导入', description: '浏览器上传后尚未提交的临时文件；清理后需要重新上传未完成的书籍。' },
];
const MAX_WALK = 50000;

function cleanKey(value) {
  return String(value ?? '').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

// 归组键：书名（去掉空白与标点）。书名缺失时退回到去掉扩展名的文件名。
export function healthGroupKey(entry = {}) {
  const title = cleanKey(entry.title);
  if (title) return title;
  const filename = String(entry.filename || '').replace(/\.[^.]+$/, '');
  return cleanKey(filename);
}

export function groupHealthDuplicates(entries = []) {
  const buckets = new Map();
  for (const entry of entries) {
    const key = healthGroupKey(entry);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(entry);
  }
  const groups = [];
  for (const [key, list] of buckets) {
    if (list.length < 2) continue;
    const formats = [...new Set(list.map(item => item.format).filter(Boolean))];
    groups.push({
      key,
      title: list.find(item => item.title)?.title || list[0].filename || '未命名书籍',
      authors: [...new Set(list.map(item => item.author).filter(Boolean))],
      count: list.length,
      formats,
      sameFormatDuplicate: list.length > formats.length,
      availableCount: list.filter(item => item.availability === 'available').length,
      totalBytes: list.reduce((sum, item) => sum + Math.max(0, Number(item.bytes) || 0), 0),
      items: list.map(item => ({
        id: item.id, title: item.title || '', author: item.author || '', format: item.format || '',
        availability: item.availability || 'unknown', bytes: Math.max(0, Number(item.bytes) || 0),
        filename: item.filename || '', addedAt: item.addedAt || '',
      })),
    });
  }
  groups.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  return groups;
}

export function summarizeHealthStorage(entries = []) {
  let totalBytes = 0;
  let files = 0;
  const byFormat = new Map();
  for (const entry of entries) {
    if (entry.availability !== 'available') continue;
    const bytes = Math.max(0, Number(entry.bytes) || 0);
    const format = entry.format || 'OTHER';
    const row = byFormat.get(format) || { format, count: 0, bytes: 0 };
    row.count += 1;
    row.bytes += bytes;
    byFormat.set(format, row);
    totalBytes += bytes;
    files += 1;
  }
  return {
    totalBytes,
    files,
    byFormat: [...byFormat.values()].sort((a, b) => b.bytes - a.bytes || a.format.localeCompare(b.format)),
  };
}

export async function directoryUsage(directory) {
  let bytes = 0;
  let files = 0;
  let visited = 0;
  async function walk(dir, depth) {
    if (depth > 8 || visited > MAX_WALK) return;
    let items;
    try { items = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (visited > MAX_WALK) return;
      if (item.isSymbolicLink()) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) { await walk(full, depth + 1); continue; }
      if (!item.isFile()) continue;
      try {
        const info = await stat(full);
        bytes += info.size;
        files += 1;
        visited += 1;
      } catch { /* 文件可能刚被删除 */ }
    }
  }
  try {
    const info = await stat(directory);
    if (!info.isDirectory()) return { exists: false, bytes: 0, files: 0 };
  } catch {
    return { exists: false, bytes: 0, files: 0 };
  }
  await walk(directory, 0);
  return { exists: true, bytes, files };
}

export function createLibraryHealth({ dataDir, library }) {
  async function cacheRows() {
    const rows = [];
    for (const target of CACHE_TARGETS) {
      const usage = await directoryUsage(path.join(dataDir, target.id));
      rows.push({
        id: target.id, label: target.label, description: target.description,
        clearable: true, bytes: usage.bytes, files: usage.files,
      });
    }
    return rows;
  }

  async function report() {
    const entries = await library.healthEntries();
    const duplicates = groupHealthDuplicates(entries);
    const missing = entries
      .filter(entry => entry.availability !== 'available')
      .map(entry => ({
        id: entry.id, title: entry.title || '', author: entry.author || '', format: entry.format || '',
        filename: entry.filename || '', availability: entry.availability || 'missing',
      }))
      .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true, sensitivity: 'base' }));
    const storage = summarizeHealthStorage(entries);
    const caches = await cacheRows();
    const duplicateItems = duplicates.reduce((sum, group) => sum + group.count, 0);
    return {
      generatedAt: new Date().toISOString(),
      summary: {
        total: entries.length,
        available: storage.files,
        missing: missing.length,
        duplicateGroups: duplicates.length,
        duplicateItems,
        sameFormatGroups: duplicates.filter(group => group.sameFormatDuplicate).length,
        storageBytes: storage.totalBytes,
        cacheBytes: caches.reduce((sum, item) => sum + item.bytes, 0),
      },
      duplicates,
      missing,
      storage: { ...storage, caches },
    };
  }

  async function clearCaches(input = {}) {
    const requested = Array.isArray(input?.targets) ? input.targets : [];
    const selected = CACHE_TARGETS.filter(target => requested.includes(target.id));
    if (!selected.length) throw new Error('请选择要清理的缓存');
    let freedBytes = 0;
    let deletedFiles = 0;
    const cleared = [];
    for (const target of selected) {
      const dir = path.join(dataDir, target.id);
      const usage = await directoryUsage(dir);
      if (usage.exists) {
        await rm(dir, { recursive: true, force: true });
        freedBytes += usage.bytes;
        deletedFiles += usage.files;
      }
      cleared.push(target.id);
    }
    return { cleared, freedBytes, deletedFiles };
  }

  async function relink(input = {}) {
    const result = await library.relinkMissing(input?.directory);
    return result;
  }

  return { report, clearCaches, relink };
}
