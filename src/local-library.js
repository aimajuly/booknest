import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson, bookCoverUrl, safeFilename } from './utils.js';
import { coverVersion, createCoverCache } from './cover-cache.js';
import { matchesFb2Signature } from './convert-fb2.js';
import { hasEpubPackage } from './epub-layout.js';
import { catalog, originOf, queryLibrary, syncLabel } from './library-query.js';
import { decodedText, libraryMetadata } from './library-metadata.js';
import { matchKeysOf, nameGrams, nameSimilarity } from './library-match.js';

const formats = new Set(['EPUB', 'PDF', 'MOBI', 'AZW3', 'TXT', 'DJVU', 'FB2', 'CBZ', 'CBR', 'DEMO']);
const pageSize = 32;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function validId(value) {
  return typeof value === 'string' && idPattern.test(value);
}

function normalized(value, size) {
  return typeof value === 'string' ? value.trim().slice(0, size) : '';
}

const METADATA_FIELDS = { title: 500, author: 500, publisher: 500, year: 12, language: 80, isbn: 64, series: 200, seriesIndex: 20, description: 4000 };

function metadataField(key, value) {
  if (key === 'description') {
    return typeof value === 'string'
      ? value.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, METADATA_FIELDS.description)
      : '';
  }
  return normalized(value, METADATA_FIELDS[key]);
}

// This list also defines which fields are allowed to cross device boundaries.
function sharedFields(entry) {
  const result = {};
  for (const key of ['title', 'author', 'publisher', 'year', 'language', 'isbn']) {
    const value = normalized(entry?.[key], key === 'language' ? 80 : 500)
      .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '').toWellFormed();
    if (value) result[key] = value;
  }
  return result;
}

function timestamp(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function downloadTime(job) {
  return job.status === 'completed' && !job.reused && !job.linkedFile ? timestamp(job.finishedAt) : null;
}

function libraryDates(entry) {
  const exactAddedAt = timestamp(entry.addedAt);
  const addedAt = exactAddedAt || timestamp(entry.completedAt);
  return {
    addedAt,
    downloadedAt: timestamp(entry.downloadedAt),
    addedAtEstimated: !!addedAt && !exactAddedAt && entry.jobs.length > 0,
  };
}

export function fileFormat(filename, demo = false) {
  if (demo && filename.toLowerCase().endsWith('.demo.txt')) return 'DEMO';
  if (filename.toLowerCase().endsWith('.demo.txt')) return '';
  const extension = path.extname(filename).slice(1).toUpperCase();
  if (extension === 'DJV') return 'DJVU';
  return formats.has(extension) && extension !== 'DEMO' ? extension : '';
}

function bookFormat(value) {
  const format = normalized(value, 20).toUpperCase();
  return format === 'DJV' ? 'DJVU' : format;
}

function editionKey(value) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    const identifier = url.pathname.match(/^\/book\/[\w-]+(?=\/|$)/i)?.[0];
    if (url.protocol === 'https:' && !url.username && !url.password && identifier) return url.origin + identifier;
  } catch {
    // Ignore imported book URLs that cannot identify an edition.
  }
  return '';
}

function nativePath(file) {
  return typeof file === 'string' && file.length <= 32768 && !file.includes('\0') && path.isAbsolute(file)
    && (process.platform !== 'win32' || /^[a-z]:[\\/]|^\\\\[^.?]/i.test(file));
}

function pathKey(file) {
  if (/^[a-z]:[\\/]|^\\\\/i.test(file)) return path.win32.normalize(file).toLocaleLowerCase('en-US');
  return path.posix.normalize(file);
}

function savedForeignPath(job, filename) {
  const root = job.downloadRoot;
  const folder = job.folder || '';
  const foreign = process.platform === 'win32' ? path.posix : path.win32;
  if (!job.foreignDownloadRoot || typeof root !== 'string' || nativePath(root) || !foreign.isAbsolute(root)
      || /\u0000/u.test(root) || typeof folder !== 'string' || /[\\/:\u0000]/u.test(folder) || ['.', '..'].includes(folder)) return null;
  return foreign.join(root, folder, filename);
}

function isEpub(data) {
  if (data.length < 30 || data.readUInt32LE(0) !== 0x04034b50 || data.readUInt16LE(8) !== 0) return false;
  const nameBytes = data.readUInt16LE(26);
  const contentStart = 30 + nameBytes + data.readUInt16LE(28);
  const mime = 'application/epub+zip';
  return data.subarray(30, 30 + nameBytes).toString('ascii') === 'mimetype'
    && data.readUInt32LE(18) === mime.length
    && data.subarray(contentStart, contentStart + mime.length).toString('ascii') === mime;
}

function matchesFormat(data, format) {
  switch (format) {
    case 'PDF': return data.subarray(0, 5).toString('ascii') === '%PDF-';
    case 'EPUB': return isEpub(data);
    case 'MOBI':
    case 'AZW3': return data.subarray(60, 68).toString('ascii') === 'BOOKMOBI';
    case 'DJVU': return data.subarray(0, 8).toString('ascii') === 'AT&TFORM' && /^DJV[UM]/.test(data.subarray(12, 16).toString('ascii'));
    case 'FB2': return matchesFb2Signature(data);
    case 'TXT': return !!decodedText(data);
    case 'CBZ': return data[0] === 0x50 && data[1] === 0x4b && !isEpub(data);
    case 'CBR': return data.length >= 7 && data.subarray(0, 7).toString('latin1') === 'Rar!\x1a\x07\x00' || (data.length >= 8 && data.subarray(0, 8).toString('latin1') === 'Rar!\x1a\x07\x01\x00');
    case 'DEMO': return decodedText(data).startsWith('演示下载占位文件（不是电子书）');
    default: return false;
  }
}

