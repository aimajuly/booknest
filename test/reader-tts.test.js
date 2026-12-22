import test from 'node:test';
import assert from 'node:assert/strict';
import { splitSpeechText, clampRate, pickVoice, formatCountdown, TTS_MAX_CHUNK } from '../public/tts.js';

test('splitSpeechText splits Chinese sentences and keeps punctuation', () => {
  const chunks = splitSpeechText('第一句话。第二句话！第三句话？');
  assert.deepEqual(chunks, ['第一句话。第二句话！第三句话？']);
  const long = splitSpeechText('这是一段很长的文字，'.repeat(40));
  assert.ok(long.length > 1, '长文本应切成多段');
  assert.ok(long.every(chunk => chunk.length <= TTS_MAX_CHUNK), '每段不应超过上限');
  assert.equal(long.join(''), '这是一段很长的文字，'.repeat(40), '切分不应丢字');
});

test('splitSpeechText handles paragraphs, English text and hard limits', () => {
  const chunks = splitSpeechText('First paragraph.\n\nSecond paragraph is here. It has two sentences!');
  assert.deepEqual(chunks, ['First paragraph.', 'Second paragraph is here. It has two sentences!']);
  const huge = splitSpeechText('字'.repeat(420), 100);
  assert.deepEqual(huge.map(chunk => chunk.length), [100, 100, 100, 100, 20]);
  assert.deepEqual(splitSpeechText('   \n\u00a0 '), []);
  const mixed = splitSpeechText('Hello world. This is a test. '.repeat(12), 60);
  assert.ok(mixed.every(chunk => chunk.length <= 60));
  assert.ok(mixed.join(' ').includes('Hello world.'));
});

test('clampRate snaps to supported rates', () => {
  assert.equal(clampRate(1.1), 1);
  assert.equal(clampRate(1.4), 1.5);
  assert.equal(clampRate('2'), 2);
  assert.equal(clampRate('bad', 1), 1);
  assert.equal(clampRate(0.2), 0.75);
  assert.equal(clampRate(9), 2);
});

test('pickVoice prefers preferred URI then Chinese voices', () => {
  const voices = [
    { name: 'English', lang: 'en-US', voiceURI: 'en' },
    { name: '中文普通', lang: 'zh-TW', voiceURI: 'tw' },
    { name: '中文大陆', lang: 'zh-CN', voiceURI: 'cn' },
  ];
  assert.equal(pickVoice(voices, 'en').voiceURI, 'en', '显式选择优先');
  assert.equal(pickVoice(voices, '').voiceURI, 'cn', '默认优先 zh-CN');
  assert.equal(pickVoice(voices, 'missing').voiceURI, 'cn');
  assert.equal(pickVoice([voices[0]], ''), null, '没有中文语音时交给系统默认');
  assert.equal(pickVoice([], 'cn'), null);
  assert.equal(pickVoice(null), null);
});

test('formatCountdown renders mm:ss', () => {
  assert.equal(formatCountdown(0), '00:00');
  assert.equal(formatCountdown(59_001), '01:00');
  assert.equal(formatCountdown(15 * 60_000), '15:00');
  assert.equal(formatCountdown(-50), '00:00');
});
