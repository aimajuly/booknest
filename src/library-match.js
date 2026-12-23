// 书名 / 文件名近似匹配：去掉空白、标点与符号后比较，用于“书库已有”判定与移动文件后重新入库的去重。
// 仅用于名称层面的候选识别；调用方仍需确认书库文件可用或格式匹配。

const SEQUEL = /^(?:前传|后传|外传|新传|续集|续作|续|番外|第?[0-9０-９一二三四五六七八九十百]+[部卷册季集])/u;

export function matchNameKey(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function fileStem(filename) {
  const base = String(filename || '').split(/[\\/]/).pop() || '';
  return base.replace(/\.[^.]+$/, '');
}

function keysOf(source) {
  const keys = [];
  const title = matchNameKey(source?.title);
  if (title.length >= 2) keys.push({ key: title, kind: 'title' });
  const filename = source?.filename ? fileStem(source.filename) : '';
  const fileKey = matchNameKey(filename);
  if (fileKey.length >= 2 && fileKey !== title) keys.push({ key: fileKey, kind: 'filename' });
  return keys;
}

export function matchKeysOf(entry) {
  return keysOf(entry);
}

function authorKey(value) {
  return matchNameKey(value);
}

// true = 作者一致或包含；false = 明显不一致；null = 至少一方没有作者信息。
export function authorCompatible(left, right) {
  const a = authorKey(left);
  const b = authorKey(right);
  if (!a || !b) return null;
  return a === b || a.includes(b) || b.includes(a);
}

// 返回最佳名称匹配：{ kind: 'exact' | 'contained', score, entryTitle, entryFilename }；不匹配返回 null。
export function nameSimilarity(entry, book) {
  const entryKeys = keysOf(entry);
  const bookKeys = keysOf(book);
  if (!entryKeys.length || !bookKeys.length) return null;
  const author = authorCompatible(entry?.author, book?.author);
  let best = null;
  for (const left of entryKeys) for (const right of bookKeys) {
    const a = left.key, b = right.key;
    if (a.length < 2 || b.length < 2) continue;
    let kind = '';
    let shorter = '';
    let longer = '';
    let prefix = false;
    if (a === b) {
      kind = 'exact';
      shorter = longer = a;
    } else if (a.includes(b)) {
      kind = 'contained'; shorter = b; longer = a; prefix = a.startsWith(b);
    } else if (b.includes(a)) {
      kind = 'contained'; shorter = a; longer = b; prefix = b.startsWith(a);
    }
    if (!kind) continue;
    // 作者明显不一致时，只有较长的名称（>= 4 字）才按关键词重合认定；短书名容易误伤同名异书。
    if (author === false && shorter.length < 4) continue;
    if (kind === 'contained') {
      const remainder = prefix ? longer.slice(shorter.length) : longer.replace(shorter, '');
      // 避免把系列续作（如「三体」与「三体前传」）当成同一本。
      if (shorter.length <= 6 && SEQUEL.test(remainder)) continue;
      // 短名称只接受作者一致的前缀扩展；没有作者信息时要求名称本身足够长。
      if (shorter.length < 4 && author !== true) continue;
      if (shorter.length < 3 && !(author === true && prefix)) continue;
    }
    let score = kind === 'exact' ? 100 : 70 + Math.round(20 * shorter.length / longer.length);
    if (left.kind === 'title') score += 6;
    if (right.kind === 'title') score += 4;
    if (author === true) score += 4;
    else if (author === false) score -= 8;
    if (!best || score > best.score) {
      best = {
        kind, score,
        entryTitle: String(entry?.title || ''),
        entryFilename: String(entry?.filename || ''),
        entryKey: left.kind, bookKey: right.kind,
      };
    }
  }
  return best;
}

// 供测试与索引使用：一个名称键的全部二元片段，用于快速筛出可能包含关系的书库条目。
export function nameGrams(key) {
  const grams = new Set();
  for (let i = 0; i < key.length - 1; i++) grams.add(key.slice(i, i + 2));
  return grams;
}