async function inspectFile(file, format, demo) {
  if (!nativePath(file)) return { availability: 'missing' };
  if (!format || fileFormat(path.basename(file), demo) !== format) return { availability: 'invalid' };
  let handle;
  try {
    const candidate = await lstat(file);
    if (!candidate.isFile()) return { availability: 'invalid' };
    const canonical = await realpath(file);
    handle = await open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const info = await handle.stat();
    if (!info.isFile() || info.size === 0) return { availability: 'invalid' };
    const header = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (!matchesFormat(header.subarray(0, bytesRead), format)) {
      const epubZip = format === 'EPUB' && bytesRead >= 30 && header.readUInt32LE(0) === 0x04034b50;
      if (!epubZip || !await hasEpubPackage(handle.fd)) return { availability: 'invalid' };
    }
    return { availability: 'available', file: canonical, filename: path.basename(file), format, bytes: info.size,
      mtime: info.mtimeMs, ctime: info.ctimeMs };
  } catch (error) {
    return { availability: ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : 'unreadable' };
  } finally {
    await handle?.close();
  }
}

export async function inspectLibraryImport(file) {
  const format = fileFormat(path.basename(file));
  const result = await inspectFile(file, format, false);
  return result.availability === 'available' ? result : null;
}

export async function inspectLocalConversionSource(file) {
  if (!nativePath(file)) return null;
  const format = fileFormat(path.basename(file), false);
  if (!['TXT', 'EPUB', 'PDF', 'FB2', 'MOBI', 'AZW3'].includes(format)) return null;
  const inspected = await inspectFile(file, format, false);
  if (inspected.availability !== 'available') return null;
  const title = safeFilename(path.parse(inspected.filename).name.trim() || '本地文件');
  return { ...inspected, title, author: '', year: '', language: '' };
}

function jobIdForConversion(entry) {
  // Older builds can still read picker results as ordinary library entries.
  return entry.conversionJobId ?? entry.localConversionJobId;
}

function isStoredEntry(entry) {
  return entry && validId(entry.id) && (entry.file === null || typeof entry.file === 'string')
    && ['filename', 'title', 'author', 'format', 'year', 'language', 'completedAt'].every(key => typeof entry[key] === 'string')
    && (formats.has(entry.format) || entry.format === '')
    && Array.isArray(entry.jobs) && entry.jobs.every(job => typeof job === 'string')
    && Array.isArray(entry.editions) && entry.editions.every(edition => typeof edition?.key === 'string' && typeof edition.format === 'string')
    && ((entry.derivedFrom === undefined && entry.conversionJobId === undefined
        && (entry.localConversionJobId === undefined || validId(entry.localConversionJobId)))
      || (validId(entry.derivedFrom) && entry.derivedFrom !== entry.id
        && validId(entry.conversionJobId) && entry.localConversionJobId === undefined));
}

