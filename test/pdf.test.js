import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PDF_PREFS_DEFAULTS, sanitizePdfPrefs, loadPdfPrefs, savePdfPrefs,
  spreadPages, spreadStartOf, nextSpreadPage, prevSpreadPage,
  parsePageInput, clampZoomPercent, nextZoomStep,
} from '../public/pdf-reader.js';
import { buildPdf } from './fixtures/pdf.js';

test('PDF preferences default to fit-page single layout and clamp invalid values', () => {
  assert.deepEqual(PDF_PREFS_DEFAULTS, { layout: 'single', zoomMode: 'fit-page', zoomPercent: 100, rotation: 0 });
  assert.deepEqual(sanitizePdfPrefs({ layout: 'double', zoomMode: 'fit-width', zoomPercent: 180, rotation: 90 }),
    { layout: 'double', zoomMode: 'fit-width', zoomPercent: 180, rotation: 90 });
  assert.deepEqual(sanitizePdfPrefs({ layout: 'grid', zoomMode: 'weird', zoomPercent: 9999, rotation: 45 }),
    { layout: 'single', zoomMode: 'fit-page', zoomPercent: 400, rotation: 0 });
  assert.equal(sanitizePdfPrefs({ zoomPercent: 1 }).zoomPercent, 25);
  assert.deepEqual(sanitizePdfPrefs(null), PDF_PREFS_DEFAULTS);
});

test('PDF preferences persist through localStorage when available', () => {
  const store = new Map();
  const original = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
  };
  try {
    savePdfPrefs({ layout: 'double', zoomMode: 'actual', zoomPercent: 150, rotation: 270 });
    assert.deepEqual(loadPdfPrefs(), { layout: 'double', zoomMode: 'actual', zoomPercent: 150, rotation: 270 });
    store.set('booknest.pdf.prefs', '{bad json');
    assert.deepEqual(loadPdfPrefs(), PDF_PREFS_DEFAULTS);
  } finally {
    if (original === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = original;
  }
});

test('double-page layout keeps the cover alone then pairs pages and groups navigation', () => {
  assert.deepEqual(spreadPages(0, 5, 'single'), [0]);
  assert.deepEqual(spreadPages(3, 5, 'single'), [3]);
  // 双页：封面单独，其后 2-3、4-5 成组
  assert.deepEqual(spreadPages(0, 5, 'double'), [0]);
  assert.deepEqual(spreadPages(1, 5, 'double'), [1, 2]);
  assert.deepEqual(spreadPages(2, 5, 'double'), [1, 2]);
  assert.deepEqual(spreadPages(3, 5, 'double'), [3, 4]);
  assert.deepEqual(spreadPages(4, 5, 'double'), [3, 4]);
  // 偶数页时最后一组只有一页
  assert.deepEqual(spreadPages(3, 4, 'double'), [3]);
  // 越界输入会被收敛
  assert.deepEqual(spreadPages(99, 5, 'double'), [3, 4]);
  assert.deepEqual(spreadPages(-3, 5, 'double'), [0]);
  assert.deepEqual(spreadPages(0, 1, 'double'), [0]);
  assert.equal(spreadStartOf(2, 5, 'double'), 1);

  assert.equal(nextSpreadPage(0, 5, 'double'), 1);
  assert.equal(nextSpreadPage(1, 5, 'double'), 3);
  assert.equal(nextSpreadPage(3, 5, 'double'), null);
  assert.equal(nextSpreadPage(0, 5, 'single'), 1);
  assert.equal(nextSpreadPage(4, 5, 'single'), null);
  assert.equal(prevSpreadPage(0, 5, 'double'), null);
  assert.equal(prevSpreadPage(1, 5, 'double'), 0);
  assert.equal(prevSpreadPage(3, 5, 'double'), 1);
  assert.equal(prevSpreadPage(4, 5, 'double'), 1);
  assert.equal(prevSpreadPage(2, 5, 'single'), 1);
});

test('page input parsing rejects out-of-range and non numeric values', () => {
  assert.equal(parsePageInput('1', 5), 0);
  assert.equal(parsePageInput(' 5 ', 5), 4);
  assert.equal(parsePageInput('03', 5), 2);
  assert.equal(parsePageInput('0', 5), null);
  assert.equal(parsePageInput('6', 5), null);
  assert.equal(parsePageInput('-1', 5), null);
  assert.equal(parsePageInput('1.5', 5), null);
  assert.equal(parsePageInput('abc', 5), null);
  assert.equal(parsePageInput('', 5), null);
  assert.equal(parsePageInput(null, 5), null);
});

test('zoom stepping visits predefined stops and clamps at both ends', () => {
  assert.equal(nextZoomStep(100, 1), 110);
  assert.equal(nextZoomStep(100, -1), 90);
  assert.equal(nextZoomStep(105, 1), 110);
  assert.equal(nextZoomStep(105, -1), 100);
  assert.equal(nextZoomStep(400, 1), 400);
  assert.equal(nextZoomStep(25, -1), 25);
  assert.equal(clampZoomPercent(5), 25);
  assert.equal(clampZoomPercent(999), 400);
  assert.equal(clampZoomPercent('150'), 150);
});

test('test fixture builds a valid-looking PDF with header, xref, pages and outline', () => {
  const buffer = buildPdf({ pageCount: 5 });
  const text = buffer.toString('latin1');
  assert.ok(buffer.subarray(0, 5).equals(Buffer.from('%PDF-')));
  assert.match(text, /\/Count 5/);
  assert.match(text, /\/Type \/Outlines \/First \d+ 0 R/);
  assert.match(text, /\(Chapter One\)/);
  assert.match(text, /<FEFF7B2C4E8C7AE000204E2D658768079898>/);
  const startxref = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 4), 'xref');
  // 每个 xref 记录的偏移都指向对应对象
  const xref = text.slice(startxref);
  const entries = [...xref.matchAll(/^(\d{10}) 00000 n $/gm)].map(match => Number(match[1]));
  assert.equal(entries.length, 18);
  entries.forEach((offset, index) => {
    assert.ok(text.startsWith(`${index + 1} 0 obj`, offset), `object ${index + 1} offset mismatch`);
  });
  assert.match(text, /%%EOF\s*$/);
});
