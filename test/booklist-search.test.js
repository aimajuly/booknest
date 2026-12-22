import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BOOKLIST_ORDERS, booklistBooksPath, booklistSearchPath, booklistSearchQuery, demoBooklistSearch,
  normalizeBooklistBooksPage, normalizeBooklistSearch, parseBooklistUrl,
} from '../src/booklist-search.js';

const site = 'https://books.example';

test('booklist search: query parameters are validated and defaults are stable', () => {
  assert.deepEqual(booklistSearchQuery({}), { page: 1, query: '', order: 'popular', language: '' });
  assert.deepEqual(booklistSearchQuery({ query: '  科幻  ', order: 'bestmatch', language: 'chinese', page: '3' }), {
    page: 3, query: '科幻', order: 'bestmatch', language: 'chinese',
  });
  assert.deepEqual(booklistSearchQuery({ query: 'x', order: 'drop table', language: '中文', page: 0 }), {
    page: 1, query: 'x', order: 'popular', language: '',
  });
  assert.deepEqual(booklistSearchQuery({ page: 99999, query: 'a'.repeat(300) }), {
    page: 1, query: 'a'.repeat(120), order: 'popular', language: '',
  });
  assert.deepEqual(BOOKLIST_ORDERS.map(item => item.value), ['popular', 'date_created', 'date_updated', 'bestmatch']);
});

test('booklist search: request paths target the public booklist page API', () => {
  const path = booklistSearchPath({ page: 2, query: '雨果奖', order: 'date_created', language: 'chinese' });
  const url = new URL(path, site);
  assert.equal(url.pathname, '/papi/booklist/get-page/2');
  assert.equal(url.searchParams.get('access'), 'public');
  assert.equal(url.searchParams.get('order'), 'date_created');
  assert.equal(url.searchParams.get('searchQuery'), '雨果奖');
  assert.equal(url.searchParams.get('color'), 'all');
  assert.deepEqual(url.searchParams.getAll('languages[]'), ['chinese']);
  assert.equal(new URL(booklistSearchPath({ page: 1 }), site).searchParams.has('languages[]'), false);
  const books = new URL(booklistBooksPath({ id: '39160', hash: 'c8595d', page: 3 }), site);
  assert.equal(books.pathname, '/papi/booklist/39160/get-books/3');
  assert.equal(books.searchParams.get('hash'), 'c8595d');
  assert.equal(books.searchParams.get('order'), 'date_saved');
});

test('booklist search: only same-site /booklist/<id>/<hash> links are accepted', () => {
  assert.deepEqual(parseBooklistUrl('https://books.example/booklist/39160/c8595d/list.html?x=1#top', site), {
    url: 'https://books.example/booklist/39160/c8595d/list.html', id: '39160', hash: 'c8595d',
  });
  for (const bad of ['https://other.example/booklist/39160/c8595d/list.html', 'https://books.example/book/123/abc/title.html', 'https://books.example/booklist/abc/c8595d/list.html']) {
    assert.throws(() => parseBooklistUrl(bad, site));
  }
});

test('booklist search: response normalisation filters unsafe links and keeps card metadata', () => {
  const payload = {
    success: 1, nextPage: 2, readlists: [
      {
        id: 39160, href: '/booklist/39160/c8595d/people.html', title: ' 人类丰富的精神世界 ', author: 'XXLing',
        authorProfile: '/profile/10433217/1e0b65', authorAvatar: 'https://cdn.example/a.jpg', quantity: '461', views: '136K',
        comments: 10, description: ' 文学。小说。科幻。 ', editorsChoice: true,
        books: [
          { id: '/book/1/abc', link: '/book/1/abc/title.html', title: '长日将尽', author: '石黑一雄', coverUrl: 'https://cdn.example/c.jpg' },
          { link: 'https://evil.example/book/2/x', title: '外部链接', coverUrl: 'https://cdn.example/x.jpg' },
          { link: '/books/3/y', title: '非书籍路径' },
          { link: '/book/4/def', title: '', coverUrl: 'javascript:alert(1)' },
        ],
      },
      { id: 2, href: 'https://other.example/booklist/2/abc/x.html', title: '跨站' },
      { id: 3, href: '/booklist/3/zzz/x.html', title: '', quantity: '1.5K', authorAvatar: 'javascript:alert(1)', books: [{ link: '/book/5/ghi', title: '无封面', coverUrl: 'http://insecure.example/c.jpg' }] },
      null,
    ],
  };
  const result = normalizeBooklistSearch(payload, site, 1);
  assert.equal(result.page, 1);
  assert.equal(result.hasMore, true);
  assert.equal(result.nextPage, 2);
  assert.equal(result.booklists.length, 2);
  const [first, second] = result.booklists;
  assert.equal(first.id, '39160');
  assert.equal(first.url, 'https://books.example/booklist/39160/c8595d/people.html');
  assert.equal(first.title, '人类丰富的精神世界');
  assert.equal(first.quantity, 461);
  assert.equal(first.views, '136K');
  assert.equal(first.comments, '10');
  assert.equal(first.description, '文学。小说。科幻。');
  assert.equal(first.editorsChoice, true);
  assert.equal(first.authorUrl, '/profile/10433217/1e0b65');
  assert.deepEqual(first.preview, [{
    id: '/book/1/abc/title.html', url: 'https://books.example/book/1/abc/title.html', title: '长日将尽', author: '石黑一雄', cover: 'https://cdn.example/c.jpg',
  }]);
  assert.equal(second.title, '未命名书单');
  assert.equal(second.quantity, 1500);
  assert.equal(second.avatar, '');
  assert.deepEqual(second.preview, [{ id: '/book/5/ghi', url: 'https://books.example/book/5/ghi', title: '无封面', author: '', cover: '' }]);
});

