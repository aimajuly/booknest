import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { opendir } from 'node:fs/promises';
import { atomicJson } from './utils.js';
import { fileFormat } from './local-library.js';

const POLL_INTERVAL = 6000;
const MAX_FOLDERS = 10;
const MAX_FILES = 2000;
const MAX_DEPTH = 4;

const cleanMode = value => (value === 'link' ? 'link' : 'copy');
const now = () => new Date().toISOString();

function publicFolder(folder) {
  return {
    id: folder.id,
    path: folder.path,
    mode: folder.mode,
    addedAt: folder.addedAt,
    lastScanAt: folder.lastScanAt || '',
    lastResult: folder.lastResult || null,
    lastError: folder.lastError || '',
  };
}

function sanitizeFolder(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || typeof raw.path !== 'string' || !path.isAbsolute(raw.path)) return null;
  const result = raw.lastResult && typeof raw.lastResult === 'object'
    ? {
      added: Math.max(0, Number(raw.lastResult.added) || 0),
      duplicate: Math.max(0, Number(raw.lastResult.duplicate) || 0),
      failed: Math.max(0, Number(raw.lastResult.failed) || 0),
      at: typeof raw.lastResult.at === 'string' ? raw.lastResult.at : '',
    }
    : null;
  return {
    id: raw.id.slice(0, 80),
    path: raw.path.slice(0, 1024),
    mode: cleanMode(raw.mode),
    addedAt: typeof raw.addedAt === 'string' ? raw.addedAt : now(),
    stamp: typeof raw.stamp === 'string' ? raw.stamp : '',
    lastScanAt: typeof raw.lastScanAt === 'string' ? raw.lastScanAt : '',
    lastResult: result,
    lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 300) : '',
  };
}

