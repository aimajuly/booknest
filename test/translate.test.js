import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTranslateText, hasCjk, translateDirection, parseYoudaoDict, parseMyMemory, createTranslate,
} from '../src/translate.js';

const youdaoPayload = {
  ec: {
    word: [{
      usphone: 'ˈæpl', ukphone: 'ˈæpl',
      trs: [
        { tr: [{ l: { i: ['n. 苹果'] } }] },
        { tr: [{ l: { i: ['n. 苹果树；苹果公司'] } }] },
      ],
    }],
  },
  fanyi: { tran: '苹果' },
  web_trans: { 'web-trans': [{ translations: ['苹果公司'] }] },
};

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, json: async () => body,
});

test('translate helpers normalize text and detect direction', () => {
  assert.equal(normalizeTranslateText('  hello \n  world  '), 'hello world');
  assert.equal(normalizeTranslateText(null), '');
  assert.equal(hasCjk('你好 world'), true);
  assert.equal(hasCjk('hello world'), false);
  assert.deepEqual(translateDirection('hello'), { from: 'en', to: 'zh-CN' });
  assert.deepEqual(translateDirection('你好'), { from: 'zh-CN', to: 'en' });
});

test('parseYoudaoDict extracts translation, phonetic and meanings', () => {
  const parsed = parseYoudaoDict(youdaoPayload, 'apple');
  assert.equal(parsed.translation, '苹果');
  assert.equal(parsed.phonetic, '美 /ˈæpl/ · 英 /ˈæpl/');
  assert.deepEqual(parsed.meanings, [
    { pos: 'n.', defs: ['苹果'] },
    { pos: 'n.', defs: ['苹果树；苹果公司'] },
  ]);
  assert.deepEqual(parsed.alternatives, ['苹果公司']);
  assert.equal(parsed.provider, 'youdao');
  assert.equal(parseYoudaoDict(null), null);
  assert.equal(parseYoudaoDict({}), null);
  const sentence = parseYoudaoDict({ fanyi: { tran: '你好吗' } }, 'how are you');
  assert.equal(sentence.translation, '你好吗');
  assert.equal(sentence.providerLabel, '有道翻译');
});

test('parseMyMemory validates status and warnings', () => {
  const ok = parseMyMemory({ responseStatus: 200, responseData: { translatedText: '你好' } });
  assert.equal(ok.translation, '你好');
  assert.equal(ok.provider, 'mymemory');
  assert.equal(parseMyMemory({ responseStatus: 429, responseData: { translatedText: 'x' } }), null);
  assert.equal(parseMyMemory({ responseStatus: 200, responseData: { translatedText: 'MYMEMORY WARNING: usage limit' } }), null);
  assert.equal(parseMyMemory(null), null);
});

test('translate prefers configured AI and parses dictionary output', async () => {
  const calls = [];
  const aiSettings = {
    profile: async () => ({ id: 'p1', model: 'demo-model', location: 'local' }),
    chat: async ({ messages }) => {
      calls.push(messages);
      return '苹果\n/ˈæpl/\nn. 苹果\nv. 采摘苹果';
    },
  };
  const translate = createTranslate({ aiSettings, fetchImpl: async () => { throw new Error('不应调用公共接口'); } });
  const result = await translate.translate({ text: 'apple', mode: 'dict' });
  assert.equal(result.provider, 'ai');
  assert.equal(result.providerLabel, 'AI 翻译 · demo-model');
  assert.equal(result.translation, '苹果');
  assert.equal(result.phonetic, '/ˈæpl/');
  assert.deepEqual(result.meanings, [
    { pos: 'n.', defs: ['苹果'] },
    { pos: 'v.', defs: ['采摘苹果'] },
  ]);
  assert.equal(result.from, 'en');
  assert.equal(result.to, 'zh-CN');
  assert.equal(calls.length, 1);
  assert.match(calls[0][0].content, /简体中文/);
});

test('translate falls back from AI to Youdao then MyMemory and caches results', async () => {
  const requests = [];
  const aiSettings = {
    profile: async () => ({ id: 'p1', model: 'demo-model' }),
    chat: async () => { throw new Error('AI 超时'); },
  };
  const fetchImpl = async url => {
    requests.push(String(url));
    if (String(url).includes('youdao')) return jsonResponse(youdaoPayload);
    throw new Error('should not reach mymemory');
  };
  const translate = createTranslate({ aiSettings, fetchImpl });
  const first = await translate.translate({ text: 'apple' });
  assert.equal(first.provider, 'youdao');
  assert.equal(first.translation, '苹果');
  assert.equal(first.cached, false);
  const second = await translate.translate({ text: '  apple  ' });
  assert.equal(second.cached, true);
  assert.equal(requests.length, 1, '相同文本应命中缓存');
  assert.match(requests[0], /dict\.youdao\.com\/jsonapi\?q=apple$/);
});

test('translate falls back to MyMemory when Youdao fails and reports errors when all fail', async () => {
  const requests = [];
  const fetchImpl = async url => {
    requests.push(String(url));
    if (String(url).includes('youdao')) return jsonResponse({}, { ok: false, status: 503 });
    return jsonResponse({ responseStatus: 200, responseData: { translatedText: '苹果' } });
  };
  const translate = createTranslate({ fetchImpl });
  const result = await translate.translate({ text: 'apple' });
  assert.equal(result.provider, 'mymemory');
  assert.equal(result.translation, '苹果');
  assert.equal(result.to, 'zh-CN');
  assert.match(requests[1], /api\.mymemory\.translated\.net\/get\?q=apple&langpair=en%7Czh-CN/);

  const failing = createTranslate({ fetchImpl: async () => jsonResponse({}, { ok: false, status: 500 }) });
  await assert.rejects(() => failing.translate({ text: 'hello' }), /翻译服务暂时不可用/);
  await assert.rejects(() => failing.translate({ text: '   ' }), /请先选中要翻译的文字/);
  await assert.rejects(() => failing.translate({ text: '字'.repeat(1001) }), /最多 1000 字/);
});

test('translate handles Chinese source text and MyMemory direction', async () => {
  let requested = '';
  const fetchImpl = async url => {
    requested = String(url);
    if (requested.includes('youdao')) return jsonResponse({ fanyi: { tran: 'Hello' } });
    return jsonResponse({});
  };
  const translate = createTranslate({ fetchImpl });
  const result = await translate.translate({ text: '你好' });
  assert.equal(result.from, 'zh-CN');
  assert.equal(result.to, 'en');
  assert.equal(result.translation, 'Hello');
});
