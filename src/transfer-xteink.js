import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { Agent, request } from 'node:http';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeText } from './reader-content.js';

const formats = new Set(['EPUB', 'TXT']);
const deviceTimeout = 5000;
const uploadTimeout = 600000;
const idleTimeout = 30000;
const responseLimit = 512 * 1024;
const maxTxtBytes = 32 * 1024 * 1024;
const disconnected = '无法连接阅星瞳。请确认电脑与设备在同一 Wi-Fi、设备已打开「电脑传书」，且地址正确。';
const incompatible = '此地址未返回可识别的阅星瞳设备信息。请检查设备地址，或在设备上重新进入「电脑传书」。';
const unconfirmed = '阅星瞳未确认文件已写入。请先在设备的「文件夹」中检查，再决定是否重发。';
const rejected = '阅星瞳拒绝上传。请检查设备存储空间或目标目录是否存在后重试。';

function isPrivateAddress(hostname) {
  const address = hostname.replace(/^\[|\]$/g, '');
  if (isIP(address) === 6) return /^f[cd]/i.test(address);
  if (isIP(address) !== 4) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

function isDeviceHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'e-paper.local' || host === 'e-paper.local.' || isPrivateAddress(hostname);
}

export function normalizeXteinkDir(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || raw === '/') return '/';
  if (raw.length > 200 || /[\\\u0000-\u001f\u007f]/u.test(raw)) {
    throw new Error('目标目录无效。请填写以 / 开头的设备目录，例如 / 或 /Books。');
  }
  let dir = raw.startsWith('/') ? raw : `/${raw}`;
  dir = dir.replace(/\/+/g, '/');
  if (!dir.endsWith('/')) dir += '/';
  if (dir.split('/').filter(Boolean).some(segment => segment === '.' || segment === '..')) {
    throw new Error('目标目录无效。请填写以 / 开头的设备目录，例如 / 或 /Books。');
  }
  return dir;
}

export function normalizeXteinkTarget(input) {
  const address = typeof input?.url === 'string' ? input.url.trim() : '';
  const invalidAddress = '请输入阅星瞳设备显示的局域网地址，例如 http://192.168.1.50 或 http://e-paper.local';
  if (!address || address.length > 200 || !/^http:\/\/[^/?#@\s]+\/?$/i.test(address)) {
    throw new Error(invalidAddress);
  }
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Error(invalidAddress);
  }
  const invalid = url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || url.port === '0' || !isDeviceHost(url.hostname);
  if (invalid) throw new Error(invalidAddress);
  return { url: url.origin, dir: normalizeXteinkDir(input?.dir) };
}

async function readText(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > responseLimit) throw new Error('阅星瞳响应过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function timeoutSignal(signal, timeout) {
  const timer = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([signal, timer]) : timer;
}

function statusLooksValid(text) {
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return typeof value.isOk === 'string' || typeof value.isOk === 'boolean' || Object.hasOwn(value, 'totalBytes') || (Object.hasOwn(value, 'id') && Object.hasOwn(value, 'type'));
  } catch {
    return false;
  }
}

function stationName(text) {
  const parts = String(text || '').trim().split(/\s+/);
  if (parts.length >= 2 && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(parts[1])) {
    return parts[0].replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
  }
  return '';
}

function firmwareVersion(text) {
  const match = /Version\s*:\s*([^<\r\n]+)/i.exec(String(text || ''));
  return match ? match[1].replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) : '';
}

