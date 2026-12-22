// 备份与恢复 + 诊断包：
// - 备份 zip 只包含书库索引与阅读数据（进度 / 书签 / 笔记 / 状态 / 收藏 / 标签）、阅读统计、
//   智能书架、自动入库目录；不包含账号、Cookie、浏览器配置、AI / WebDAV / 传书凭据、日志与电子书文件。
// - 恢复支持「合并」（按时间取新 / 追加缺少项）与「覆盖」（整体替换）两种模式，立即写入内存与磁盘。
// - 诊断包包含环境信息、脱敏诊断报告、运行状态与最近日志，用于排查问题。
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import yazl from 'yazl';

const BACKUP_FORMAT = 'booknest-backup';
const BACKUP_VERSION = 1;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_ENTRY_BYTES = 40 * 1024 * 1024;
const MAX_ENTRIES = 64;
const LOG_TAIL_BYTES = 256 * 1024;

const DATA_FILES = [
  'reader-state.json',
  'reading-stats.json',
  'library-shelves.json',
  'library-watch.json',
  'local-library.json',
];

const EXCLUDED = [
  '账号与站点登录状态（account.json、site-cookies.json、browser-profile/）',
  'AI / WebDAV / 传书凭据（ai-settings.json、webdav.json、transfers.json、mcp-connection.json）',
  '日志、封面缓存与上传暂存（logs/、cover-cache/、import-uploads/）',
  '下载或导入的电子书文件本身',
];

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function zipBuffer(entries) {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const [name, value] of entries) {
      const data = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
      zip.addBuffer(data, name, { mtime: new Date(), mode: 0o100644 });
    }
    const chunks = [];
    zip.outputStream.on('data', chunk => chunks.push(chunk));
    zip.outputStream.on('error', reject);
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.end();
  });
}

async function readZipEntries(file) {
  const zip = await yauzl.openPromise(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true });
  const entries = new Map();
  try {
    let count = 0;
    for await (const entry of zip.eachEntry()) {
      if (++count > MAX_ENTRIES) throw new Error('备份压缩包内文件过多');
      const name = entry.fileName;
      const allowed = name === 'manifest.json' || /^data\/[a-z-]+\.json$/.test(name);
      if (!allowed || !entry.uncompressedSize || entry.uncompressedSize > MAX_ENTRY_BYTES) continue;
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      let bytes = 0;
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > MAX_ENTRY_BYTES) throw new Error('备份压缩包内容过大');
        chunks.push(chunk);
      }
      entries.set(name, Buffer.concat(chunks, bytes));
    }
    return entries;
  } finally {
    try { zip.close(); } catch { /* ignore */ }
  }
}

function parseJson(buffer, label) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new Error(`备份中的 ${label} 不是有效的 JSON 文件`);
  }
}

