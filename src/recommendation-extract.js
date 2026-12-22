// Playwright 会把该函数序列化进页面执行：内部不要引用外部变量或 import。
export function extractRecommendationsDom() {
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  const httpsUrl = value => {
    try {
      const url = new URL(value, location.href);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  };
  const books = [];
  const seen = new Set();
  for (const anchor of document.querySelectorAll('z-masonry[source="recommend"] a[href*="/book/"]')) {
    let url;
    try { url = new URL(anchor.getAttribute('href') || '', location.href); } catch { continue; }
    if (url.origin !== location.origin || !/^\/book\/[\w-]+/.test(url.pathname)) continue;
    const key = url.pathname.split('/')[2];
    if (!key || seen.has(key)) continue;
    const coverEl = anchor.querySelector('z-cover');
    const img = anchor.querySelector('img');
    const title = clean(coverEl?.getAttribute('title')) || clean(img?.alt).split(' — ')[0] || clean(anchor.getAttribute('title'));
    if (!title) continue;
    const coverSource = img?.getAttribute('src') || img?.getAttribute('data-src') || img?.getAttribute('data-original') || img?.currentSrc || coverEl?.getAttribute('cover') || '';
    seen.add(key);
    books.push({
      id: url.pathname,
      url: url.href,
      title,
      author: clean(coverEl?.getAttribute('author') || ''),
      cover: httpsUrl(coverSource),
      year: '',
      language: '',
      format: '',
      size: '',
    });
  }
  const explore = document.querySelector('.recommendations .z-recommend a[href], .z-recommend a[href]');
  return {
    books,
    heading: clean(document.querySelector('.recommendations h2')?.textContent || ''),
    exploreUrl: explore ? httpsUrl(explore.getAttribute('href')) : '',
  };
}