// 监视指定文件夹（含最多 4 层子目录）：目录内受支持格式的电子书新增或变更后，
// 复用现有书库导入流程（自动跳过重复内容），由调用方把结果广播给界面。
export async function createLibraryWatch({ dataDir, demo, importer, onChange = () => {} }) {
  const file = path.join(dataDir, 'library-watch.json');
  let state = { version: 1, folders: [] };
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (saved && Array.isArray(saved.folders)) {
      state.folders = saved.folders.map(sanitizeFolder).filter(Boolean).slice(0, MAX_FOLDERS);
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  let closed = false;
  let ticking = false;
  let active = null;

  const snapshot = () => ({ available: !demo, scanning: ticking, folders: state.folders.map(publicFolder) });
  const persist = () => atomicJson(file, { version: 1, folders: state.folders });
  const changed = () => { try { onChange(snapshot()); } catch { /* ignore */ } };

  async function folderStamp(root) {
    const entries = [];
    const pending = [{ dir: root, depth: 0 }];
    let visited = 0;
    while (pending.length && entries.length < MAX_FILES && visited < 400) {
      const { dir, depth } = pending.pop();
      visited++;
      let handle;
      try { handle = await opendir(dir); }
      catch (error) {
        if (depth === 0) throw error;
        continue;
      }
      for await (const item of handle) {
        if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
        if (item.isDirectory()) {
          if (depth < MAX_DEPTH) pending.push({ dir: path.join(dir, item.name), depth: depth + 1 });
          continue;
        }
        if (!item.isFile() || !fileFormat(item.name)) continue;
        const filePath = path.join(dir, item.name);
        try {
          const info = await lstat(filePath);
          if (!info.isFile()) continue;
          entries.push(`${path.relative(root, filePath)}|${info.size}|${Math.round(info.mtimeMs)}`);
          if (entries.length >= MAX_FILES) break;
        } catch { /* 文件可能刚被移走，下次扫描再看 */ }
      }
    }
    entries.sort();
    return { stamp: createHash('sha256').update(entries.join('\n')).digest('hex'), count: entries.length };
  }

  async function scanFolder(folder, { force = false } = {}) {
    if (demo || closed) return;
    let info;
    try { info = await folderStamp(folder.path); }
    catch (error) {
      const message = error?.code === 'ENOENT' ? '目录不存在或已被移动' : '无法读取此目录';
      if (folder.lastError !== message || force) {
        folder.lastError = message;
        await persist().catch(() => {});
        changed();
      }
      return;
    }
    if (!force && folder.stamp === info.stamp && !folder.lastError) return;
    if (importer.isWorking()) return; // 正在手动导入或上一轮入库，稍后自动重试
    if (info.count === 0) {
      folder.stamp = info.stamp;
      folder.lastScanAt = now();
      folder.lastError = '';
      await persist().catch(() => {});
      changed();
      return;
    }
    try {
      const result = await importer.start([folder.path], folder.mode, () => {});
      folder.stamp = info.stamp;
      folder.lastScanAt = now();
      folder.lastError = '';
      folder.lastResult = {
        added: result?.added || 0,
        duplicate: result?.duplicate || 0,
        failed: result?.failed || 0,
        at: folder.lastScanAt,
      };
      await persist().catch(() => {});
      changed();
    } catch (error) {
      const message = String(error?.message || '自动入库失败').slice(0, 300);
      if (/无法开始新的导入任务/.test(message)) return; // 另一个导入任务占用，不改状态也不报错
      folder.lastError = message;
      await persist().catch(() => {});
      changed();
    }
  }

  async function tick() {
    if (closed || demo || ticking) return;
    ticking = true;
    try {
      for (const folder of state.folders.slice()) {
        if (closed) break;
        await scanFolder(folder);
      }
    } finally { ticking = false; }
  }

  function validatePath(input) {
    if (typeof input !== 'string') throw new Error('请选择要监视的文件夹。');
    const value = input.trim();
    if (!value || value.length > 1024 || value.includes('\0') || !path.isAbsolute(value)) throw new Error('请填写本机绝对路径。');
    return path.normalize(value);
  }

  async function add(input = {}) {
    if (demo) throw new Error('演示模式下不支持自动入库，请使用真实书库。');
    const folderPath = validatePath(input.path);
    const info = await lstat(folderPath).catch(() => null);
    if (!info?.isDirectory()) throw new Error('找不到这个文件夹，请确认路径存在且可访问。');
    if (state.folders.length >= MAX_FOLDERS) throw new Error(`最多监视 ${MAX_FOLDERS} 个文件夹。`);
    if (state.folders.some(folder => folder.path.toLowerCase() === folderPath.toLowerCase())) throw new Error('这个文件夹已经在监视列表中。');
    const folder = { id: randomUUID(), path: folderPath, mode: cleanMode(input.mode), addedAt: now(), stamp: '', lastScanAt: '', lastResult: null, lastError: '' };
    state.folders.push(folder);
    await persist();
    changed();
    setTimeout(() => { void tick(); }, 60);
    return snapshot();
  }

  async function remove(input = {}) {
    const id = typeof input.id === 'string' ? input.id : '';
    const next = state.folders.filter(folder => folder.id !== id);
    if (next.length === state.folders.length) throw new Error('找不到要移除的监视目录。');
    state.folders = next;
    await persist();
    changed();
    return snapshot();
  }

  async function scanNow() {
    if (demo) throw new Error('演示模式下不支持自动入库，请使用真实书库。');
    await tick();
    for (const folder of state.folders.slice()) await scanFolder(folder, { force: true });
    return snapshot();
  }

  function close() {
    closed = true;
    clearInterval(interval);
    clearTimeout(initialTimer);
  }

  const initialTimer = setTimeout(() => { void tick(); }, 1500);
  initialTimer.unref?.();
  const interval = setInterval(() => { if (!closed && !demo && state.folders.length) void tick(); }, POLL_INTERVAL);
  interval.unref?.();

  // 从备份导入监视目录：路径无效或重复的跳过；合并模式追加缺少的目录，覆盖模式整体替换。
  async function importFolders(input, { replace = false } = {}) {
    if (!Array.isArray(input)) throw new Error('自动入库目录数据格式无效');
    const incoming = [];
    for (const raw of input) {
      if (!raw || typeof raw !== 'object') continue;
      let folderPath;
      try { folderPath = validatePath(raw.path); } catch { continue; }
      if (incoming.some(folder => folder.path.toLowerCase() === folderPath.toLowerCase())) continue;
      incoming.push({
        id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 80) : randomUUID(),
        path: folderPath,
        mode: cleanMode(raw.mode),
        addedAt: typeof raw.addedAt === 'string' && !Number.isNaN(Date.parse(raw.addedAt)) ? new Date(raw.addedAt).toISOString() : now(),
        stamp: '', lastScanAt: '', lastResult: null, lastError: '',
      });
      if (incoming.length >= MAX_FOLDERS) break;
    }
    if (replace) {
      state.folders = incoming;
    } else {
      const existing = new Set(state.folders.map(folder => folder.path.toLowerCase()));
      const existingIds = new Set(state.folders.map(folder => folder.id));
      for (const folder of incoming) {
        if (existing.has(folder.path.toLowerCase()) || state.folders.length >= MAX_FOLDERS) continue;
        if (existingIds.has(folder.id)) folder.id = randomUUID();
        state.folders.push(folder);
        existing.add(folder.path.toLowerCase());
        existingIds.add(folder.id);
      }
    }
    await persist();
    changed();
    if (!demo && state.folders.length) setTimeout(() => { void tick(); }, 60);
    return { folders: state.folders.length, replaced: replace };
  }

  return { snapshot, add, remove, scanNow, close, importFolders, isWorking: () => Boolean(active) };
}
