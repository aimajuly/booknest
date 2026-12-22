// 模块冒烟：不依赖真实外部凭据，验证 AI 配置、WebDAV、传书的 HTTP 链路。
// AI 使用本机模拟的 OpenAI 兼容端点；WebDAV 使用 test/fixtures/webdav.js 的模拟服务；
// 传书只验证目标清单与参数校验（真实 SMTP / BOOX / 微信读书发送需要用户提供凭据）。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startLibrary } from '../src/server.js';
import { webdavFixture } from '../test/fixtures/webdav.js';

const results = [];
const record = (module, detail) => { results.push({ module, detail }); console.log(`[OK] ${module} — ${detail}`); };
const jsonPost = async (origin, route, data) => {
  const response = await fetch(origin + route, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1' }, body: JSON.stringify(data),
  });
  return { status: response.status, body: await response.json() };
};

/* ---------- AI 配置：本机模拟 OpenAI 兼容服务 ---------- */
{
  const seen = [];
  const mock = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'cmpl-smoke', object: 'chat.completion', model: 'mock-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
    }));
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const mockUrl = `http://127.0.0.1:${mock.address().port}/v1`;
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'bn-modules-ai-'));
  const secrets = new Map();
  let seq = 0;
  const credentials = { async seal(value) { const key = 'sealed-' + (++seq); secrets.set(key, value); return key; }, async open(key) { return secrets.get(key); } };
  const service = await startLibrary({ dataDir: path.join(root, 'data'), defaultDirectory: path.join(root, 'books'), aiCredentials: credentials });
  try {
    const saved = await jsonPost(service.origin, '/api/ai/settings', { baseUrl: mockUrl, model: 'mock-model', apiKey: 'sk-smoke-key' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.configured, true);
    assert.equal(saved.body.hasApiKey, true);
    assert.ok(!JSON.stringify(saved.body).includes('sk-smoke-key'));
    const tested = await jsonPost(service.origin, '/api/ai/test', {});
    assert.equal(tested.status, 200, JSON.stringify(tested.body));
    assert.deepEqual(tested.body, { ok: true });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/v1/chat/completions');
    assert.equal(seen[0].auth, 'Bearer sk-smoke-key');
    assert.equal(seen[0].body.model, 'mock-model');
    assert.equal(seen[0].body.stream, false);
    const snapshot = await (await fetch(service.origin + '/api/ai')).json();
    assert.equal(snapshot.configured, true);
    assert.ok(!JSON.stringify(snapshot).includes('sk-smoke-key'));
    record('AI 配置', '保存并试连（本机模拟 OpenAI 兼容端点）：POST /api/ai/settings 保存后 Key 不回显，POST /api/ai/test 返回 {"ok":true}，模拟服务收到 /v1/chat/completions 与 Bearer 鉴权');
  } finally {
    await service.close();
    mock.closeAllConnections();
    mock.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

/* ---------- WebDAV：模拟服务器 ---------- */
{
  const fixture = await webdavFixture();
  try {
    const { config, files } = fixture;
    const { api } = await fixture.start('smoke');
    await api('webdav/settings', config);
    const tested = await api('webdav/test', config);
    assert.ok(tested);
    files.set('远端书籍.epub', Buffer.from('PK\u0003\u0004 smoke'));
    const listed = await api('webdav/list', {});
    assert.ok(Array.isArray(listed.items));
    const compared = await api('webdav/compare', {});
    assert.ok(typeof compared.token === 'string');
    record('WebDAV', `保存配置 / 连接测试 / 列目录（${listed.items.length} 项）/ 对比（返回 token、folders、items）全部通过模拟服务`);
  } finally {
    await fixture.close();
  }
}

/* ---------- 传书：目标清单与参数校验（真实发送需外部凭据） ---------- */
{
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'bn-modules-transfers-'));
  const service = await startLibrary({ dataDir: path.join(root, 'data'), defaultDirectory: path.join(root, 'books') });
  try {
    const snapshot = await (await fetch(service.origin + '/api/transfers')).json();
    const targetIds = snapshot.targets.map(target => target.type || target.id || target).sort();
    assert.deepEqual(targetIds, ['boox', 'kindle', 'weread', 'xteink']);
    const invalid = await jsonPost(service.origin, '/api/transfers/test', { target: 'nope' });
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.error, /请选择传书目标/);
    record('传书', `GET /api/transfers 返回 4 个目标（${targetIds.join(' / ')}）；非法目标返回 400「${invalid.body.error}」；真实 SMTP / BOOX / 阅星瞳 / 微信读书发送需要外部设备或凭据，未实测`);
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

console.log(`\n模块冒烟通过：${results.length} 项`);