test('booklist search: API errors and missing pagination are reported, not treated as results', () => {
  assert.deepEqual(normalizeBooklistSearch({ success: 1, readlists: [], nextPage: false }, site), { page: 1, booklists: [], hasMore: false, nextPage: null });
  assert.equal(normalizeBooklistSearch({ success: 1, readlists: [] }, site, 4).hasMore, false);
  assert.equal(normalizeBooklistSearch({ success: 1, readlists: [], nextPage: true }, site, 4).nextPage, 5);
  assert.equal(normalizeBooklistSearch({ success: 1, readlists: [], nextPage: 2 }, site, 4).nextPage, null);
  assert.throws(() => normalizeBooklistSearch({ success: 0, error: 'Please log in' }, site), /Please log in/);
  assert.throws(() => normalizeBooklistSearch(null, site), /无法识别/);
});

test('booklist books: paginated POST records are validated and normalised', () => {
  const payload = {
    success: 1,
    books: [
      {
        book: {
          id: 128805366, href: '/book/o2m8MBPPq0/book.html', title: '长日将尽', author: '石黑一雄', year: 2018, language: 'chinese',
          extension: 'epub', filesize: 428051, filesizeString: '418 KB', publisher: '上海译文出版社', identifier: '9787532762812',
          cover: 'https://cdn.example/cover.jpg', dl: '/dl/private-token', readOnlineUrl: 'https://reader.example/read?key=private', hash: 'd305f6',
        },
      },
      { id: '/book/2/abc', url: 'https://books.example/book/2/abc/x.html', title: '纯对象格式', author: '作者', extension: 'PDF', filesizeString: '2 MB' },
    ],
    pagination: { limit: 20, current: 2, before: 1, next: 3, total_items: 461, total_pages: 24 },
  };
  const result = normalizeBooklistBooksPage(payload, site, 1);
  assert.equal(result.books.length, 2);
  assert.deepEqual(result.books[0], {
    id: '/book/o2m8MBPPq0/book.html', url: 'https://books.example/book/o2m8MBPPq0/book.html', title: '长日将尽', author: '石黑一雄',
    year: '2018', language: 'chinese', format: 'EPUB', size: '418 KB', publisher: '上海译文出版社', isbn: '9787532762812', cover: 'https://cdn.example/cover.jpg',
  });
  assert.equal(result.books[0].dl, undefined);
  assert.equal(JSON.stringify(result).includes('private-token'), false);
  assert.equal(result.books[1].format, 'PDF');
  assert.equal(result.books[1].cover, undefined);
  assert.deepEqual(result.pagination, { current: 2, totalPages: 24, totalItems: 461, next: 3 });
});

test('booklist books: last page, gaps and malformed pages are handled', () => {
  const last = normalizeBooklistBooksPage({ success: 1, books: [{ href: '/book/1/a', title: 'A' }], pagination: { current: 24, next: false, total_items: 461, total_pages: 24 } }, site, 24);
  assert.deepEqual(last.pagination, { current: 24, totalPages: 24, totalItems: 461, next: null });
  const gap = normalizeBooklistBooksPage({ success: 1, books: [], pagination: { current: 5, next: 6, total_pages: 9 } }, site, 5);
  assert.equal(gap.books.length, 0);
  assert.equal(gap.pagination.next, 6);
  const beyond = normalizeBooklistBooksPage({ success: 1, books: [], pagination: { current: 3, next: 2, total_pages: 9 } }, site, 3);
  assert.equal(beyond.pagination.next, null);
  assert.equal(normalizeBooklistBooksPage({ success: 1, books: [] }, site, 1).pagination.next, null);
  assert.throws(() => normalizeBooklistBooksPage({ success: 0, error: 'Requested page not found' }, site, 2), /Requested page not found/);
  assert.throws(() => normalizeBooklistBooksPage({ success: 1 }, site, 2), /未返回书籍数组/);
  assert.throws(() => normalizeBooklistBooksPage({ success: 1, books: [{ href: 'https://evil.example/book/1/a', title: 'x' }] }, site, 1), /无效的书籍链接/);
  assert.throws(() => normalizeBooklistBooksPage({ success: 1, books: [{ href: '/book/1/a', title: ' ' }] }, site, 1), /缺少书名/);
});

test('booklist demo: searchable demo lists work offline', () => {
  const all = demoBooklistSearch(site, {});
  assert.equal(all.booklists.length, 2);
  assert.equal(all.hasMore, false);
  const filtered = demoBooklistSearch(site, { query: '科学' });
  assert.equal(filtered.booklists.length, 1);
  assert.match(filtered.booklists[0].url, /^https:\/\/books\.example\/booklist\/90002\/demo02\/.+\.html$/);
  assert.equal(demoBooklistSearch(site, { query: '不存在的主题' }).booklists.length, 0);
});
