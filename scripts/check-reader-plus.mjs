// 阅读增强回归：语音朗读（自动翻页 / 暂停继续 / 语速 / 定时关闭）、划词翻译（词典与句子、复制、失败重试）、阅读统计（上报、对话框、范围切换、书籍排行）。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './launch-browser.mjs';
import { startLibrary } from '../src/server.js';

const tempRoot = await realpath(tmpdir());
const dataDir = await mkdtemp(path.join(tempRoot, 'booknest-reader-plus-'));
const resultsDir = path.resolve('test-results');
let service, browser;

const post = async (origin, route, body) => {
  const response = await fetch(new URL(route, origin), {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-local-client': '1', origin }, body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.ok, true, `${route} -> ${JSON.stringify(data)}`);
  return data;
};
const waitFor = async (check, timeout = 15000) => {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error('等待超时');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};
const parsePage = text => {
  const match = /^第 (\d+) \/ (\d+) 页$/.exec(text.trim());
  assert.ok(match, `页码文本格式应为「第 x / y 页」，实际：${text}`);
  return { page: Number(match[1]), pages: Number(match[2]) };
};

const paragraphs = (prefix, count) => Array.from({ length: count }, (_, i) => {
  const lead = i === 0 && prefix === '第一章' ? 'apple ' : i === 2 && prefix === '第一章' ? '失败示例 ' : '';
  return `<p>${lead}${prefix}第 ${i + 1} 段：${'这是用于验证朗读自动翻页、划词翻译与阅读统计的正文内容。'.repeat(2)}</p>`;
}).join('');
const mockBook = id => ({
  id, kind: 'chapters', format: 'TXT', title: '阅读器测试书', author: '测试作者', language: 'zh',
  chapters: [
    { index: 0, title: '第一章 起点', html: `<section class="chapter" id="ch1"><h1>第一章 起点</h1>${paragraphs('第一章', 40)}</section>` },
    { index: 1, title: '第二章 转折', html: `<section class="chapter" id="ch2"><h1>第二章 转折</h1>${paragraphs('第二章', 20)}</section>` },
  ],
  toc: [
    { title: '第一章 起点', depth: 1, chapter: 0, anchor: '' },
    { title: '第二章 转折', depth: 1, chapter: 1, anchor: '' },
  ],
});

try {
  await mkdir(resultsDir, { recursive: true });
  service = await startLibrary({ demo: true, port: 0, dataDir, defaultDirectory: path.join(dataDir, 'books') });
  const origin = service.origin;

  const search = await post(origin, '/api/booklists/search', { query: '科学', order: 'popular', page: 1 });
  const listUrl = search.booklists[0].url;
  const opened = await post(origin, '/api/booklists/books', { url: listUrl });
  await post(origin, '/api/booklists/download', { url: listUrl, ids: [opened.books[0].id] });
  await waitFor(async () => {
    const state = await (await fetch(new URL('/api/state', origin))).json();
    const library = await (await fetch(new URL('/api/library', origin))).json();
    return state.queue.jobs.some(job => job.status === 'completed') && library.total >= 1;
  });
  const libraryData = await (await fetch(new URL('/api/library', origin))).json();
  const bookId = libraryData.items[0].id;

  browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // 翻译失败重试用例故意返回 400，浏览器会记录一条资源加载失败日志
    if (text.includes('ERR_ABORTED') || text.includes('status of 400')) return;
    pageErrors.push(text.slice(0, 200));
  });
  await page.route('**/api/reader/book/*', async route => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    return route.fulfill({ json: mockBook(id) });
  });
  let failOnce = true;
  const translateRequests = [];
  await page.route('**/api/translate', async route => {
    const body = route.request().postDataJSON();
    translateRequests.push(body);
    if (body.text === 'apple') {
      return route.fulfill({ json: {
        text: 'apple', mode: 'dict', from: 'en', to: 'zh-CN', translation: '苹果', phonetic: '美 /ˈæpl/',
        meanings: [{ pos: 'n.', defs: ['苹果'] }, { pos: 'v.', defs: ['采摘'] }], provider: 'youdao', providerLabel: '模拟词典', cached: false,
      } });
    }
    if (body.text.includes('失败') && failOnce) {
      failOnce = false;
      return route.fulfill({ status: 400, json: { error: '翻译服务暂时不可用（模拟）' } });
    }
    return route.fulfill({ json: {
      text: body.text, mode: body.mode, from: 'zh-CN', to: 'en', translation: 'Mock translation', phonetic: '',
      meanings: [], provider: 'ai', providerLabel: 'AI 翻译 · mock', cached: false,
    } });
  });
  await page.route('**/api/ai', route => route.fulfill({ json: {
    available: true, configured: true, baseUrl: 'http://127.0.0.1:9/v1', model: 'mock-model', hasApiKey: true,
  } }));
  const assistantRequests = [];
  await page.route('**/api/reader/assistant', async route => {
    const body = route.request().postDataJSON();
    assistantRequests.push(body);
    if (body.action === 'ask' && String(body.question).includes('失败')) {
      return route.fulfill({ status: 400, json: { error: 'AI 服务暂时不可用（模拟）' } });
    }
    const answer = body.action === 'summary'
      ? '本章要点：\n1. 第一点\n2. 第二点'
      : body.action === 'explain'
        ? `解释：${String(body.text).slice(0, 8)}`
        : `回答：${body.question}`;
    return route.fulfill({ json: { answer, model: 'mock-model', action: body.action, chapter: body.chapter } });
  });
  // 模拟语音合成：记录朗读文本，45ms 后触发 onend，便于验证自动翻页与暂停/继续
  await page.addInitScript(() => {
    const state = { spoken: [], paused: false, cancelled: 0, speaking: false, lastRate: 1, lastVoice: '', lastLang: '' };
    class FakeUtterance {
      constructor(text) { this.text = text; this.rate = 1; this.lang = ''; this.voice = null; this.onend = null; this.onerror = null; }
    }
    let timer = null;
    let current = null;
    const finish = utterance => {
      if (current !== utterance) return;
      current = null;
      state.speaking = false;
      try { utterance.onend?.(); } catch (error) { state.error = String(error); }
    };
    const synth = {
      getVoices() {
        return [
          { name: '测试中文', lang: 'zh-CN', voiceURI: 'zh-test' },
          { name: 'Test English', lang: 'en-US', voiceURI: 'en-test' },
        ];
      },
      speak(utterance) {
        state.spoken.push(utterance.text);
        state.speaking = true;
        state.paused = false;
        state.lastRate = utterance.rate;
        state.lastVoice = utterance.voice?.voiceURI || '';
        state.lastLang = utterance.lang;
        current = utterance;
        clearTimeout(timer);
        timer = setTimeout(() => finish(utterance), 45);
      },
      pause() { state.paused = true; state.speaking = false; clearTimeout(timer); },
      resume() {
        state.paused = false;
        if (!current) return;
        state.speaking = true;
        clearTimeout(timer);
        const utterance = current;
        timer = setTimeout(() => finish(utterance), 45);
      },
      cancel() { state.cancelled++; clearTimeout(timer); state.speaking = false; state.paused = false; current = null; },
      addEventListener() {},
      get speaking() { return state.speaking; },
      get pending() { return false; },
    };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => synth });
    window.SpeechSynthesisUtterance = FakeUtterance;
    window.__ttsState = state;
  });
  await page.addInitScript(() => { try { localStorage.setItem('booknest.reader.tapHint', '1'); } catch { /* ignore */ } });

  await page.goto(origin);
  await page.locator('#demo-banner:not([hidden])').waitFor();
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.waitForTimeout(350);

  // 1) 语音朗读：面板、语音列表、开始朗读
  assert.equal(await page.locator('#reader-tts-toggle').isVisible(), true, '工具栏应有朗读按钮');
  await page.locator('#reader-tts-toggle').click();
  await page.locator('#reader-tts-panel:not([hidden])').waitFor();
  const voiceOptions = await page.locator('#reader-tts-voice option').allTextContents();
  assert.ok(voiceOptions.length >= 3, `应列出系统语音与默认项，实际 ${voiceOptions.length} 项`);
  assert.match(voiceOptions[1], /测试中文/, '中文语音应排在前面');
  assert.equal(await page.locator('#reader-tts-status').textContent(), '就绪');
  await page.locator('#reader-tts-play').click();
  await page.waitForFunction(() => window.__ttsState.spoken.length >= 1);
  const firstSpoken = await page.evaluate(() => window.__ttsState.spoken[0]);
  assert.match(firstSpoken, /apple 第一章第 1 段/, '应从当前页开头开始朗读');
  await page.waitForFunction(() => document.querySelector('#reader-tts-status').textContent.startsWith('正在朗读'));
  assert.equal(await page.locator('#reader-tts-play').textContent(), '暂停');
  assert.equal(await page.locator('#reader-tts-toggle').getAttribute('aria-pressed'), 'true');
  const ttsVoice = await page.evaluate(() => ({ voice: window.__ttsState.lastVoice, lang: window.__ttsState.lastLang }));
  assert.equal(ttsVoice.voice, 'zh-test', '默认应选择中文语音');
  assert.equal(ttsVoice.lang, 'zh-CN');

  // 2) 自动翻页：朗读到页末后自动切到下一页
  const startPage = parsePage(await page.locator('#reader-position-text').textContent());
  await page.waitForFunction(() => {
    const match = /第 (\d+) \/ (\d+) 页/.exec(document.querySelector('#reader-position-text').textContent);
    const chapter = document.querySelector('#reader-chapter-label').textContent;
    return (match && Number(match[1]) > 1) || chapter.includes('第二章');
  }, null, { timeout: 12000 });
  const advanced = await page.evaluate(() => ({
    position: document.querySelector('#reader-position-text').textContent,
    chapter: document.querySelector('#reader-chapter-label').textContent,
    spoken: window.__ttsState.spoken.length,
  }));
  assert.ok(advanced.spoken >= 3, `自动翻页前应朗读多段文本，实际 ${advanced.spoken}`);
  assert.ok(parsePage(advanced.position).page > 1 || advanced.chapter.includes('第二章'), `朗读应自动翻页（起始 ${startPage.page}/${startPage.pages}，当前 ${advanced.position}）`);
  assert.equal(await page.locator('#reader-content mark.reader-note-mark').count(), 0, '朗读不应改变正文标记');

  // 3) 暂停 / 继续
  await page.locator('#reader-tts-play').click();
  await page.waitForFunction(() => window.__ttsState.paused === true);
  assert.equal(await page.locator('#reader-tts-play').textContent(), '继续');
  assert.equal(await page.locator('#reader-tts-status').textContent(), '已暂停');
  await page.waitForTimeout(120);
  const pausedCount = await page.evaluate(() => window.__ttsState.spoken.length);
  await page.waitForTimeout(320);
  assert.equal(await page.evaluate(() => window.__ttsState.spoken.length), pausedCount, '暂停后不应继续朗读新片段');
  await page.locator('#reader-tts-play').click();
  await page.waitForFunction(() => window.__ttsState.paused === false);
  await page.waitForFunction(count => window.__ttsState.spoken.length > count, pausedCount, { timeout: 5000 });
  assert.equal(await page.locator('#reader-tts-play').textContent(), '暂停');

  // 4) 语速、定时关闭与偏好记忆
  await page.locator('#reader-tts-rate').selectOption('1.5');
  await page.waitForFunction(() => window.__ttsState.lastRate === 1.5);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('booknest.reader.tts') || '{}').rate), 1.5, '语速偏好应保存到本地');
  await page.locator('#reader-tts-timer').selectOption('15');
  await page.waitForFunction(() => /将在 1[45]:\d{2} 后自动停止朗读/.test(document.querySelector('#reader-tts-timer-status').textContent));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('booknest.reader.tts') || '{}').timerMinutes), 15);
  await page.screenshot({ path: path.join(resultsDir, 'reader-tts.png') });

  // 5) 停止朗读
  await page.locator('#reader-tts-stop').click();
  await page.waitForFunction(() => document.querySelector('#reader-tts-status').textContent === '就绪');
  assert.equal(await page.locator('#reader-tts-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#reader-tts-play').textContent(), '开始朗读');
  assert.ok(await page.evaluate(() => window.__ttsState.cancelled >= 1), '停止时应取消语音合成');
  await page.locator('#reader-tts-toggle').click();
  await page.locator('#reader-tts-panel').waitFor({ state: 'hidden' });
  // 回到第一章首页，方便后续选词
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.querySelector('#reader-chapter-label').textContent.includes('第一章 起点'));
  await page.waitForTimeout(250);

  // 6) 划词翻译：英文单词走词典模式
  const selectParagraph = async (index, from, to) => {
    await page.evaluate(({ index, from, to }) => {
      const paragraph = document.querySelectorAll('#reader-content p')[index];
      const text = paragraph?.firstChild;
      if (!text) throw new Error('找不到可选择的正文');
      const range = document.createRange();
      range.setStart(text, from);
      range.setEnd(text, to);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }, { index, from, to });
    await page.locator('#reader-selection:not([hidden])').waitFor({ timeout: 5000 });
  };
  await selectParagraph(0, 0, 5);
  assert.equal(await page.locator('#reader-selection-translate').textContent(), '翻译');
  await page.locator('#reader-selection-translate').click();
  await page.locator('#reader-translate-card:not([hidden])').waitFor();
  await page.locator('.reader-translate-result').waitFor();
  assert.equal(await page.locator('#reader-translate-title').textContent(), '词典释义');
  assert.equal(await page.locator('#reader-translate-source').textContent(), 'apple');
  assert.equal(await page.locator('.reader-translate-result').textContent(), '苹果');
  assert.match(await page.locator('.reader-translate-phonetic').textContent(), /ˈæpl/);
  assert.equal(await page.locator('.reader-translate-meanings li').count(), 2);
  assert.match(await page.locator('.reader-translate-provider').textContent(), /模拟词典/);
  assert.deepEqual(translateRequests[0], { text: 'apple', mode: 'dict' }, '单个英文单词应使用词典模式');
  assert.equal(await page.locator('#reader-selection').isVisible(), false, '打开翻译后工具条应收起');
  await page.locator('#reader-translate-copy').click();
  await page.waitForFunction(() => document.querySelector('#reader-toast').textContent.includes('已复制译文'));
  await page.screenshot({ path: path.join(resultsDir, 'reader-translate.png') });
  await page.keyboard.press('Escape');
  await page.locator('#reader-translate-card').waitFor({ state: 'hidden' });

  // 7) 句子翻译与错误重试
  await selectParagraph(2, 0, 12);
  await page.locator('#reader-selection-translate').click();
  await page.locator('.reader-translate-error').waitFor();
  assert.match(await page.locator('.reader-translate-error').textContent(), /翻译服务暂时不可用/);
  assert.equal(await page.locator('#reader-translate-retry').isVisible(), true, '失败后应显示重试按钮');
  await page.locator('#reader-translate-retry').click();
  await page.locator('.reader-translate-result').waitFor();
  assert.equal(await page.locator('.reader-translate-result').textContent(), 'Mock translation');
  assert.match(await page.locator('.reader-translate-provider').textContent(), /AI 翻译 · mock/);
  assert.equal(translateRequests.at(-1).mode, 'translate', '句子应使用翻译模式');
  await page.locator('#reader-translate-close').click();
  await page.locator('#reader-translate-card').waitFor({ state: 'hidden' });

  // 7b) AI 读书助手：总结本章、连续提问带历史、失败提示、清空与选中文字问 AI
  await page.locator('#reader-assistant-toggle').click();
  await page.locator('#reader-assistant:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelector('#reader-assistant').dataset.aiConfigured === 'true');
  assert.equal(await page.locator('#reader-assistant-config').isVisible(), false);
  await page.locator('#reader-assistant-summary').click();
  await page.waitForFunction(() => {
    const nodes = [...document.querySelectorAll('.reader-assistant-msg.is-assistant .reader-assistant-body')];
    return nodes.length === 1 && nodes[0].textContent.includes('本章要点');
  });
  assert.match(await page.locator('.reader-assistant-msg.is-assistant .reader-assistant-body').textContent(), /本章要点/);
  assert.equal(await page.locator('.reader-assistant-msg.is-user .reader-assistant-body').first().textContent(), '请总结本章内容');
  assert.equal(assistantRequests[0].action, 'summary');
  assert.equal(assistantRequests[0].bookId, bookId);
  assert.equal(assistantRequests[0].chapter, 0);
  assert.ok(assistantRequests[0].excerpt.length > 0, '总结请求应携带当前页摘录');
  await page.locator('#reader-assistant-input').fill('这本书讲了什么？');
  await page.locator('#reader-assistant-input').press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.reader-assistant-msg.is-assistant .reader-assistant-body')].some(node => node.textContent.includes('回答：这本书讲了什么？')));
  assert.equal(await page.locator('#reader-assistant-input').inputValue(), '', '发送后应清空输入框');
  const askRequest = assistantRequests.at(-1);
  assert.equal(askRequest.action, 'ask');
  assert.equal(askRequest.question, '这本书讲了什么？');
  assert.equal(askRequest.history.length, 2, '连续提问应携带之前的一轮对话');
  assert.equal(askRequest.history[0].role, 'user');
  assert.equal(askRequest.history[1].role, 'assistant');
  await page.locator('#reader-assistant-input').fill('失败问题');
  await page.locator('#reader-assistant-send').click();
  await page.locator('.reader-assistant-msg.is-error').waitFor();
  assert.match(await page.locator('.reader-assistant-msg.is-error .reader-assistant-body').textContent(), /AI 服务暂时不可用/);
  await page.screenshot({ path: path.join(resultsDir, 'reader-assistant.png') });
  await page.locator('#reader-assistant-clear').click();
  await page.locator('.reader-assistant-empty').waitFor();
  assert.equal(await page.locator('.reader-assistant-msg').count(), 0);
  await page.locator('#reader-assistant [data-reader-panel-close]').click();
  await page.locator('#reader-assistant').waitFor({ state: 'hidden' });
  await selectParagraph(3, 0, 10);
  await page.locator('#reader-selection-ask').click();
  await page.locator('#reader-assistant:not([hidden])').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.reader-assistant-msg.is-assistant .reader-assistant-body')].some(node => node.textContent.startsWith('解释：')));
  const explainRequest = assistantRequests.at(-1);
  assert.equal(explainRequest.action, 'explain');
  assert.ok(explainRequest.text.includes('第一章第 4 段'), `选中文字应发送给助手：${explainRequest.text}`);
  assert.equal(explainRequest.history.length, 0, '清空后新对话不应携带旧历史');
  await page.locator('#reader-assistant [data-reader-panel-close]').click();
  await page.locator('#reader-assistant').waitFor({ state: 'hidden' });

  // 8) 关闭阅读器会停止朗读，并上报阅读统计
  await page.locator('#reader-tts-toggle').click();
  await page.locator('#reader-tts-panel:not([hidden])').waitFor();
  await page.locator('#reader-tts-play').click();
  await page.waitForFunction(() => document.querySelector('#reader-tts-status').textContent.startsWith('正在朗读'));
  const cancelBeforeClose = await page.evaluate(() => window.__ttsState.cancelled);
  await page.locator('#reader-close').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  assert.ok(await page.evaluate(() => window.__ttsState.cancelled) > cancelBeforeClose, '关闭阅读器应停止朗读');
  await page.waitForTimeout(500);
  const statsAfterRead = await (await fetch(new URL('/api/reader/stats?days=30', origin))).json();
  assert.ok(statsAfterRead.today.pages >= 1, `关闭阅读器应上报翻页数，实际 ${JSON.stringify(statsAfterRead.today)}`);
  assert.ok(statsAfterRead.total.books >= 1);

  // 9) 阅读统计对话框：直接补充时长数据后核对展示、范围切换与书籍排行
  await post(origin, '/api/reader/stats', { bookId, seconds: 125, pages: 3 });
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('#open-reading-stats').click();
  await page.locator('#reading-stats-dialog[open]').waitFor();
  await page.locator('.reading-stats-card').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#reading-stats-cards').textContent.includes('2 分钟'));
  assert.equal(await page.locator('.reading-stats-card').count(), 4, '应展示今日 / 近 7 天 / 累计 / 连续阅读四张卡片');
  const cardsText = await page.locator('#reading-stats-cards').textContent();
  assert.match(cardsText, /今日/);
  assert.match(cardsText, /近 7 天/);
  assert.match(cardsText, /累计/);
  assert.match(cardsText, /连续阅读/);
  assert.equal(await page.locator('#reading-stats-chart .reading-stats-bar').count(), 30, '默认展示近 30 天柱状图');
  assert.equal(await page.locator('#reading-stats-chart .reading-stats-bar.is-today').count(), 1);
  const todayBar = await page.locator('#reading-stats-chart .reading-stats-bar.is-today').getAttribute('title');
  assert.match(todayBar, /2 分钟/, `今日柱状图提示应包含时长：${todayBar}`);
  const booksText = await page.locator('#reading-stats-books').textContent();
  assert.ok(booksText.includes(libraryData.items[0].title), `排行应显示书名：${booksText}`);
  assert.match(booksText, /2 分钟/, '排行应显示阅读时长');
  assert.equal(await page.locator('#reading-stats-empty').isVisible(), false);
  await page.screenshot({ path: path.join(resultsDir, 'reader-stats.png') });
  // 切换统计范围
  await page.locator('[data-stats-days="7"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#reading-stats-chart .reading-stats-bar').length === 7);
  assert.equal(await page.locator('[data-stats-days="7"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-stats-days="30"]').getAttribute('aria-pressed'), 'false');
  await page.locator('#reading-stats-close').click();
  await page.locator('#reading-stats-dialog').waitFor({ state: 'hidden' });

  // 10) 从笔记视图也能打开阅读统计
  await page.locator('.nav[data-view="notes"]').click();
  await page.locator('#open-reading-stats-notes').click();
  await page.locator('#reading-stats-dialog[open]').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#reading-stats-chart .reading-stats-bar').length === 7);
  await page.locator('#reading-stats-close').click();
  await page.locator('#reading-stats-dialog').waitFor({ state: 'hidden' });

  // 11) 未配置 AI 时给出配置提示与入口
  await page.unroute('**/api/ai');
  await page.route('**/api/ai', route => route.fulfill({ json: { available: true, configured: false, baseUrl: '', model: '', hasApiKey: false } }));
  await page.locator('.nav[data-view="library"]').click();
  await page.locator('.library-cover-tile .library-cover-open').first().waitFor();
  await page.locator('.library-cover-tile .library-cover-open').first().dblclick();
  await page.locator('#reader:not([hidden])').waitFor();
  await page.locator('#reader-content > *').first().waitFor();
  await page.locator('#reader-assistant-toggle').click();
  await page.locator('#reader-assistant:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelector('#reader-assistant').dataset.aiConfigured === 'false');
  assert.equal(await page.locator('#reader-assistant-config').isVisible(), true, '未配置 AI 时应显示配置提示');
  assert.equal(await page.locator('#reader-assistant-send').isDisabled(), true);
  assert.equal(await page.locator('#reader-assistant-summary').isDisabled(), true);
  await page.locator('#reader-assistant-open-config').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.locator('#view-settings:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelector('#view-settings [data-settings="ai-settings-title"]')?.getAttribute('aria-pressed') === 'true');
  assert.equal(await page.locator('#group-ai-settings-title').isVisible(), true, '应跳转到设置中心 AI 配置分区');

  assert.deepEqual(pageErrors, []);
  console.log('check-reader-plus OK：语音朗读（语音选择/开始/暂停继续/自动翻页/语速/定时关闭/停止/关闭阅读器停止）、划词翻译（词典模式/句子翻译/复制/错误重试/Esc 关闭）、AI 读书助手（总结本章/连续提问带历史/失败提示/清空/选中文字问 AI/未配置提示与跳转设置）、阅读统计（翻页与时长上报、四张卡片、30/7 天柱状图、今日高亮、书籍排行、书库与笔记入口）');
} finally {
  await browser?.close().catch(() => {});
  await service?.close().catch(() => {});
  assert.equal(path.dirname(await realpath(dataDir)), tempRoot);
  await rm(dataDir, { recursive: true, force: true });
}
