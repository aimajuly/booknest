import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAccount } from '../src/account.js';
import { maskEmail } from '../src/utils.js';
import { LibraryProvider, siteCookieForPlaywright } from '../src/provider.js';

async function dataDirectory(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'booknest-account-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  return directory;
}

test('account binding keeps credentials local and never exposes the password in snapshots', async t => {
  const dataDir = await dataDirectory(t);
  const sealedValues = [];
  const credentials = {
    async seal(secret) { sealedValues.push(secret); return `sealed:${Buffer.from(secret, 'utf8').toString('hex')}`; },
    async open(sealed) { return Buffer.from(sealed.slice('sealed:'.length), 'hex').toString('utf8'); },
  };
  const account = await createAccount({ dataDir, credentials });
  assert.deepEqual(account.snapshot(), { bound: false, email: '', hasPassword: false, storage: '', updatedAt: '', demo: false });

  let snapshot = await account.save({ email: 'user@example.com', password: 'secret-pass' });
  assert.equal(snapshot.bound, true);
  assert.equal(snapshot.email, 'user@example.com');
  assert.equal(snapshot.hasPassword, true);
  assert.equal(snapshot.storage, 'system');
  assert.ok(!JSON.stringify(snapshot).includes('secret-pass'), 'snapshot must not contain the password');
  assert.deepEqual(sealedValues, ['secret-pass']);
  const stored = await readFile(path.join(dataDir, 'account.json'), 'utf8');
  assert.ok(!stored.includes('secret-pass'), 'stored file must not contain the plaintext password');
  if (process.platform !== 'win32') {
    assert.equal((await stat(path.join(dataDir, 'account.json'))).mode & 0o777, 0o600);
  }

  assert.deepEqual(await account.loginInfo(), { email: 'user@example.com', password: 'secret-pass' });
  snapshot = await account.save({ email: 'other@example.com' });
  assert.equal(snapshot.email, 'other@example.com');
  assert.equal(snapshot.hasPassword, true, 'leaving password blank must keep the saved one');
  assert.deepEqual(await account.loginInfo(), { email: 'other@example.com', password: 'secret-pass' });

  const reopened = await createAccount({ dataDir, credentials });
  assert.deepEqual(await reopened.loginInfo(), { email: 'other@example.com', password: 'secret-pass' });

  await assert.rejects(() => account.save({ email: 'not-an-email', password: 'x' }), /账号邮箱/);
  const cleared = await account.clear();
  assert.deepEqual(cleared, { bound: false, email: '', hasPassword: false, storage: '', updatedAt: cleared.updatedAt, demo: false });
  assert.deepEqual(await account.loginInfo(), { email: '', password: '' });
});

test('account binding falls back to a local encoding when no system credential store is available', async t => {
  const dataDir = await dataDirectory(t);
  const account = await createAccount({ dataDir });
  const snapshot = await account.save({ email: 'local@example.com', password: 'local-pass' });
  assert.equal(snapshot.storage, 'local');
  const stored = await readFile(path.join(dataDir, 'account.json'), 'utf8');
  assert.ok(!stored.includes('local-pass'));
  assert.deepEqual(await account.loginInfo(), { email: 'local@example.com', password: 'local-pass' });
});

test('electron session cookies are normalized for Playwright addCookies', () => {
  const normalized = siteCookieForPlaywright({
    name: 'session', value: 'abc123', domain: '.example.test', path: '/',
    secure: true, httpOnly: true, expirationDate: 1798765432.9, sameSite: 'no_restriction',
  });
  assert.deepEqual(normalized, {
    name: 'session', value: 'abc123', domain: '.example.test', path: '/',
    secure: true, httpOnly: true, expires: 1798765432, sameSite: 'None',
  });
  assert.deepEqual(
    siteCookieForPlaywright({ name: 'sid', value: 'v', domain: 'example.test', path: '/', secure: true, httpOnly: false, session: true, sameSite: 'lax' }),
    { name: 'sid', value: 'v', domain: 'example.test', path: '/', secure: true, httpOnly: false, expires: -1, sameSite: 'Lax' },
  );
  assert.equal(siteCookieForPlaywright({ name: 'no-domain', value: 'x' }), null);
  assert.equal(siteCookieForPlaywright(null), null);
});

test('imported site cookies are persisted and applied to the active browser context', async t => {
  const dataDir = await dataDirectory(t);
  const provider = new LibraryProvider({ getSettings: () => ({ site: 'https://example.test', browser: 'edge' }), dataDir, demo: false });
  let applied = null;
  provider.context = { async addCookies(cookies) { applied = cookies; } };
  const count = await provider.importSiteCookies([
    { name: 'session', value: 'v1', domain: 'example.test', path: '/', secure: true, httpOnly: true, session: true, sameSite: 'lax' },
    { name: 'empty', value: '', domain: '', path: '/' },
  ]);
  assert.equal(count, 1);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].name, 'session');
  assert.equal(applied[0].sameSite, 'Lax');
  assert.equal(applied[0].expires, -1);

  const reloaded = new LibraryProvider({ getSettings: () => ({ site: 'https://example.test', browser: 'edge' }), dataDir, demo: false });
  assert.equal(await reloaded.loadImportedCookies(), 1);
  assert.equal(reloaded.importedCookies[0].value, 'v1');
  await assert.rejects(() => provider.importSiteCookies([{ name: 'x', value: 'y' }]), /登录会话/);
});

test('maskEmail hides the middle of the local part and keeps the domain', () => {
  assert.equal(maskEmail('reader2026@example.com'), 'rea***26@example.com');
  assert.equal(maskEmail('abcdef@x.cn'), 'abc***ef@x.cn');
  assert.equal(maskEmail('abcde@x.cn'), 'abc***@x.cn');
  assert.equal(maskEmail('ab@x.cn'), 'a***@x.cn');
  assert.equal(maskEmail(''), '');
  assert.equal(maskEmail('not-an-email'), '***');
});