function isUtf8(bytes) {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function createXteinkTransfer({ requestImpl = request } = {}) {
  // A separate agent keeps local transfers off the system or download proxy.
  const agent = new Agent({ keepAlive: false });

  function requestDevice(url, { signal, method = 'GET', headers, body, onConnect, timeout = idleTimeout } = {}) {
    return new Promise((resolve, reject) => {
      const req = requestImpl(url, { agent, signal, method, headers }, response => {
        readText(response).then(text => resolve({ status: response.statusCode, text, uploadFinished: req.writableFinished }), reject);
      });
      req.once('error', reject);
      req.setTimeout(timeout, () => req.destroy(new Error('阅星瞳连接超时')));
      if (!body) {
        req.end();
        return;
      }
      req.once('socket', socket => {
        if (socket.connecting) socket.once('connect', onConnect);
        else onConnect();
      });
      req.once('close', () => body.destroy());
      body.once('error', error => req.destroy(error));
      body.pipe(req);
    });
  }

  async function probe(url, signal) {
    let status;
    try {
      status = await requestDevice(new URL('/status', url), { signal: timeoutSignal(signal, deviceTimeout), timeout: deviceTimeout });
    } catch (error) {
      throw new Error(signal?.aborted ? '阅星瞳连接检查已取消' : disconnected, { cause: error });
    }
    if (status.status >= 200 && status.status < 300 && statusLooksValid(status.text)) {
      let detail = '';
      try {
        const station = await requestDevice(new URL('/Read_staNameIp', url), { signal: timeoutSignal(signal, deviceTimeout), timeout: deviceTimeout });
        if (station.status >= 200 && station.status < 300) detail = stationName(station.text);
      } catch { /* 设备名只是补充信息 */ }
      return detail;
    }
    // 较老的原厂固件没有 /status 时，用 /Read_info 识别设备。
    let info;
    try {
      info = await requestDevice(new URL('/Read_info', url), { signal: timeoutSignal(signal, deviceTimeout), timeout: deviceTimeout });
    } catch (error) {
      throw new Error(signal?.aborted ? '阅星瞳连接检查已取消' : disconnected, { cause: error });
    }
    if (info.status >= 200 && info.status < 300 && /(?:Version|ID)\s*:/i.test(info.text)) {
      const version = firmwareVersion(info.text);
      return version ? `固件 ${version}` : '';
    }
    throw new Error(incompatible);
  }

  async function listDirectory(url, dir, signal) {
    const target = new URL('/list', url);
    target.searchParams.set('dir', dir);
    let response;
    try {
      response = await requestDevice(target, { signal: timeoutSignal(signal, deviceTimeout), timeout: deviceTimeout });
    } catch (error) {
      throw new Error(signal?.aborted ? '阅星瞳传书已取消' : disconnected, { cause: error });
    }
    if (response.status < 200 || response.status >= 300) return null;
    try {
      const value = JSON.parse(response.text);
      return Array.isArray(value) ? value : null;
    } catch {
      return null;
    }
  }

  async function test(target, { signal } = {}) {
    const { url } = normalizeXteinkTarget(target);
    const detail = await probe(url, signal);
    return { status: 'ready', message: detail ? `已连接阅星瞳（${detail}）` : '已连接阅星瞳' };
  }

  async function send(target, book, { signal } = {}) {
    const { url, dir } = normalizeXteinkTarget(target);
    if (!formats.has(book.format)) throw new Error('阅星瞳传书仅支持 EPUB 和 TXT 文件');
    if (typeof book.filename !== 'string' || !book.filename || book.filename.length > 200
      || /[\\/\u0000-\u001f\u007f]/u.test(book.filename)) {
      throw new Error('本地书籍文件名无法用于传书');
    }
    await probe(url, signal);
    const before = await listDirectory(url, dir, signal);
    if (!before) {
      throw new Error(dir === '/'
        ? '无法读取阅星瞳的文件列表。请确认设备已进入「电脑传书」模式后重试。'
        : `目标目录不存在（${dir}），请先在阅星瞳上创建，或把目标目录改为 /`);
    }
    const handle = await open(book.file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
      .catch(error => { throw new Error('无法读取本地书籍文件，请检查文件是否已移动', { cause: error }); });
    let connected = false;
    let body;
    let response;
    try {
      const info = await handle.stat();
      if (!info.isFile() || !info.size || info.size !== book.bytes) throw new Error('本地书籍文件已变化，请重新选择后发送');
      if (signal?.aborted) throw new Error('阅星瞳传书已取消');
      let uploadBuffer = null;
      if (book.format === 'TXT' && info.size <= maxTxtBytes) {
        const raw = await handle.readFile();
        // 原厂固件按 UTF-8 显示 TXT；GBK/UTF-16 等编码先转换为 UTF-8。
        uploadBuffer = isUtf8(raw) ? raw : Buffer.from(decodeText(raw), 'utf8');
      }
      const uploadSize = uploadBuffer ? uploadBuffer.length : info.size;
      const boundary = `----Xteink${randomUUID()}`;
      const remotePath = `${dir}${book.filename}`;
      const header = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="data"; filename="${remotePath.replaceAll('"', '%22')}"\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8');
      const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
      body = Readable.from((async function* () {
        yield header;
        if (uploadBuffer) {
          yield uploadBuffer;
        } else {
          let uploaded = 0;
          for await (const chunk of handle.createReadStream({ start: 0, end: info.size - 1, autoClose: false })) {
            uploaded += chunk.length;
            yield chunk;
          }
          if (uploaded !== info.size) throw new Error('传书期间本地文件大小发生变化');
        }
        yield footer;
      })(), { objectMode: false });
      try {
        response = await requestDevice(new URL('/edit', url), {
          method: 'POST',
          body,
          headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': header.length + uploadSize + footer.length },
          signal: timeoutSignal(signal, uploadTimeout),
          onConnect() { connected = true; },
        });
      } catch (error) {
        if (connected) return { status: 'unconfirmed', message: unconfirmed };
        throw new Error(signal?.aborted ? '阅星瞳传书已取消' : disconnected, { cause: error });
      }
      if (!(response.status >= 200 && response.status < 300)) {
        if (response.status >= 400) throw new Error(rejected);
        return { status: 'unconfirmed', message: unconfirmed };
      }
      if (!response.uploadFinished) return { status: 'unconfirmed', message: unconfirmed };
      // 原厂固件可能对未写入的 /edit 也返回成功，必须重新列目录确认文件已落盘。
      let verified = false;
      let sizeMismatch = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const entries = await listDirectory(url, dir, signal).catch(() => null);
        if (!entries) {
          if (attempt === 0) { await delay(200); continue; }
          return { status: 'unconfirmed', message: unconfirmed };
        }
        const entry = entries.find(item => item && typeof item === 'object' && item.name === book.filename && item.type !== 'dir');
        if (entry) {
          const size = Number(entry.size);
          if (Number.isFinite(size) && size > 0 && size !== uploadSize) { sizeMismatch = true; break; }
          verified = true;
          break;
        }
        if (attempt === 0) await delay(200);
      }
      if (sizeMismatch) {
        return { status: 'unconfirmed', message: '阅星瞳上的文件大小与发送内容不一致。请先检查设备上的文件，再决定是否重发。' };
      }
      if (!verified) return { status: 'unconfirmed', message: unconfirmed };
      return { status: 'sent', message: '已传到阅星瞳，请在设备的「文件夹」中查看' };
    } finally {
      body?.destroy();
      await handle.close();
    }
  }

  return { test, send };
}
