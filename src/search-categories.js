// Playwright 会把该函数序列化进页面执行：内部不要引用外部变量或 import。
export function extractCategoriesDom() {
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  const slugFromName = name => clean(name).replace(/[&,.'"()]/g, '').replace(/ /g, '-');
  const countOf = el => {
    const match = (el?.textContent || '').match(/(\d[\d,]*)/);
    return match ? Number(match[1].replace(/,/g, '')) : 0;
  };
  const categories = [];
  const seen = new Set();
  for (const container of document.querySelectorAll('.subcategories-container')) {
    const heading = container.querySelector('h3.category-name');
    const anchor = heading?.querySelector('a[href*="/category/"]');
    const idMatch = (anchor?.getAttribute('href') || '').match(/^\/category\/(\d+)(?:\/|$)/);
    if (!heading || !anchor || !idMatch) continue;
    const id = idMatch[1];
    const name = clean(anchor.textContent);
    if (!name || seen.has(id)) continue;
    const slug = slugFromName(name) || 'category';
    const path = `/category/${id}/${slug}`;
    const children = [];
    const childSeen = new Set();
    for (const item of container.querySelectorAll('li.subcategory-name')) {
      const link = item.querySelector('a[href*="/category/"]');
      if (!link) continue;
      const href = (link.getAttribute('href') || '').replace(/\/+$/, '');
      const match = href.match(/^\/category\/(\d+)(?:\/([^/?#]+))?$/);
      if (!match || match[1] === id || childSeen.has(match[1])) continue;
      const clone = link.cloneNode(true);
      clone.querySelector('.books-count')?.remove();
      const childName = clean(clone.textContent);
      if (!childName) continue;
      const childPath = `/category/${match[1]}${match[2] ? `/${match[2]}` : `/${slugFromName(childName) || 'category'}`}`;
      childSeen.add(match[1]);
      children.push({
        id: match[1],
        name: childName,
        path: childPath,
        searchPath: `${childPath}/s/`,
        count: countOf(link.querySelector('.books-count') || link),
      });
    }
    seen.add(id);
    categories.push({
      id,
      name,
      path,
      searchPath: `${path}/s/`,
      count: children.reduce((sum, child) => sum + child.count, 0),
      children,
    });
  }
  return { categories };
}
