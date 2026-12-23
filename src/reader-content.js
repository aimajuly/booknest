import { readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import yauzl from 'yauzl';
import { createExtractorFromData } from 'node-unrar-js';
import { readEpubForReader } from './read-epub-export.js';
import { convertFb2 } from './convert-fb2.js';

const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_READER_BYTES = 64 * 1024 * 1024;
const MAX_CHAPTERS = 5000;
const MAX_COMIC_PAGES = 1500;
const MAX_COMIC_PAGE_BYTES = 30 * 1024 * 1024;
const IMAGE_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
const COMIC_MIME = { ...IMAGE_MIME, bmp: 'image/bmp', avif: 'image/avif' };
const READER_ASSET_BOOKS = 2;
const readerAssetCache = new Map();

// 阅读器图片不内联为 base64（长篇小说 + 插图会让响应膨胀到数十 MB），改为同源资源接口按需读取。
export function registerReaderAssets(bookId, assets) {
  const map = new Map();
  for (const asset of assets || []) {
    const extension = path.extname(asset?.name || '').slice(1).toLowerCase();
    const mime = IMAGE_MIME[extension];
    if (!mime || !asset.data) continue;
    map.set(asset.name, { mime, data: Buffer.from(asset.data) });
  }
  readerAssetCache.delete(bookId);
  readerAssetCache.set(bookId, map);
  while (readerAssetCache.size > READER_ASSET_BOOKS) {
    readerAssetCache.delete(readerAssetCache.keys().next().value);
  }
}

export function readerAsset(bookId, name) {
  const map = readerAssetCache.get(bookId);
  if (!map) return null;
  const asset = map.get(name);
  if (!asset) return null;
  readerAssetCache.delete(bookId);
  readerAssetCache.set(bookId, map);
  return asset;
}

export function hasReaderAssets(bookId) {
  return readerAssetCache.has(bookId);
}
const HEADING_PATTERN = /^(?:第[0-9零一二三四五六七八九十百千万两〇]+[部卷篇章节回集]|卷[0-9零一二三四五六七八九十百千万两〇]+|序章|序言|前言|楔子|引子|后记|尾声|番外|Chapter\s+[0-9IVXLCDM]+)(?:[\s:：、.．-].*)?$/i;

export function readerSupportsFormat(format) {
  return ['EPUB', 'TXT', 'FB2', 'CBZ', 'CBR', 'DEMO', 'PDF'].includes(format);
}

export function decodeText(bytes) {
  if (!bytes.length) return '';
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  for (const encoding of ['utf-8', 'gb18030']) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { /* try next encoding */ }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function paragraphsHtml(text) {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const trimmed = normalized.trim();
  if (!trimmed) return '';
  const blocks = /\n\s*\n/.test(trimmed) ? trimmed.split(/\n\s*\n/) : trimmed.split('\n');
  const html = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (blocks.length === trimmed.split('\n').length) html.push(`<p>${escapeHtml(lines[0])}</p>`);
    else html.push(`<p>${lines.map(escapeHtml).join('<br>')}</p>`);
  }
  return html.join('\n');
}

export function splitTextChapters(text, fallbackTitle = '正文') {
  const normalized = String(text || '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  const lines = normalized.split('\n');
  const chapters = [];
  let current = { title: '', lines: [] };
  const push = () => {
    const content = current.lines.join('\n').trim();
    if (!content) { current = { title: '', lines: [] }; return; }
    const title = current.title || (chapters.length === 0 ? fallbackTitle : `第 ${chapters.length + 1} 节`);
    chapters.push({ title: title.slice(0, 120), text: content });
    current = { title: '', lines: [] };
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length >= 1 && trimmed.length <= 48 && HEADING_PATTERN.test(trimmed)) {
      push();
      current.title = trimmed;
      continue;
    }
    current.lines.push(line);
  }
  push();
  if (chapters.length === 0) {
    const content = normalized.trim();
    if (!content) return [];
    const chunks = [];
    let buffer = '';
    for (const paragraph of content.split(/\n\s*\n/)) {
      if (buffer && buffer.length + paragraph.length > 7000) { chunks.push(buffer); buffer = ''; }
      buffer = buffer ? `${buffer}\n\n${paragraph}` : paragraph;
    }
    if (buffer.trim()) chunks.push(buffer);
    return chunks.map((text, index) => ({
      title: chunks.length === 1 ? fallbackTitle.slice(0, 120) : `${fallbackTitle.slice(0, 100)}（${index + 1}）`,
      text,
    }));
  }
  // 章节数量极少（整本书没有分章）时按段落切分，避免单章过长难以定位与保存进度。
  if (chapters.length === 1 && chapters[0].text.length > 14000) {
    const parts = [];
    let buffer = '';
    for (const paragraph of chapters[0].text.split(/\n\s*\n/)) {
      if (buffer && buffer.length + paragraph.length > 7000) { parts.push(buffer); buffer = ''; }
      buffer = buffer ? `${buffer}\n\n${paragraph}` : paragraph;
    }
    if (buffer.trim()) parts.push(buffer);
    if (parts.length > 1) {
      return parts.map((text, index) => ({
        title: `${chapters[0].title}（${index + 1}/${parts.length}）`,
        text,
      }));
    }
  }
  return chapters;
}

function textBook(source, decoded) {
  const raw = splitTextChapters(decoded, source.title || path.parse(source.filename || 'book').name || '正文');
  if (!raw.length) throw new Error('这本书里没有可显示的文本内容。');
  if (raw.length > MAX_CHAPTERS) throw new Error('文本章节过多，无法在应用内打开。');
  let totalBytes = 0;
  const chapters = raw.map((chapter, index) => {
    const html = paragraphsHtml(chapter.text);
    totalBytes += Buffer.byteLength(html);
    if (totalBytes > MAX_READER_BYTES) throw new Error('书籍正文过大，无法在应用内打开。');
    return { index, title: chapter.title || `第 ${index + 1} 节`, html };
  }).filter(chapter => chapter.html.trim());
  if (!chapters.length) throw new Error('这本书里没有可显示的文本内容。');
  const toc = chapters.map(({ index, title }) => ({ title, depth: 1, chapter: index, anchor: '' }));
  return {
    id: source.id, kind: 'chapters', format: source.format === 'DEMO' ? 'TXT' : source.format,
    title: source.title || path.parse(source.filename || 'book').name || '未命名书籍',
    author: source.author || '', language: source.language || '', chapters, toc,
  };
}

function epubBook(result, source, format) {
  registerReaderAssets(source.id, result.assets || []);
  const available = new Set((result.assets || []).map(asset => asset.name));
  const assetPath = name => `/api/reader/asset/${encodeURIComponent(source.id)}/${encodeURIComponent(name)}`;
  const rewrite = html => String(html || '').replace(/\ssrc="\.\/([^"]+)"/g, (match, name) => (
    available.has(name) ? ` src="${assetPath(name)}"` : match
  ));
  let totalBytes = 0;
  const chapters = (result.sections || []).map((section, index) => {
    const html = rewrite(section.html);
    totalBytes += Buffer.byteLength(html);
    if (totalBytes > MAX_READER_BYTES) throw new Error('书籍正文与插图过大，无法在应用内打开。');
    return { index, title: section.title || `第 ${index + 1} 节`, html };
  });
  if (!chapters.length) throw new Error('这本书里没有可显示的正文内容。');
  if (chapters.length > MAX_CHAPTERS) throw new Error('EPUB 章节过多，无法在应用内打开。');
  const toc = Array.isArray(result.toc) && result.toc.length
    ? result.toc.filter(entry => Number.isInteger(entry.chapter) && entry.chapter >= 0 && entry.chapter < chapters.length)
      .map(entry => ({ title: entry.title || chapters[entry.chapter].title, depth: Math.min(8, Math.max(1, entry.depth || 1)), chapter: entry.chapter, anchor: entry.anchor || '' }))
    : chapters.map(({ index, title }) => ({ title, depth: 1, chapter: index, anchor: '' }));
  return {
    id: source.id, kind: 'chapters', format,
    title: result.title || source.title || '未命名书籍',
    author: result.author || source.author || '',
    language: result.language || source.language || '',
    chapters, toc,
  };
}