export function createBackupService({
  dataDir, version = '', appId = '', readerStore, readingStats, libraryShelves, libraryWatch, library,
  getDiagnostics = async () => ({}),
}) {
  const tempRoot = path.join(dataDir, 'backup-tmp');

  async function buildBackup() {
    const data = {
      'data/reader-state.json': readerStore.exportState(),
      'data/reading-stats.json': readingStats.exportData(),
      'data/library-shelves.json': { version: 1, ...libraryShelves.snapshot() },
      'data/library-watch.json': {
        version: 1,
        folders: libraryWatch.snapshot().folders.map(folder => ({
          id: folder.id, path: folder.path, mode: folder.mode, addedAt: folder.addedAt,
        })),
      },
      'data/local-library.json': library.exportIndex(),
    };
    const files = [];
    const zipEntries = [];
    for (const name of DATA_FILES) {
      const buffer = Buffer.from(JSON.stringify(data[`data/${name}`], null, 2), 'utf8');
      files.push({ name: `data/${name}`, bytes: buffer.length, sha256: sha256(buffer) });
      zipEntries.push([`data/${name}`, buffer]);
    }
    const state = data['data/reader-state.json'];
    const books = Object.keys(state.books || {}).length;
    let notes = 0, bookmarks = 0;
    for (const book of Object.values(state.books || {})) {
      notes += book.notes?.length || 0;
      bookmarks += book.bookmarks?.length || 0;
    }
    const manifest = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      app: appId,
      appVersion: version,
      createdAt: new Date().toISOString(),
      summary: {
        books, notes, bookmarks,
        shelves: libraryShelves.snapshot().shelves.length,
        watchFolders: libraryWatch.snapshot().folders.length,
        statsDays: Object.keys(data['data/reading-stats.json'].days || {}).length,
      },
      excluded: EXCLUDED,
      files,
    };
    zipEntries.unshift(['manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')]);
    const buffer = await zipBuffer(zipEntries);
    return { filename: `booknest-backup-${new Date().toISOString().slice(0, 10)}.zip`, buffer, manifest };
  }

  async function restoreStream(stream, { mode = 'merge' } = {}) {
    const replace = mode === 'replace';
    await mkdir(tempRoot, { recursive: true });
    const temp = path.join(tempRoot, `restore-${randomUUID()}.zip`);
    let bytes = 0;
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_UPLOAD_BYTES) callback(new Error('备份文件不能超过 50 MB'));
        else callback(null, chunk);
      },
    });
    try {
      await pipeline(stream, counter, createWriteStream(temp, { mode: 0o600 }));
      if (!bytes) throw new Error('备份文件为空');
      let entries;
      try { entries = await readZipEntries(temp); }
      catch (error) {
        if (/^备份/.test(String(error?.message || ''))) throw error;
        throw new Error('无法读取备份压缩包，请确认文件是有效的 ZIP 备份');
      }
      const manifestBuffer = entries.get('manifest.json');
      if (!manifestBuffer) throw new Error('不是有效的 BookNest 备份文件（缺少 manifest.json）');
      const manifest = parseJson(manifestBuffer, 'manifest.json');
      if (manifest?.format !== BACKUP_FORMAT || manifest.version !== BACKUP_VERSION) {
        throw new Error('不是有效的 BookNest 备份文件，或备份版本不受支持');
      }
      const verified = [];
      for (const file of Array.isArray(manifest.files) ? manifest.files : []) {
        if (!DATA_FILES.some(name => file?.name === `data/${name}`)) continue;
        const buffer = entries.get(file.name);
        if (!buffer) throw new Error(`备份文件不完整：缺少 ${file.name}`);
        if (typeof file.sha256 === 'string' && file.sha256 && sha256(buffer) !== file.sha256) {
          throw new Error(`备份文件校验失败：${file.name} 可能已损坏`);
        }
        verified.push(file.name);
      }
      if (!verified.length) throw new Error('备份文件中没有可恢复的数据');
      const data = {};
      for (const name of verified) {
        const short = name.slice('data/'.length);
        data[short] = parseJson(entries.get(name), name);
      }
      const result = { mode: replace ? 'replace' : 'merge', reader: null, stats: null, shelves: null, watch: null, library: null };
      if (data['reader-state.json']) {
        const outcome = await readerStore.importState(data['reader-state.json'], { replace });
        if (outcome?.invalid) throw new Error('备份中的阅读数据格式无效');
        result.reader = { counts: outcome?.counts || null, changed: outcome?.localChanged !== false };
      }
      if (data['reading-stats.json']) result.stats = await readingStats.importData(data['reading-stats.json'], { replace });
      if (data['library-shelves.json']) {
        if (!Array.isArray(data['library-shelves.json']?.shelves)) throw new Error('备份中的智能书架数据格式无效');
        result.shelves = await libraryShelves.importShelves(data['library-shelves.json'].shelves, { replace });
      }
      if (data['library-watch.json']) {
        if (!Array.isArray(data['library-watch.json']?.folders)) throw new Error('备份中的自动入库目录数据格式无效');
        result.watch = await libraryWatch.importFolders(data['library-watch.json'].folders, { replace });
      }
      if (data['local-library.json']) result.library = await library.importIndex(data['local-library.json'], { replace });
      return {
        ok: true,
        mode: result.mode,
        createdAt: typeof manifest.createdAt === 'string' ? manifest.createdAt : '',
        appVersion: typeof manifest.appVersion === 'string' ? manifest.appVersion : '',
        files: verified,
        result,
      };
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
  }

  async function buildDiagnostics() {
    const extra = await getDiagnostics().catch(() => ({}));
    const status = extra.status && typeof extra.status === 'object' ? extra.status : {};
    const environment = {
      generatedAt: new Date().toISOString(),
      app: appId,
      appVersion: version,
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      node: process.version,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dataDir: path.basename(dataDir),
    };
    let logs = '';
    try {
      const logFile = path.join(dataDir, 'logs', 'runtime.jsonl');
      const info = await stat(logFile);
      const start = Math.max(0, info.size - LOG_TAIL_BYTES);
      const content = await readFile(logFile);
      logs = content.subarray(start).toString('utf8');
      if (start > 0) logs = logs.slice(Math.max(0, logs.indexOf('\n') + 1));
    } catch { logs = ''; }
    const entries = [
      ['environment.json', JSON.stringify(environment, null, 2)],
      ['status.json', JSON.stringify(status, null, 2)],
      ['diagnostics-report.txt', typeof extra.report === 'string' ? extra.report : '（未生成诊断报告）'],
      ['logs/runtime.jsonl', logs || '（暂无运行日志）'],
    ];
    const buffer = await zipBuffer(entries);
    return { filename: `booknest-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`, buffer };
  }

  return { buildBackup, restoreStream, buildDiagnostics };
}
