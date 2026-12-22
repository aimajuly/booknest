import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './utils.js';

const MAX_SHELVES = 30;
const MAX_NAME = 40;
const MAX_TOMBSTONES = 200;
const ALLOWED_CRITERIA = new Set([
  'query', 'format', 'source', 'version', 'language', 'availability', 'syncStatus',
  'reading', 'favorite', 'tag', 'author', 'series', 'sort', 'direction',
]);
const ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function clean(value, limit = 300) {
  return typeof value === 'string'
    ? value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '').replace(/\s+/gu, ' ').trim().slice(0, limit)
    : '';
}

function isoOr(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

export function sanitizeShelfName(value) {
  const name = clean(value, MAX_NAME);
  if (!name) throw new Error('请填写智能书架名称');
  return name;
}

export function sanitizeShelfCriteria(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('智能书架筛选条件无效');
  const criteria = {};
  for (const [key, value] of Object.entries(input)) {
    if (!ALLOWED_CRITERIA.has(key)) continue;
    const text = clean(typeof value === 'boolean' ? (value ? '1' : '') : value, key === 'query' ? 300 : 120);
    if (text) criteria[key] = text;
  }
  if (!Object.keys(criteria).some(key => !['sort', 'direction'].includes(key))) {
    throw new Error('请先设置搜索词或筛选条件，再保存为智能书架');
  }
  return criteria;
}

function isStoredShelf(shelf) {
  return shelf && typeof shelf === 'object' && ID_PATTERN.test(shelf.id)
    && typeof shelf.name === 'string' && shelf.name.length > 0 && shelf.name.length <= MAX_NAME
    && shelf.criteria && typeof shelf.criteria === 'object' && !Array.isArray(shelf.criteria)
    && Object.keys(shelf.criteria).every(key => ALLOWED_CRITERIA.has(key) && typeof shelf.criteria[key] === 'string');
}

function normalizeShelf(raw) {
  if (!isStoredShelf(raw)) return null;
  const createdAt = isoOr(raw.createdAt) || new Date().toISOString();
  return {
    id: raw.id, name: raw.name, criteria: { ...raw.criteria }, createdAt,
    updatedAt: isoOr(raw.updatedAt) || createdAt,
  };
}

function canonicalCriteria(criteria = {}) {
  return Object.keys(criteria).sort().map(key => [key, criteria[key]]);
}

function canonicalShelfText(shelf) {
  return JSON.stringify([shelf.name, canonicalCriteria(shelf.criteria), shelf.createdAt, shelf.updatedAt]);
}

function canonicalShelves(shelves, tombstones) {
  const list = [...shelves].sort((a, b) => a.id.localeCompare(b.id))
    .map(shelf => [shelf.id, shelf.name, canonicalCriteria(shelf.criteria), shelf.createdAt, shelf.updatedAt]);
  const dead = [...tombstones].sort((a, b) => a.id.localeCompare(b.id)).map(item => [item.id, item.deletedAt]);
  return JSON.stringify({ shelves: list, tombstones: dead });
}

export async function createLibraryShelves({ dataDir }) {
  const file = path.join(dataDir, 'library-shelves.json');
  let shelves = [];
  let tombstones = [];
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (parsed?.version === 1 && Array.isArray(parsed.shelves)) {
      shelves = parsed.shelves.filter(isStoredShelf).slice(0, MAX_SHELVES).map(shelf => ({
        ...shelf, criteria: { ...shelf.criteria },
        createdAt: isoOr(shelf.createdAt) || new Date().toISOString(),
        updatedAt: isoOr(shelf.updatedAt) || isoOr(shelf.createdAt) || new Date().toISOString(),
      }));
      if (Array.isArray(parsed.tombstones)) {
        tombstones = parsed.tombstones
          .filter(item => item && ID_PATTERN.test(item.id) && isoOr(item.deletedAt))
          .map(item => ({ id: item.id, deletedAt: isoOr(item.deletedAt) }))
          .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
          .slice(0, MAX_TOMBSTONES);
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  const snapshot = () => ({ shelves: shelves.map(shelf => ({ ...shelf, criteria: { ...shelf.criteria } })) });

  async function persist(next, nextTombstones = tombstones) {
    const trimmed = [...nextTombstones]
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
      .slice(0, MAX_TOMBSTONES);
    await atomicJson(file, { version: 1, shelves: next, ...(trimmed.length ? { tombstones: trimmed } : {}) });
    shelves = next;
    tombstones = trimmed;
    return snapshot();
  }

  async function save(input = {}) {
    const name = sanitizeShelfName(input.name);
    const criteria = sanitizeShelfCriteria(input.criteria);
    const id = typeof input.id === 'string' && ID_PATTERN.test(input.id) ? input.id : '';
    if (id && !shelves.some(shelf => shelf.id === id)) throw new Error('找不到要更新的智能书架');
    if (shelves.some(shelf => shelf.id !== id && shelf.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      throw new Error('已有同名智能书架');
    }
    if (!id && shelves.length >= MAX_SHELVES) throw new Error(`最多保存 ${MAX_SHELVES} 个智能书架`);
    const now = new Date().toISOString();
    const next = id
      ? shelves.map(shelf => shelf.id === id ? { ...shelf, name, criteria, updatedAt: now } : shelf)
      : [...shelves, { id: randomUUID(), name, criteria, createdAt: now, updatedAt: now }];
    const cleared = id ? tombstones.filter(item => item.id !== id) : tombstones;
    return persist(next, cleared);
  }

  async function remove(input = {}) {
    const id = typeof input.id === 'string' && ID_PATTERN.test(input.id) ? input.id : '';
    if (!id || !shelves.some(shelf => shelf.id === id)) throw new Error('找不到要删除的智能书架');
    const now = new Date().toISOString();
    return persist(shelves.filter(shelf => shelf.id !== id), [...tombstones.filter(item => item.id !== id), { id, deletedAt: now }]);
  }

  // 从备份导入智能书架：合并模式按名称更新 / 追加（不超过上限），覆盖模式整体替换。
  async function importShelves(input, { replace = false } = {}) {
    if (!Array.isArray(input)) throw new Error('智能书架数据格式无效');
    if (input.length > MAX_SHELVES * 2) throw new Error('智能书架数量超出上限');
    const now = new Date().toISOString();
    const cleanShelves = [];
    for (const raw of input) {
      if (!raw || typeof raw !== 'object') continue;
      let name, criteria;
      try {
        name = sanitizeShelfName(raw.name);
        criteria = sanitizeShelfCriteria(raw.criteria);
      } catch { continue; }
      cleanShelves.push({
        id: typeof raw.id === 'string' && ID_PATTERN.test(raw.id) ? raw.id : randomUUID(),
        name,
        criteria,
        createdAt: isoOr(raw.createdAt) || now,
        updatedAt: isoOr(raw.updatedAt) || now,
      });
    }
    if (replace) {
      const unique = [];
      const seenNames = new Set();
      for (const shelf of cleanShelves) {
        const key = shelf.name.toLocaleLowerCase();
        if (seenNames.has(key)) continue;
        seenNames.add(key);
        unique.push(shelf);
        if (unique.length >= MAX_SHELVES) break;
      }
      await persist(unique, []);
      return { shelves: unique.length, added: unique.length, updated: 0, replaced: true };
    }
    const next = shelves.map(shelf => ({ ...shelf, criteria: { ...shelf.criteria } }));
    let added = 0, updated = 0;
    for (const shelf of cleanShelves) {
      const index = next.findIndex(item => item.name.toLocaleLowerCase() === shelf.name.toLocaleLowerCase());
      if (index >= 0) {
        if (JSON.stringify(next[index].criteria) !== JSON.stringify(shelf.criteria)) {
          next[index] = { ...next[index], criteria: shelf.criteria, updatedAt: now };
          updated++;
        }
        continue;
      }
      if (next.length >= MAX_SHELVES) continue;
      next.push({ ...shelf, id: next.some(item => item.id === shelf.id) ? randomUUID() : shelf.id });
      added++;
    }
    if (added || updated) {
      const liveIds = new Set(next.map(shelf => shelf.id));
      await persist(next, tombstones.filter(item => !liveIds.has(item.id)));
    }
    return { shelves: next.length, added, updated, replaced: false };
  }

  // 与远端智能书架合并：同 id 取更新时间较新者；删除通过墓碑传播；返回合并后的远端载荷。
  async function mergeRemote(remoteInput) {
    const localCanonical = canonicalShelves(shelves, tombstones);
    let remoteShelves = [];
    let remoteTombstones = [];
    if (remoteInput !== null && remoteInput !== undefined) {
      if (typeof remoteInput !== 'object' || Array.isArray(remoteInput)) return { invalid: true };
      if (remoteInput.version !== undefined && remoteInput.version !== 1) return { invalid: true };
      if (!Array.isArray(remoteInput.shelves)) return { invalid: true };
      if (remoteInput.tombstones !== undefined && !Array.isArray(remoteInput.tombstones)) return { invalid: true };
      if ((remoteInput.shelves?.length || 0) > MAX_SHELVES * 4 + 50 || (remoteInput.tombstones?.length || 0) > MAX_TOMBSTONES * 2) return { invalid: true };
      for (const raw of remoteInput.shelves || []) {
        const shelf = normalizeShelf(raw);
        if (shelf) remoteShelves.push(shelf);
      }
      for (const raw of remoteInput.tombstones || []) {
        if (raw && ID_PATTERN.test(raw.id) && isoOr(raw.deletedAt)) {
          remoteTombstones.push({ id: raw.id, deletedAt: isoOr(raw.deletedAt) });
        }
      }
    }
    const remoteCanonical = canonicalShelves(remoteShelves, remoteTombstones);

    const tombMap = new Map();
    for (const item of [...tombstones, ...remoteTombstones]) {
      const previous = tombMap.get(item.id);
      if (!previous || item.deletedAt > previous) tombMap.set(item.id, item.deletedAt);
    }
    const shelfMap = new Map();
    for (const shelf of shelves) shelfMap.set(shelf.id, shelf);
    for (const shelf of remoteShelves) {
      const previous = shelfMap.get(shelf.id);
      if (!previous) { shelfMap.set(shelf.id, shelf); continue; }
      if (shelf.updatedAt > previous.updatedAt) { shelfMap.set(shelf.id, shelf); continue; }
      if (shelf.updatedAt === previous.updatedAt && canonicalShelfText(shelf) > canonicalShelfText(previous)) {
        shelfMap.set(shelf.id, shelf);
      }
    }
    const kept = [];
    for (const shelf of shelfMap.values()) {
      const deletedAt = tombMap.get(shelf.id);
      if (deletedAt && deletedAt >= shelf.updatedAt) continue;
      kept.push(shelf);
    }
    kept.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    const nextShelves = kept.slice(0, MAX_SHELVES).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const activeTombs = [];
    for (const [id, deletedAt] of tombMap) {
      const revived = nextShelves.find(shelf => shelf.id === id);
      if (revived && revived.updatedAt > deletedAt) continue;
      activeTombs.push({ id, deletedAt });
    }
    activeTombs.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    const nextTombstones = activeTombs.slice(0, MAX_TOMBSTONES);
    const mergedCanonical = canonicalShelves(nextShelves, nextTombstones);
    const localChanged = mergedCanonical !== localCanonical;
    const remoteChanged = mergedCanonical !== remoteCanonical;
    if (localChanged) await persist(nextShelves, nextTombstones);
    return {
      invalid: false,
      localChanged,
      remoteChanged,
      counts: { shelves: nextShelves.length },
      payload: {
        version: 1,
        shelves: nextShelves.map(shelf => ({ ...shelf, criteria: { ...shelf.criteria } })),
        tombstones: nextTombstones,
      },
    };
  }

  return { snapshot, save, remove, importShelves, mergeRemote };
}
