import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileFormat } from './local-library.js';

const BATCH_ID = /^[a-f0-9-]{36}$/i;
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_NAME_LENGTH = 500;
const MAX_DEPTH = 8;

function safeRelative(name) {
  if (typeof name !== 'string') throw new Error('文件名无效');
  const normalized = name.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.length > MAX_NAME_LENGTH) throw new Error('文件名过长或为空');
  const parts = normalized.split('/').filter(Boolean);
  if (!parts.length || parts.length > MAX_DEPTH) throw new Error('文件路径层级过深');
  for (const part of parts) {
    if (part === '.' || part === '..' || part.startsWith('.') || part.length > 200
      || /[\u0000-\u001f\u007f<>:"|?*]/u.test(part)) {
      throw new Error('文件名包含不支持的字符');
    }
  }
  const basename = parts[parts.length - 1];
  if (!fileFormat(basename)) throw new Error('不支持导入此文件格式：' + basename);
  return parts;
}

async function uniqueTarget(target) {
  for (let i = 1; i <= 1000; i++) {
    const candidate = i === 1 ? target : (() => {
      const { dir, name, ext } = path.parse(target);
      return path.join(dir, `${name} (${i})${ext}`);
    })();
    const exists = await stat(candidate).then(() => true, () => false);
    if (!exists) return candidate;
  }
  throw new Error('同一批次中同名文件过多');
}

// 浏览器端导入：先把文件按批次上传到数据目录下的临时文件夹，提交后复用现有书库导入器
// （扫描、去重、复制到「本地导入」目录），完成后清理临时文件。只支持复制模式，避免关联到会被删除的临时文件。
export async function createLibraryUploadImport({ dataDir, demo, importer }) {
  const root = path.join(dataDir, 'import-uploads');
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });

  async function stage(batch, name, stream) {
    if (demo) throw new Error('演示模式不支持导入本地书籍。');
    if (typeof batch !== 'string' || !BATCH_ID.test(batch)) throw new Error('上传批次无效');
    const parts = safeRelative(name);
    const dir = path.join(root, batch);
    const folder = path.dirname(path.join(dir, ...parts));
    await mkdir(folder, { recursive: true });
    const target = await uniqueTarget(path.join(dir, ...parts));
    let bytes = 0;
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_FILE_BYTES) callback(new Error('单个文件不能超过 2 GB'));
        else callback(null, chunk);
      },
    });
    try {
      await pipeline(stream, counter, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
      if (!bytes) throw new Error('文件内容为空');
      return { name: parts.join('/'), bytes };
    } catch (error) {
      await rm(target, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function commit(input = {}, onProgress = () => {}) {
    if (demo) throw new Error('演示模式不支持导入本地书籍。');
    const batch = typeof input.batch === 'string' ? input.batch : '';
    if (!BATCH_ID.test(batch)) throw new Error('上传批次无效');
    if (input.mode === 'link') throw new Error('浏览器上传的书籍只能复制到书库目录。');
    if (importer.isWorking()) throw new Error('当前有导入任务正在进行，请稍后再试。');
    const dir = path.join(root, batch);
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory()) throw new Error('找不到已上传的文件，请重新选择。');
    try {
      return await importer.start([dir], 'copy', onProgress);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function discard(batch) {
    if (typeof batch !== 'string' || !BATCH_ID.test(batch)) return;
    await rm(path.join(root, batch), { recursive: true, force: true }).catch(() => {});
  }

  const cleanup = () => rm(root, { recursive: true, force: true }).catch(() => {});
  return { stage, commit, discard, cleanup };
}
