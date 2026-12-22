import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './utils.js';

const ACCOUNT_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PASSWORD = 512;

/**
 * 本机账号绑定（z站账号邮箱 + 密码）。
 * 桌面版通过 Electron safeStorage 加密保存密码（storage: 'system'）；
 * 网页版没有系统密钥服务时退化为仅本机文件内的本地编码（storage: 'local'）。
 * 快照接口永不返回密码明文。
 */
export async function createAccount({ dataDir, demo = false, credentials, file } = {}) {
  const accountFile = file || path.join(dataDir, 'account.json');
  let state = { email: '', secret: '', storage: '', updatedAt: '' };
  try {
    const saved = JSON.parse(await readFile(accountFile, 'utf8'));
    if (saved && typeof saved === 'object') {
      state = {
        email: typeof saved.email === 'string' ? saved.email : '',
        secret: typeof saved.secret === 'string' ? saved.secret : '',
        storage: typeof saved.storage === 'string' ? saved.storage : '',
        updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : '',
      };
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  function snapshot() {
    return {
      bound: Boolean(state.email),
      email: state.email,
      hasPassword: Boolean(state.secret),
      storage: state.secret ? (state.storage || 'local') : '',
      updatedAt: state.updatedAt,
      demo: Boolean(demo),
    };
  }

  async function save({ email, password } = {}) {
    const nextEmail = typeof email === 'string' ? email.trim() : state.email;
    if (nextEmail && !ACCOUNT_EMAIL.test(nextEmail)) throw new Error('请输入有效的账号邮箱');
    let secret = state.secret;
    let storage = state.storage;
    if (typeof password === 'string' && password.length) {
      if (password.length > MAX_PASSWORD || /[\r\n\0]/.test(password)) throw new Error('密码格式无效');
      if (credentials) {
        secret = await credentials.seal(password);
        storage = 'system';
      } else {
        secret = Buffer.from(password, 'utf8').toString('base64');
        storage = 'local';
      }
    }
    if (!nextEmail && !secret) throw new Error('请填写账号邮箱');
    state = {
      email: nextEmail || state.email,
      secret,
      storage,
      updatedAt: new Date().toISOString(),
    };
    await atomicJson(accountFile, state, { mode: 0o600 });
    return snapshot();
  }

  async function clear() {
    state = { email: '', secret: '', storage: '', updatedAt: new Date().toISOString() };
    await atomicJson(accountFile, state, { mode: 0o600 });
    return snapshot();
  }

  async function loginInfo() {
    if (!state.email && !state.secret) return { email: '', password: '' };
    let password = '';
    if (state.secret) {
      try {
        if (state.storage === 'system' && credentials) password = await credentials.open(state.secret);
        else password = Buffer.from(state.secret, 'base64').toString('utf8');
      } catch {
        password = '';
      }
    }
    return { email: state.email, password };
  }

  return { snapshot, save, clear, loginInfo };
}