function isComicPage(name) {
  if (!name || name.endsWith('/')) return false;
  if (/(^|\/)(__MACOSX|\.)/.test(name)) return false;
  const extension = path.extname(name).slice(1).toLowerCase();
  return Object.hasOwn(COMIC_MIME, extension);
}

async function listComicPages(file) {
  const zip = await yauzl.openPromise(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true });
  const pages = [];
  try {
    for await (const entry of zip.eachEntry()) {
      if (isComicPage(entry.fileName)) pages.push({ name: entry.fileName, size: entry.uncompressedSize });
    }
  } finally {
    try { zip.close(); } catch { /* ignore */ }
  }
  pages.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return pages;
}

export async function readComicPage(source, index, { maxBytes = MAX_COMIC_PAGE_BYTES } = {}) {
  if (!Number.isInteger(index) || index < 0) return null;
  if (source.format === 'CBR') return readCbrPage(source, index, { maxBytes });
  const pages = await listComicPages(source.path);
  if (index >= pages.length) return null;
  const target = pages[index];
  if (!target.size || target.size > maxBytes) return null;
  const zip = await yauzl.openPromise(source.path, { lazyEntries: true, autoClose: false, validateEntrySizes: true });
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== target.name) continue;
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      let bytes = 0;
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > maxBytes) return null;
        chunks.push(chunk);
      }
      const extension = path.extname(target.name).slice(1).toLowerCase();
      return { data: Buffer.concat(chunks, bytes), contentType: COMIC_MIME[extension], name: target.name };
    }
    return null;
  } finally {
    try { zip.close(); } catch { /* ignore */ }
  }
}

