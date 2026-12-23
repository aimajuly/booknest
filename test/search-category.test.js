import test from 'node:test';
import assert from 'node:assert/strict';
import { filtersFrom, buildSearchUrl } from '../src/utils.js';
import { adjacentSearchPages, searchPageUrl, sameSearchPath } from '../src/search-page.js';
import { SEARCH_FORMATS, SEARCH_LANGUAGES, SEARCH_TYPES } from '../src/search-options.js';

test('search filters accept category, content type, Kindle format and full language list', () => {
  const filters = filtersFrom({ category: '/category/1/Arts/', type: 'article', format: 'kindle-ready', language: 'traditional chinese', yearFrom: '2000', yearTo: '2026' });
  assert.deepEqual(filters, { format: 'KINDLE-READY', language: 'traditional chinese', yearFrom: '2000', yearTo: '2026', type: 'article', category: '/category/1/Arts' });
  assert.ok(SEARCH_FORMATS.some(item => item.value === 'KINDLE-READY'));
  assert.ok(SEARCH_LANGUAGES.length >= 100);
  assert.ok(SEARCH_TYPES.some(item => item.value === 'book'));
  assert.throws(() => filtersFrom({ category: 'https://evil.example/category/1' }), /分类/);
  assert.throws(() => filtersFrom({ category: '/category/abc' }), /分类/);
  assert.throws(() => filtersFrom({ type: 'video' }), /类型/);
  assert.throws(() => filtersFrom({ language: 'klingon' }), /语言/);
});

test('category search builds /category/<id>/<slug>/s/?q= URLs and category browsing omits q', () => {
  const filters = filtersFrom({ category: '/category/1/Arts', type: 'book', format: 'epub', language: 'english', yearFrom: '2010', yearTo: '2020' });
  const search = new URL(buildSearchUrl('https://zh.example', 'design history', filters, 2));
  assert.equal(search.pathname, '/category/1/Arts/s/');
  assert.equal(search.searchParams.get('q'), 'design history');
  assert.equal(search.searchParams.get('extensions[]'), 'epub');
  assert.equal(search.searchParams.get('languages[]'), 'english');
  assert.equal(search.searchParams.get('yearFrom'), '2010');
  assert.equal(search.searchParams.get('yearTo'), '2020');
  assert.equal(search.searchParams.get('content_type'), 'book');
  assert.equal(search.searchParams.get('page'), '2');

  const browse = new URL(buildSearchUrl('https://zh.example', '', filtersFrom({ category: '/category/40/Architecture' }), 3));
  assert.equal(browse.pathname, '/category/40/Architecture');
  assert.equal(browse.searchParams.has('q'), false);
  assert.equal(browse.searchParams.get('page'), '3');
});

test('category pagination links are validated against the same category and query', () => {
  const request = new URL(buildSearchUrl('https://zh.example', 'house', filtersFrom({ category: '/category/40/Architecture', format: 'pdf' }), 1));
  const page2 = new URL(buildSearchUrl('https://zh.example', 'house', filtersFrom({ category: '/category/40/Architecture', format: 'pdf' }), 2));
  const page3 = new URL(buildSearchUrl('https://zh.example', 'house', filtersFrom({ category: '/category/40/Architecture', format: 'pdf' }), 3));
  assert.equal(sameSearchPath(page2, request), true);
  assert.equal(sameSearchPath(new URL('https://zh.example/category/41/Graphic-Arts/s/?q=house'), request), false);
  assert.equal(sameSearchPath(new URL('https://zh.example/category/40/Architecture/s/?q=other'), request), false);
  const resolved = searchPageUrl(page2.href, request);
  assert.ok(resolved);
  assert.equal(resolved.searchParams.get('q'), 'house');
  assert.equal(resolved.searchParams.get('extensions[]'), 'pdf');
  const pagination = adjacentSearchPages([{ url: page2.href, direction: 'next' }, { url: page3.href }], page2, request, 2);
  assert.equal(pagination.hasNext, true);
  assert.equal(new URL(pagination.nextPageUrl).searchParams.get('page'), '3');
});

test('category browsing keeps its own path while paging and rejects other categories', () => {
  const request = new URL(buildSearchUrl('https://zh.example', '', filtersFrom({ category: '/category/1/Arts' }), 1));
  const page2 = new URL('https://zh.example/category/1/Arts?page=2');
  assert.equal(sameSearchPath(page2, request), true);
  assert.equal(sameSearchPath(new URL('https://zh.example/category/2?page=2'), request), false);
  const pagination = adjacentSearchPages([{ url: page2.href, direction: 'next' }], request, request, 1);
  assert.equal(pagination.hasNext, true);
  assert.equal(pagination.nextPageUrl, page2.href);
});