async function readIndex(file) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (parsed?.version !== 1 || !Array.isArray(parsed.entries) || !parsed.entries.every(isStoredEntry)
        || new Set(parsed.entries.map(entry => entry.id)).size !== parsed.entries.length) return { invalid: true };
    const conversionJobs = parsed.entries.map(jobIdForConversion).filter(Boolean);
    if (new Set(conversionJobs).size !== conversionJobs.length) return { invalid: true };
    return { entries: parsed.entries };
  } catch (error) {
    if (error.code === 'ENOENT') return { missing: true };
    if (error instanceof SyntaxError) return { invalid: true };
    if (['EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'EBUSY'].includes(error.code)) return { unreadable: true };
    throw error;
  }
}

function indexEntries(entries) {
  const byId = new Map(), byDownloadJob = new Map(), byConversionJob = new Map();
  const bySource = new Map(), byEdition = new Map();
  for (const entry of entries) {
    for (const job of entry.jobs) if (!byDownloadJob.has(job)) byDownloadJob.set(job, entry.id);
    const conversion = jobIdForConversion(entry);
    if (conversion) byConversionJob.set(conversion, entry);
    if (entry.removedAt) continue;
    byId.set(entry.id, entry);
    if (entry.derivedFrom) {
      const related = bySource.get(entry.derivedFrom) || [];
      related.push(entry);
      bySource.set(entry.derivedFrom, related);
    }
    for (const { key, format } of entry.editions) {
      const editions = byEdition.get(key) || [];
      editions.push({ entry, format });
      byEdition.set(key, editions);
    }
  }
  return { byId, byDownloadJob, byConversionJob, bySource, byEdition, ...catalog(entries) };
}

export async function createLocalLibrary({ dataDir, demo = false, getJobs, filePath, pdfWorkerPath, onDownloaded }) {
  const indexFile = path.join(dataDir, 'local-library.json');
  const coverCache = createCoverCache(dataDir, pdfWorkerPath);
  const main = await readIndex(indexFile);
  const backup = main.entries ? {} : await readIndex(indexFile + '.bak');
  let entries = main.entries || backup.entries || [];
  let rebuild = !main.entries && !!(main.invalid || backup.entries);
  let warning = '';
  let readOnly = main.unreadable || backup.unreadable;
  if (main.invalid && !readOnly) {
    try {
      await copyFile(indexFile, indexFile + '.corrupt-' + randomUUID(), constants.COPYFILE_EXCL);
    } catch {
      readOnly = true;
    }
    warning = backup.entries ? '书库索引已从备份恢复。' : '书库索引已损坏，已从现有下载记录重建。';
  }
  if (readOnly) warning = '书库索引暂时无法写入，当前列出可以读取的记录。';
  let serialized = Promise.resolve();
  let lookup = indexEntries(entries);

  function change(work) {
    const pending = serialized.then(work);
    serialized = pending.catch(() => {});
    return pending;
  }

  async function save(next, { transient = false } = {}) {
    if (!readOnly) {
      try {
        await atomicJson(indexFile, { version: 1, entries: next }, { backup: !rebuild });
      } catch (error) {
        if (!transient || !['EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'EBUSY', 'EROFS', 'ENOSPC'].includes(error.code)) throw error;
        readOnly = true;
        warning = '书库索引暂时无法写入，当前列出可以读取的记录。';
      }
    } else if (!transient) throw new Error('书库索引暂时无法写入，请检查数据目录权限后重新启动应用');
    entries = next;
    lookup = indexEntries(next);
    rebuild = false;
  }

  function sync(snapshot = getJobs()) {
    const jobs = [];
    for (const job of snapshot) {
      if (job.status !== 'completed' || !normalized(job.id, 128) || !job.book || lookup.byDownloadJob.has(job.id)) continue;
      const filename = normalized(job.filename, 255);
      if (!filename || filename === '.' || filename === '..' || /[\\/:\u0000]/u.test(filename)) continue;
      let file;
      try { file = filePath(job); } catch { /* Keep the record when its historical path is unavailable. */ }
      jobs.push({ ...job, filename, file: nativePath(file) ? file : savedForeignPath(job, filename) });
    }
    if (!jobs.length && !rebuild) return serialized.then(() => false);
    return change(async () => {
      const pending = jobs.filter(job => !lookup.byDownloadJob.has(job.id));
      if (!pending.length && !rebuild) return false;
      const next = structuredClone(entries);
      const downloads = [];
      const files = new Map(next.filter(item => item.file && !item.removedAt).map(item => [pathKey(item.file), item]));
      for (const job of pending) {
        const { book, filename, file } = job;
        const format = fileFormat(filename, demo) || bookFormat(book.format);
        // A present symlink is kept at its recorded path so it fails the open check.
        const metadata = nativePath(file) ? await lstat(file).catch(() => null) : null;
        const canonical = metadata?.isFile() ? await realpath(file).catch(() => file) : file;
        const downloadedAt = downloadTime(job);
        let entry = canonical ? files.get(pathKey(canonical)) : undefined;
        if (!entry && job.redownload && canonical) {
          // 用户主动重新下载得到的文件（可能因同名已存在而保存为「名称 (2).epub」）归回书库中同一本书，
          // 不新增重复条目；保留原有进度、标签与下载历史。
          const edition = editionKey(book.url);
          let best = null;
          for (const item of next) {
            if (item.removedAt || item.derivedFrom || item.localConversionJobId) continue;
            let score = 0;
            if (edition && (item.editions || []).some(editionItem => editionItem.key === edition)) score += 50;
            const similarity = nameSimilarity(item, book);
            if (similarity) score += similarity.score;
            if (score && (!best || score > best.score)) best = { item, score };
          }
          if (best) {
            const index = next.indexOf(best.item);
            const updated = { ...best.item, file: canonical, filename, relinkedAt: new Date().toISOString() };
            delete updated.webdavDigest;
            delete updated.syncedCover;
            delete updated.digest;
            next[index] = updated;
            files.set(pathKey(canonical), updated);
            entry = updated;
          }
        }
        if (!entry) {
          entry = {
            id: randomUUID(),
            title: normalized(book.title, 500) || filename,
            author: normalized(book.author, 500),
            year: normalized(book.year, 12),
            language: normalized(book.language, 80),
            filename,
            format: formats.has(format) ? format : '',
            file: canonical,
            jobs: [],
            editions: [],
            completedAt: normalized(job.finishedAt || job.createdAt, 50),
            addedAt: new Date().toISOString(),
          };
          next.push(entry);
          if (downloadedAt) downloads.push(entry.id);
          if (canonical) files.set(pathKey(canonical), entry);
        }
        entry.jobs.push(job.id);
        if (downloadedAt && (!entry.downloadedAt || downloadedAt < entry.downloadedAt)) entry.downloadedAt = downloadedAt;
        const coverSource = bookCoverUrl(book.cover, book.url);
        if (coverSource && !entry.coverSource) entry.coverSource = coverSource;
        const key = editionKey(book.url);
        const editionFormat = bookFormat(book.format) || entry.format;
        if (key && !entry.editions.some(edition => edition.key === key && edition.format === editionFormat)) {
          entry.editions.push({ key, format: editionFormat });
        }
      }
      await save(next, { transient: true });
      if (downloads.length) onDownloaded?.(downloads);
      return true;
    });
  }

  const inspect = entry => inspectFile(entry.file, entry.format, demo);
  // Downloaded Kindle books may predate metadata indexing but still have an EXTH cover.
  const canReadCover = entry => entry.syncedCover || ['EPUB', 'AZW3', 'MOBI'].includes(entry.format)
    || entry.hasImage || (entry.format === 'PDF' && !!pdfWorkerPath);
  async function list(filters = {}, statuses = new Map(), selection = false, readingOf = () => null) {
    await sync();
    const { query: rawQuery, format: rawFormat, page: rawPage } = filters;
    const query = normalized(rawQuery, 300);
    const format = bookFormat(rawFormat);
    const page = Math.max(1, Number.isSafeInteger(Number(rawPage)) ? Number(rawPage) : 1);
    const index = lookup;
    const matching = await queryLibrary(index, { ...filters, format, query, readingOf }, inspect, statuses);
    if (selection) return { items: matching.map(({ entry: { id, format, title } }) => ({ id, format, title })) };
    const pages = Math.max(1, Math.ceil(matching.length / pageSize));
    const current = Math.min(page, pages);
    const items = await Promise.all(matching.slice((current - 1) * pageSize, current * pageSize).map(async ({ entry, file: verified, label }) => {
      const { id, title, author, format, year, language, filename, derivedFrom } = entry;
      const file = verified || await inspect(entry);
      const embedded = file.availability === 'available' && canReadCover(entry) ? file : null;
      const source = demo ? '' : bookCoverUrl(entry.coverSource);
      const cover = embedded || source ? { cover: `/api/library/covers/${id}?v=${coverVersion(embedded, source)}` } : {};
      const editions = index.related(entry, filters.bookId ? Infinity : 13);
      const moreEditions = !filters.bookId && editions.length > 12;
      if (moreEditions) editions.pop();
      return { id, title, author, format, year, language, languageLabel: language && label, filename, availability: file.availability, canRelink: !!format,
        reading: readingOf(id) || null,
        ...libraryDates(entry), source: originOf(entry), mode: entry.mode, isbn: entry.isbn, publisher: entry.publisher,
        series: normalized(entry.series, 200), seriesIndex: normalized(entry.seriesIndex, 20), description: normalized(entry.description, 4000),
        openedAt: entry.openedAt, bytes: file.bytes, syncStatus: syncLabel(statuses.get(id), file),
        moreEditions, editions: editions.map(({ id, title, format, year, publisher, filename }) => ({ id, title, format, year, publisher, filename })),
        ...(derivedFrom && { derivedFrom }), ...(entry.localConversionJobId && { converted: true }), ...cover };
    }));
    const tags = new Set();
    for (const { entry } of index.ordered) {
      for (const tag of readingOf(entry.id)?.tags || []) tags.add(tag);
    }
    return { items, query, format, page: current, total: matching.length, pages, warning, languages: index.languages,
      authors: index.authors, series: index.series,
      tags: [...tags].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' })) };
  }

  async function bookDetails(id, requestedPage = 1) {
    await sync();
    const { byId, bySource } = lookup;
    const book = byId.get(id);
    if (!book) return null;

    const ancestors = new Set([book.id]);
    let anchor = book;
    while (anchor.derivedFrom) {
      const ancestor = byId.get(anchor.derivedFrom);
      if (!ancestor || ancestors.has(ancestor.id)) break;
      ancestors.add(ancestor.id);
      anchor = ancestor;
    }

    const branch = [anchor];
    const seen = new Set([anchor.id]);
    for (let index = 0; index < branch.length; index++) {
      for (const child of bySource.get(branch[index].id) || []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        branch.push(child);
      }
    }
    const related = branch.slice(1).filter(entry => entry.id !== book.id)
      .sort((a, b) => b.completedAt.localeCompare(a.completedAt) || a.id.localeCompare(b.id));
    const total = related.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, pages);
    const derived = related.slice((page - 1) * pageSize, page * pageSize);
    const parent = byId.get(book.derivedFrom);
    const original = !anchor.derivedFrom && !anchor.localConversionJobId ? anchor : null;
    const visible = new Set([book, parent, original, ...derived].filter(Boolean));
    const references = new Map(await Promise.all([...visible].map(async entry => {
      const { id, format, conversionJobId } = entry;
      const { availability } = await inspectFile(entry.file, format, demo);
      return [id, { id, title: normalized(entry.title, 500), format, availability, ...(conversionJobId && { conversionJobId }) }];
    })));

    return {
      book: {
        ...references.get(book.id), author: normalized(book.author, 500), year: normalized(book.year, 12),
        language: normalized(book.language, 80), converted: !!jobIdForConversion(book),
      },
      lineage: {
        original: references.get(original?.id) || null,
        parent: references.get(parent?.id) || null,
        derived: derived.map(entry => references.get(entry.id)), page, pages, total,
      },
    };
  }

  async function matchBooks(books, limit, { anyFormat = false } = {}) {
    if (!Array.isArray(books) || books.length > limit) throw new Error('每次可检查最多 ' + limit + ' 个书籍版本');
    await sync();
    const { byEdition, byId, ordered } = lookup;
    const cache = new Map();
    const inspectEntry = entry => {
      if (!cache.has(entry.id)) cache.set(entry.id, inspectFile(entry.file, entry.format, demo));
      return cache.get(entry.id);
    };
    // 同一版本（/book/<id>）未命中时，按书名 / 文件名关键词重合判断（如书库文件名几乎全部出现在新文件名中，
    // 新名称只是追加了作者或简介）。索引按需建立，只收当前可用的名称片段。
    let fuzzyIndex;
    const ensureFuzzyIndex = () => {
      if (fuzzyIndex) return fuzzyIndex;
      fuzzyIndex = new Map();
      for (const { entry } of ordered) {
        if (entry.derivedFrom || entry.localConversionJobId) continue;
        for (const { key } of matchKeysOf(entry)) for (const gram of nameGrams(key)) {
          let ids = fuzzyIndex.get(gram);
          if (!ids) fuzzyIndex.set(gram, ids = new Set());
          ids.add(entry.id);
        }
      }
      return fuzzyIndex;
    };
    async function matchByName(book, format) {
      const entryKeys = matchKeysOf(book);
      if (!entryKeys.length) return null;
      const index = ensureFuzzyIndex();
      if (!index.size) return null;
      const candidates = new Set();
      for (const { key } of entryKeys) for (const gram of nameGrams(key)) {
        const ids = index.get(gram);
        if (ids) for (const id of ids) candidates.add(id);
      }
      let best = null;
      for (const id of candidates) {
        const entry = byId.get(id);
        if (!entry || entry.removedAt || entry.derivedFrom || entry.localConversionJobId) continue;
        if (!anyFormat && format) {
          const expectedFormat = entry.format === 'DEMO' ? (entry.editions?.[0]?.format || '') : entry.format;
          if (expectedFormat && format !== expectedFormat) continue;
        }
        const similarity = nameSimilarity(entry, book);
        if (!similarity) continue;
        const file = await inspectEntry(entry);
        if (file.availability !== 'available') continue;
        const candidate = { entry, file, similarity };
        const better = !best || similarity.score > best.similarity.score
          || (similarity.score === best.similarity.score && entry.format === format && best.entry.format !== format);
        if (better) best = candidate;
      }
      if (!best) return null;
      return { ...best.file, matchedBy: 'name', matchedTitle: best.entry.title || best.entry.filename || '', matchedEntryId: best.entry.id, matchedKind: best.similarity.kind };
    }
    async function match(book) {
      const key = editionKey(book?.url);
      const format = bookFormat(book?.format);
      if (key) {
        for (const { entry, format: sourceFormat } of byEdition.get(key) || []) {
          if (!anyFormat && format && format !== (entry.format === 'DEMO' ? sourceFormat : entry.format)) continue;
          const file = await inspectEntry(entry);
          if (file.availability === 'available') {
            return { book, file: { ...file, matchedBy: 'edition', matchedTitle: entry.title || entry.filename || '', matchedEntryId: entry.id } };
          }
        }
      }
      const fuzzy = await matchByName(book, format);
      return fuzzy ? { book, file: fuzzy } : null;
    }
    const matches = [];
    for (let offset = 0; offset < books.length; offset += pageSize) {
      matches.push(...await Promise.all(books.slice(offset, offset + pageSize).map(match)));
    }
    return matches;
  }

  async function known(books) {
    const matches = await matchBooks(books, 200);
    return matches.filter(Boolean).map(({ book }) => ({ url: book.url, format: book.format }));
  }

  async function findExisting(books) {
    const matches = await matchBooks(books, 5000);
    return new Map(matches.filter(Boolean).map(({ book, file }) => [book.url, file]));
  }

  // 书库是否已有某本书：同一版本条目（/book/<id>）默认任意格式可用即视为已有；anyFormat=false 时仅同格式算已有。
  async function owned(books, { anyFormat = true } = {}) {
    const matches = await matchBooks(books, 5000, { anyFormat });
    return new Map(matches.filter(Boolean).map(({ book, file }) => [book.url, file]));
  }

  async function resolveEntry(id) {
    if (!validId(id)) return null;
    await serialized;
    const entry = lookup.byId.get(id);
    if (!entry) return null;
    const file = await inspectFile(entry.file, entry.format, demo);
    return file.availability === 'available' ? { entry, file } : null;
  }

  async function resolve(id) {
    return (await resolveEntry(id))?.file || null;
  }

  async function readerSource(id) {
    if (!validId(id)) return null;
    const resolved = await resolveEntry(id);
    if (!resolved) return null;
    const { entry, file } = resolved;
    return {
      id: entry.id,
      title: normalized(entry.title, 500),
      author: normalized(entry.author, 500),
      language: normalized(entry.language, 80),
      format: entry.format,
      filename: entry.filename,
      bytes: file.bytes,
      mtime: file.mtime,
      path: file.file,
    };
  }

  async function conversionSource(id) {
    if (demo) return null;
    const resolved = await resolveEntry(id);
    if (!resolved) return null;
    const { title, author, year, language } = resolved.entry;
    return { ...resolved.file, title, author, year, language };
  }

  async function conversionWorkKey(id) {
    if (demo || !validId(id)) return undefined;
    await serialized;
    const seen = new Set();
    let entry = lookup.byId.get(id);
    while (entry?.derivedFrom && !seen.has(id)) {
      seen.add(id);
      id = entry.derivedFrom;
      entry = lookup.byId.get(id);
    }
    if (entry?.localConversionJobId) return `conversion:${entry.localConversionJobId}`;
    return `library:${seen.has(id) ? [...seen].sort()[0] : id}`;
  }

  async function derivedIdForJob(jobId) {
    if (demo || !validId(jobId)) return null;
    await serialized;
    return lookup.byConversionJob.get(jobId)?.id || null;
  }

  async function addDerived({ sourceId, sourceTitle, jobId, file, format }) {
    if (demo) throw new Error('演示模式下无法保存转换结果');
    const fromLocalFile = sourceId === undefined;
    const localTitle = normalized(sourceTitle, 500);
    if (!validId(jobId) || (fromLocalFile ? !localTitle : !validId(sourceId))) throw new Error('转换任务或原书籍无效');
    return change(async () => {
      const existing = lookup.byConversionJob.get(jobId);
      if (existing) {
        if (existing.derivedFrom !== sourceId || existing.format !== format || (fromLocalFile && existing.title !== localTitle)) {
          throw new Error('转换任务与已登记结果不匹配');
        }
        return existing.id;
      }
      const source = fromLocalFile ? { title: localTitle, author: '', year: '', language: '' } : lookup.byId.get(sourceId);
      if (!source) throw new Error('找不到转换来源书籍');
      const output = await inspectFile(file, format, false);
      if (output.availability !== 'available') throw new Error('无法读取转换结果或转换文件格式不匹配');
      if (entries.some(entry => entry.file && pathKey(entry.file) === pathKey(output.file))) {
        throw new Error('转换文件已关联到书库中的其他记录');
      }
      const { title, author, year, language, coverSource, publisher, isbn } = source;
      const addedAt = new Date().toISOString();
      const derived = {
        id: randomUUID(), title, author, year, language, coverSource, publisher, isbn,
        filename: output.filename, format: output.format, file: output.file,
        jobs: [], editions: [], completedAt: addedAt, addedAt,
        ...(fromLocalFile ? { localConversionJobId: jobId } : { derivedFrom: sourceId, conversionJobId: jobId }),
      };
      await save([...entries, derived]);
      return derived.id;
    });
  }

  async function webdavCandidates(filename, digest) {
    await serialized;
    return entries.filter(entry => !entry.removedAt && (entry.filename === filename || entry.webdavDigest === digest || entry.digest === digest))
      .map(entry => entry.id);
  }

  async function addWebdav(file, digest) {
    const book = !demo && await inspectLibraryImport(file);
    if (!book) throw new Error('无法登记 WebDAV 文件');
    const metadata = await libraryMetadata(book);
    const [result] = await register([{ book, digest, metadata, source: 'webdav' }]);
    return result.id;
  }

  async function sharedMetadata(id) {
    await serialized;
    return sharedFields(lookup.byId.get(id));
  }

  async function mergeWebdav(id, digest, metadata, image, signal) {
    await change(async () => {
      const entry = lookup.byId.get(id);
      if (!entry || entry.source !== 'webdav' || entry.digest !== digest) return;
      const file = await inspect(entry);
      if (file.availability !== 'available') throw new Error('书籍已移动。');
      const next = { ...entry };
      for (const [key, value] of Object.entries(sharedFields(metadata))) {
        if (!next[key] || (key === 'title' && next.title === path.parse(entry.filename).name)) next[key] = value;
      }
      if (image && !entry.syncedCover) {
        const version = coverVersion(file, '');
        await coverCache.storeSynced(id, version, image, signal);
        next.syncedCover = version;
      }
      signal.throwIfAborted();
      if (Object.keys(next).some(key => next[key] !== entry[key])) await save(entries.map(item => item === entry ? next : item));
    });
  }

  async function entryFileAvailable(entry) {
    if (!nativePath(entry?.file)) return false;
    try { return (await lstat(entry.file)).isFile(); } catch { return false; }
  }

  async function findRelinkTarget(active, record) {
    const { book, digest, metadata, source } = record;
    if (source !== 'local') return null;
    const plain = active.filter(entry => !entry.removedAt && !entry.derivedFrom && !entry.localConversionJobId);
    const sameDigest = plain.find(entry => entry.digest === digest);
    if (sameDigest) return { entry: sameDigest, by: 'digest' };
    const incoming = {
      title: metadata?.title || book.title || '',
      author: metadata?.author || book.author || '',
      filename: book.filename || '',
    };
    const incomingFormat = bookFormat(book.format) || book.format;
    let best = null;
    for (const entry of plain) {
      if (entry.format && incomingFormat && entry.format !== 'DEMO' && bookFormat(entry.format) !== incomingFormat) continue;
      const similarity = nameSimilarity(entry, incoming);
      if (!similarity) continue;
      // 文件仍在原位的条目由导入器按内容判重；只有文件已挪走的条目才按名称重新关联。
      if (await entryFileAvailable(entry)) continue;
      if (!best || similarity.score > best.similarity.score) best = { entry, similarity };
    }
    return best ? { entry: best.entry, by: 'name', similarity: best.similarity } : null;
  }

  function relinkEntry(entry, record, target) {
    const { book, digest, metadata, mode } = record;
    const next = { ...entry, file: book.file, filename: book.filename || entry.filename, digest };
    if (target.by === 'name') {
      if (entry.source === 'local' && mode) next.mode = mode;
      if (!next.format && book.format) next.format = book.format;
      for (const key of ['title', 'author', 'year', 'language', 'publisher', 'isbn', 'series', 'seriesIndex', 'description', 'coverSource']) {
        const value = metadata?.[key];
        if (value === undefined || value === null || value === '') continue;
        const placeholder = key === 'title' && next.title === path.parse(next.filename || '').name;
        if (!next[key] || placeholder) next[key] = value;
      }
    }
    delete next.webdavDigest;
    delete next.syncedCover;
    next.relinkedAt = new Date().toISOString();
    if (target.by === 'name') next.relinkedByName = true; else delete next.relinkedByName;
    return next;
  }

  function register(records) {
    return change(async () => {
      if (demo) throw new Error('演示模式不支持导入。');
      const next = entries.slice();
      const byFile = new Map(entries.filter(item => item.file && !item.removedAt).map(item => [pathKey(item.file), item]));
      const results = [];
      let changed = false;
      for (const record of records) {
        const { book, digest, metadata, mode, source } = record;
        if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('导入校验失败。');
        const key = pathKey(book.file);
        if (byFile.has(key)) { results.push({ id: byFile.get(key).id, skipped: true }); continue; }
        const target = await findRelinkTarget(next, record);
        if (target) {
          const index = next.findIndex(item => item.id === target.entry.id);
          const updated = relinkEntry(next[index], record, target);
          next[index] = updated;
          byFile.set(key, updated);
          changed = true;
          results.push({ id: updated.id, relinked: true, relinkedBy: target.by });
          continue;
        }
        const addedAt = new Date().toISOString();
        const entry = {
          id: randomUUID(), source, mode, digest, ...metadata, filename: book.filename, format: book.format, file: book.file,
          jobs: [], editions: [], completedAt: addedAt, addedAt,
        };
        next.push(entry);
        byFile.set(key, entry);
        changed = true;
        results.push({ id: entry.id });
      }
      if (changed) await save(next);
      return results.map(result => {
        const entry = lookup.byId.get(result.id);
        return {
          ...result,
          related: entry ? lookup.related(entry, 1).length > 0 : false,
          ...(result.relinked ? { relinkedTitle: entry?.title || entry?.filename || '' } : {}),
        };
      });
    });
  }

  // 历史数据里，文件被挪走后再次导入会留下“缺失的下载记录 + 可用的导入记录”两本重复书。
  // 启动时只合并“文件已缺失且与某可用条目名称/格式一致”的重复项，把下载任务与元数据并回可用条目。
  async function mergeMovedDuplicates() {
    if (demo || readOnly) return;
    await change(async () => {
      const active = entries.filter(entry => !entry.removedAt);
      const available = new Map();
      for (const entry of active) {
        if (entry.derivedFrom || !entry.file) continue;
        available.set(entry.id, await entryFileAvailable(entry));
      }
      const keepers = active.filter(entry => available.get(entry.id) === true);
      if (!keepers.length) return;
      const next = entries.slice();
      let changed = false;
      for (const missing of active) {
        if (available.get(missing.id) !== false || missing.derivedFrom || missing.localConversionJobId || !missing.file) continue;
        let best = null;
        for (const keeper of keepers) {
          if (keeper.id === missing.id || keeper.derivedFrom || keeper.localConversionJobId) continue;
          if (keeper.format && missing.format && keeper.format !== 'DEMO' && missing.format !== 'DEMO'
              && bookFormat(keeper.format) !== bookFormat(missing.format)) continue;
          const similarity = nameSimilarity(keeper, missing);
          if (!similarity) continue;
          if (!best || similarity.score > best.similarity.score) best = { keeper, similarity };
        }
        if (!best) continue;
        const keeperIndex = next.findIndex(item => item.id === best.keeper.id);
        const missingInNext = next.findIndex(item => item.id === missing.id);
        if (keeperIndex === -1 || missingInNext === -1) continue;
        const keeper = next[keeperIndex];
        const merged = { ...keeper };
        for (const key of ['author', 'year', 'language', 'publisher', 'isbn', 'series', 'seriesIndex', 'description', 'coverSource', 'digest']) {
          if ((!merged[key] || merged[key] === '') && missing[key]) merged[key] = missing[key];
        }
        const jobs = [...new Set([...(keeper.jobs || []), ...(missing.jobs || [])])];
        const editions = [...(keeper.editions || [])];
        for (const edition of missing.editions || []) {
          if (!editions.some(item => item.key === edition.key && item.format === edition.format)) editions.push(edition);
        }
        merged.jobs = jobs;
        merged.editions = editions;
        const missingDownload = timestamp(missing.downloadedAt);
        const keeperDownload = timestamp(keeper.downloadedAt);
        if (missingDownload && (!keeperDownload || missingDownload < keeperDownload)) merged.downloadedAt = missingDownload;
        merged.relinkedAt = new Date().toISOString();
        next[keeperIndex] = merged;
        next.splice(missingInNext, 1);
        changed = true;
        // 后续缺失条目继续与合并后的 keeper 比较。
        const keeperRef = keepers.find(item => item.id === merged.id);
        if (keeperRef) Object.assign(keeperRef, merged);
      }
      if (changed) await save(next);
    });
  }

  function markOpened(id) {
    return change(async () => {
      if (lookup.byId.has(id)) await save(entries.map(entry => entry.id === id ? { ...entry, openedAt: new Date().toISOString() } : entry));
    });
  }

  function remove(ids) {
    return change(async () => {
      if (!Array.isArray(ids) || !ids.length || !ids.every(validId)) throw new Error('请选择要移出的书籍。');
      const selected = new Set(ids.filter(id => lookup.byId.has(id)));
      // Retain job IDs so startup reconciliation cannot resurrect removed downloads or conversions.
      if (selected.size) await save(entries.flatMap(entry => !selected.has(entry.id) ? [entry]
        : entry.jobs.length || jobIdForConversion(entry) ? [{ ...entry, file: null, removedAt: new Date().toISOString() }] : []));
      return { removed: selected.size };
    });
  }

  async function cover(id, signal) {
    if (demo || !idPattern.test(id)) return null;
    await serialized;
    const entry = lookup.byId.get(id);
    if (!entry) return null;
    const file = canReadCover(entry) ? await inspect(entry) : null;
    const embedded = file?.availability === 'available' ? file : null;
    const source = bookCoverUrl(entry.coverSource);
    const version = coverVersion(embedded, source);
    const synced = embedded && entry.syncedCover === version ? await coverCache.getSynced(id, version) : null;
    const image = synced || (embedded ? await coverCache.get(id, version, embedded.file, signal) : null);
    return image ? { image, version } : source ? { source } : null;
  }

  function updateMetadata(id, patch = {}) {
    if (!validId(id)) return Promise.reject(new Error('书籍编号无效'));
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return Promise.reject(new Error('书籍信息格式无效'));
    return change(async () => {
      const index = entries.findIndex(entry => entry.id === id && !entry.removedAt);
      if (index === -1) throw new Error('找不到这本书');
      const current = entries[index];
      const next = { ...current };
      let changed = false;
      for (const key of Object.keys(METADATA_FIELDS)) {
        if (!Object.hasOwn(patch, key)) continue;
        const value = metadataField(key, patch[key]);
        if (key === 'title' && !value) throw new Error('书名不能为空');
        if (next[key] !== value) { next[key] = value; changed = true; }
      }
      if (!changed) return { updated: false, id };
      next.metadataUpdatedAt = new Date().toISOString();
      await save(entries.map((entry, i) => i === index ? next : entry));
      return { updated: true, id };
    });
  }

  async function refreshMetadata(id) {
    if (!validId(id)) throw new Error('书籍编号无效');
    await serialized;
    const entry = lookup.byId.get(id);
    if (!entry) throw new Error('找不到这本书');
    const file = await inspect(entry);
    if (file.availability !== 'available') throw new Error('书籍文件不可用，无法读取元数据');
    const metadata = await libraryMetadata({ file: file.file, filename: file.filename, format: entry.format });
    const patch = {};
    for (const key of ['title', 'author', 'publisher', 'year', 'language', 'isbn', 'series', 'seriesIndex', 'description']) {
      patch[key] = metadata[key] || '';
    }
    if (!patch.title) patch.title = path.parse(entry.filename).name;
    return updateMetadata(id, patch);
  }

  async function brief(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) return null;
    await sync();
    const entry = lookup.byId.get(id);
    if (!entry) return null;
    const { title, author, format, year, language, filename, derivedFrom } = entry;
    return { id, title: normalized(title, 500), author: normalized(author, 500), format, year, language, filename,
      series: normalized(entry.series, 200), seriesIndex: normalized(entry.seriesIndex, 20), description: normalized(entry.description, 4000),
      converted: !!jobIdForConversion(entry), ...(derivedFrom && { derivedFrom }) };
  }

  async function idForJob(jobId) {
    if (typeof jobId !== 'string' || !normalized(jobId, 128) || jobId.length > 128) return null;
    await serialized;
    const indexed = lookup.byDownloadJob.get(jobId);
    if (indexed) return lookup.byId.has(indexed) ? indexed : null;
    const job = getJobs().find(item => item.id === jobId && item.status === 'completed');
    if (!job) return null;
    await sync([job]);
    return lookup.byDownloadJob.get(jobId) || null;
  }

  async function relink(id, file) {
    if (!idPattern.test(id)) return false;
    return change(async () => {
      const index = entries.findIndex(entry => entry.id === id && !entry.removedAt);
      if (index === -1) return false;
      const validated = await inspectFile(file, entries[index].format, demo);
      if (validated.availability !== 'available') throw new Error('无法读取所选文件或文件格式不匹配，请选择原书籍文件');
      if (entries.some(entry => entry.id !== id && entry.file && pathKey(entry.file) === pathKey(validated.file))) {
        throw new Error('此文件已关联到书库中的另一本书');
      }
      const next = entries.slice();
      next[index] = { ...entries[index], file: validated.file, filename: validated.filename };
      if (next[index].source === 'local') next[index].mode = 'link';
      delete next[index].webdavDigest;
      delete next[index].syncedCover;
      delete next[index].digest;
      await save(next);
      return true;
    });
  }

  const initialJobs = getJobs();
  const recoveredDownloads = new Map();
  for (const job of initialJobs) {
    const entry = lookup.byId.get(lookup.byDownloadJob.get(job.id));
    if (!entry || entry.downloadedAt) continue;
    const time = downloadTime(job);
    if (time && (!recoveredDownloads.has(entry.id) || time < recoveredDownloads.get(entry.id))) recoveredDownloads.set(entry.id, time);
  }
  if (recoveredDownloads.size) {
    await save(entries.map(entry => recoveredDownloads.has(entry.id)
      ? { ...entry, downloadedAt: recoveredDownloads.get(entry.id) } : entry), { transient: true });
  }
  await sync(initialJobs);
  await mergeMovedDuplicates();
  async function syncCandidates(ids) {
    await serialized;
    const candidates = ids ? [...ids].map(id => lookup.byId.get(id)).filter(Boolean) : lookup.byId.values();
    return Array.from(candidates, entry => ({
      id: entry.id, filename: entry.filename, source: originOf(entry), converted: !!jobIdForConversion(entry),
    }));
  }
  // 全文检索候选：可解析正文的格式（EPUB / TXT / FB2 / 演示文本）且记录了文件路径的书籍
  async function fulltextCandidates() {
    await sync();
    const out = [];
    for (const { entry } of lookup.ordered) {
      if (!entry.file) continue;
      const format = entry.format || fileFormat(entry.filename || '', demo) || '';
      if (!['EPUB', 'TXT', 'FB2', 'DEMO'].includes(format)) continue;
      out.push({ id: entry.id, title: entry.title, author: entry.author, format });
    }
    return out;
  }

  function exportIndex() {
    return { version: 1, entries: structuredClone(entries) };
  }

  // 从备份导入书库索引：合并模式只追加本地没有的书籍记录（按 id 与转换任务去重），
  // 覆盖模式整体替换；文件路径仍按原值保留，缺失的文件在书库中会显示为不可用并可重新关联。
  async function importIndex(input, { replace = false } = {}) {
    if (!input || typeof input !== 'object' || input.version !== 1 || !Array.isArray(input.entries)) throw new Error('书库索引格式无效');
    if (input.entries.length > 20000) throw new Error('书库索引记录过多');
    const incoming = input.entries;
    if (!incoming.every(isStoredEntry)) throw new Error('书库索引包含无效记录');
    if (new Set(incoming.map(entry => entry.id)).size !== incoming.length) throw new Error('书库索引包含重复记录');
    return change(async () => {
      const next = replace ? structuredClone(incoming) : structuredClone(entries);
      let added = 0;
      if (replace) added = next.length;
      else {
        const existingIds = new Set(next.map(entry => entry.id));
        const existingConversions = new Set(next.map(jobIdForConversion).filter(Boolean));
        for (const entry of incoming) {
          if (existingIds.has(entry.id)) continue;
          const conversion = jobIdForConversion(entry);
          if (conversion && existingConversions.has(conversion)) continue;
          next.push(structuredClone(entry));
          existingIds.add(entry.id);
          if (conversion) existingConversions.add(conversion);
          added++;
        }
      }
      if (added || replace) await save(next);
      return { total: next.filter(entry => !entry.removedAt).length, added, replaced: replace };
    });
  }

  // 书库体检用：逐条检查文件可用性并返回安全的元信息（不暴露本机完整路径）。
  async function healthEntries() {
    await sync();
    const active = entries.filter(entry => !entry.removedAt);
    const out = [];
    for (let offset = 0; offset < active.length; offset += 16) {
      const batch = active.slice(offset, offset + 16);
      out.push(...await Promise.all(batch.map(async entry => {
        let file;
        try { file = await inspectFile(entry.file, entry.format, demo); }
        catch { file = { availability: 'invalid', bytes: 0 }; }
        return {
          id: entry.id,
          title: normalized(entry.title, 500),
          author: normalized(entry.author, 500),
          format: entry.format || '',
          filename: normalized(entry.filename, 255),
          availability: file.availability,
          bytes: Math.max(0, Number(file.bytes) || 0),
          addedAt: entry.downloadedAt || entry.createdAt || entry.openedAt || '',
        };
      })));
    }
    return out;
  }

  // 批量重新关联失效文件：在用户选择的文件夹（最多 4 层、2 万个文件）内按原文件名查找可读且格式匹配的文件。
  async function relinkMissing(directory) {
    if (typeof directory !== 'string' || !directory.trim()) throw new Error('请选择包含原书籍文件的文件夹');
    const rootDir = path.resolve(directory.trim());
    let rootInfo;
    try { rootInfo = await stat(rootDir); } catch { throw new Error('找不到所选文件夹，请检查路径是否存在'); }
    if (!rootInfo.isDirectory()) throw new Error('请选择文件夹而不是单个文件');
    return change(async () => {
      const active = entries.filter(entry => !entry.removedAt);
      const broken = [];
      for (const entry of active) {
        let file;
        try { file = await inspectFile(entry.file, entry.format, demo); }
        catch { file = { availability: 'invalid' }; }
        if (file.availability !== 'available') broken.push(entry);
      }
      if (!broken.length) return { scanned: active.length, updated: [], unresolved: [] };
      const needed = new Set(broken.map(entry => path.basename(nativePath(entry.file) ? entry.file : entry.filename || '').toLowerCase()).filter(Boolean));
      const candidates = new Map();
      let visited = 0;
      async function walk(dir, depth) {
        if (depth > 4 || visited >= 20000) return;
        let items;
        try { items = await readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const item of items) {
          if (visited >= 20000) return;
          if (item.name.startsWith('.')) continue;
          const full = path.join(dir, item.name);
          if (item.isDirectory()) { await walk(full, depth + 1); continue; }
          if (!item.isFile()) continue;
          visited += 1;
          const key = item.name.toLowerCase();
          if (!needed.has(key)) continue;
          if (!candidates.has(key)) candidates.set(key, []);
          candidates.get(key).push(full);
        }
      }
      await walk(rootDir, 0);
      const next = entries.slice();
      const linked = new Set(next.filter(entry => entry.file && nativePath(entry.file)).map(entry => pathKey(entry.file)));
      const updated = [];
      const unresolved = [];
      for (const entry of broken) {
        const base = path.basename(nativePath(entry.file) ? entry.file : entry.filename || '');
        const options = candidates.get(base.toLowerCase()) || [];
        let matched = null;
        for (const candidate of options) {
          if (linked.has(pathKey(candidate))) continue;
          try {
            const validated = await inspectFile(candidate, entry.format, demo);
            if (validated.availability !== 'available') continue;
            matched = validated;
            break;
          } catch { /* 尝试下一个同名文件 */ }
        }
        if (!matched) {
          unresolved.push({ id: entry.id, title: normalized(entry.title, 500), format: entry.format || '', filename: base });
          continue;
        }
        const index = next.findIndex(item => item.id === entry.id);
        if (index === -1) continue;
        next[index] = { ...next[index], file: matched.file, filename: matched.filename };
        if (next[index].source === 'local') next[index].mode = 'link';
        delete next[index].webdavDigest;
        delete next[index].syncedCover;
        delete next[index].digest;
        linked.add(pathKey(matched.file));
        updated.push({ id: entry.id, title: normalized(entry.title, 500), format: entry.format || '', filename: matched.filename });
      }
      if (updated.length) await save(next);
      return { scanned: active.length, updated, unresolved };
    });
  }

  return { sync, list, bookDetails, brief, known, owned, findExisting, resolve, readerSource, cover, idForJob, relink, relinkMissing, healthEntries, updateMetadata, refreshMetadata, conversionSource, conversionWorkKey,
    addDerived, derivedIdForJob, webdavCandidates, addWebdav, sharedMetadata, mergeWebdav, register, markOpened, remove, syncCandidates, exportIndex, importIndex, fulltextCandidates,
    indexedFiles: () => entries.filter(entry => !entry.removedAt && nativePath(entry.file)).map(entry => entry.file) };
}