// RAR（CBR）：使用 WASM 版 unrar 读取条目，兼容 RAR4 / RAR5。
async function openRarExtractor(file) {
  const buffer = await readFile(file);
  if (!buffer.length) throw new Error('RAR 文件为空');
  const data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return createExtractorFromData({ data });
}

function comicEntryName(name) {
  return String(name || '').replace(/\\/g, '/');
}

async function listCbrPages(file) {
  const extractor = await openRarExtractor(file);
  const pages = [];
  const list = extractor.getFileList();
  for (const header of list.fileHeaders) {
    if (header.flags?.directory) continue;
    const name = comicEntryName(header.name);
    if (!isComicPage(name)) continue;
    pages.push({ name: header.name, display: name, size: header.unpSize || header.packSize || 0 });
  }
  pages.sort((a, b) => a.display.localeCompare(b.display, undefined, { numeric: true, sensitivity: 'base' }));
  return pages;
}

async function readCbrPage(source, index, { maxBytes = MAX_COMIC_PAGE_BYTES } = {}) {
  if (!Number.isInteger(index) || index < 0) return null;
  let pages;
  try { pages = await listCbrPages(source.path); } catch { return null; }
  if (index >= pages.length) return null;
  const target = pages[index];
  if (!target.size || target.size > maxBytes) return null;
  try {
    const extractor = await openRarExtractor(source.path);
    const result = extractor.extract({ files: [target.name] });
    for (const entry of result.files) {
      if (entry.fileHeader.name !== target.name || !entry.extraction) continue;
      const bytes = entry.extraction;
      if (bytes.length > maxBytes) return null;
      const extension = path.extname(target.display).slice(1).toLowerCase();
      return { data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), contentType: COMIC_MIME[extension], name: target.display };
    }
  } catch { return null; }
  return null;
}

function comicBook(source, pages, format) {
  if (!pages.length) throw new Error('这本漫画压缩包里没有可显示的图片（支持 JPG、PNG、GIF、WebP、BMP）。');
  if (pages.length > MAX_COMIC_PAGES) throw new Error('漫画页数过多，无法在应用内打开。');
  const chapters = pages.map((_, index) => ({
    index,
    title: `第 ${index + 1} 页`,
    html: `<section class="chapter comic-page" id="comic-page-${index + 1}"><img src="/api/library/comic/${encodeURIComponent(source.id)}/${index}" alt="第 ${index + 1} 页"></section>`,
  }));
  const toc = chapters.map(({ index, title }) => ({ title, depth: 1, chapter: index, anchor: '' }));
  return {
    id: source.id, kind: 'chapters', format,
    title: source.title || path.parse(source.filename || 'book').name || '未命名漫画',
    author: source.author || '', language: source.language || '',
    chapters, toc, comic: { pages: pages.length },
  };
}

async function cbzBook(source) {
  let pages;
  try { pages = await listComicPages(source.path); }
  catch { throw new Error('无法读取这本漫画压缩包，请检查文件是否完整。'); }
  return comicBook(source, pages, 'CBZ');
}

async function cbrBook(source) {
  let pages;
  try { pages = await listCbrPages(source.path); }
  catch (error) {
    if (/password|encrypted/i.test(error?.message || '')) throw new Error('这本漫画压缩包已加密，暂不支持在应用内读取。');
    throw new Error('无法读取这本漫画压缩包，请检查文件是否完整，或先解压为 CBZ / 图片文件夹。');
  }
  return comicBook(source, pages, 'CBR');
}

export async function readBookForReader(source, { signal } = {}) {
  const format = source.format === 'DEMO' ? 'TXT' : source.format;
  if (format === 'PDF') {
    return {
      id: source.id, kind: 'pdf', format: 'PDF',
      title: source.title || path.parse(source.filename || 'book').name || '未命名文档',
      author: source.author || '', language: source.language || '',
      chapters: [], toc: [], fileUrl: `/api/library/files/${encodeURIComponent(source.id)}?inline=1`,
    };
  }
  if (format === 'CBZ') return cbzBook(source);
  if (format === 'CBR') return cbrBook(source);
  if (!['EPUB', 'TXT', 'FB2'].includes(format)) {
    throw new Error(`该格式（${source.format || '未知'}）暂不支持应用内阅读，可在详情中打开文件，或转换为 EPUB / TXT 后阅读。`);
  }
  if (format === 'TXT') {
    const info = await readFile(source.path);
    if (info.length > MAX_TEXT_BYTES) throw new Error('文本文件超过 8 MB，无法在应用内打开。');
    return textBook(source, decodeText(info));
  }
  if (format === 'EPUB') {
    if (source.bytes > 120 * 1024 * 1024) throw new Error('EPUB 文件过大，无法在应用内打开。');
    try {
      const result = await readEpubForReader(source.path, { title: source.title, author: source.author, language: source.language, signal });
      return epubBook(result, source, 'EPUB');
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(error.message?.startsWith('无法读取 EPUB') ? error.message
        : `无法在应用内打开这本 EPUB。${/[\u3400-\u9fff]/u.test(error.message || '') ? error.message : '请检查文件是否完整。'}`);
    }
  }
  // FB2：复用现有 FB2 → EPUB 转换，在临时目录生成后按 EPUB 读取。
  const directory = await mkdtemp(path.join(os.tmpdir(), 'booknest-reader-'));
  try {
    const epubPath = path.join(directory, 'book.epub');
    await convertFb2({
      input: source.path, output: epubPath, signal,
      title: source.title, author: source.author, language: source.language,
    });
    const result = await readEpubForReader(epubPath, { title: source.title, author: source.author, language: source.language, signal });
    return epubBook(result, source, 'FB2');
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`无法在应用内打开这本 FB2。${error.message || '请检查文件是否完整。'}`);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}
