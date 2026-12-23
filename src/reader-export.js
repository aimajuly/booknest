const COLOR_LABELS = { yellow: '黄色', green: '绿色', blue: '蓝色', pink: '粉色' };

function dateText(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return '';
  return new Date(time).toISOString().replace('T', ' ').slice(0, 16);
}

function chapterText(entry) {
  const name = entry.chapterTitle || entry.label || '';
  const title = name ? ` · ${name}` : '';
  return `第 ${Number(entry.chapter || 0) + 1} 章${title}`;
}

function percentText(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `${Math.round(Math.max(0, Math.min(1, number)) * 100)}%` : '';
}

function csvCell(value) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function bookHeading(book = {}) {
  const lines = [`《${book.title || '未命名'}》`];
  if (book.author) lines.push(`作者：${book.author}`);
  if (book.format) lines.push(`格式：${book.format}`);
  return lines;
}

export function formatBookNotes(book = {}, notes = [], bookmarks = [], format = 'md') {
  const kind = ['md', 'csv', 'json'].includes(format) ? format : 'md';
  if (kind === 'json') {
    return JSON.stringify({ exportedAt: new Date().toISOString(), book, notes, bookmarks }, null, 2) + '\n';
  }
  if (kind === 'csv') {
    const rows = [['类型', '书名', '作者', '章节', '位置', '颜色', '引用', '想法', '时间']];
    for (const note of notes) {
      rows.push(['划线', book.title || '', book.author || '', chapterText(note), percentText(note.percent),
        COLOR_LABELS[note.color] || note.color || '', note.text || '', note.note || '', dateText(note.updatedAt || note.createdAt)]);
    }
    for (const bookmark of bookmarks) {
      rows.push(['书签', book.title || '', book.author || '', chapterText(bookmark), percentText(bookmark.percent),
        '', bookmark.excerpt || '', '', dateText(bookmark.createdAt)]);
    }
    return rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n';
  }
  const lines = [`# ${bookHeading(book)[0]}笔记与划线`, ''];
  for (const line of bookHeading(book).slice(1)) lines.push(`- ${line}`);
  lines.push('', '## 划线 / 想法', '');
  if (!notes.length) lines.push('（暂无划线或想法）', '');
  for (const note of notes) {
    lines.push(`### ${chapterText(note)}`, '');
    if (note.text) lines.push(`> ${note.text.replace(/\n/g, '\n> ')}`, '');
    if (note.note) lines.push(`想法：${note.note.replace(/\n/g, '\n')}`, '');
    const meta = [COLOR_LABELS[note.color] || note.color, percentText(note.percent), dateText(note.updatedAt || note.createdAt)].filter(Boolean);
    if (meta.length) lines.push(`- ${meta.join(' · ')}`, '');
  }
  if (bookmarks.length) {
    lines.push('## 书签', '');
    for (const bookmark of bookmarks) {
      const meta = [chapterText(bookmark), percentText(bookmark.percent), dateText(bookmark.createdAt)].filter(Boolean).join(' · ');
      lines.push(`- ${meta}${bookmark.excerpt ? ' · ' + bookmark.excerpt : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}

export function formatAllNotes(entries = [], format = 'md') {
  const kind = ['md', 'csv', 'json'].includes(format) ? format : 'md';
  if (kind === 'json') {
    return JSON.stringify({ exportedAt: new Date().toISOString(), books: entries }, null, 2) + '\n';
  }
  if (kind === 'csv') {
    const rows = [['类型', '书名', '作者', '章节', '位置', '颜色', '引用', '想法', '时间']];
    for (const entry of entries) {
      const book = entry.book || {};
      for (const note of entry.notes || []) {
        rows.push(['划线', book.title || '', book.author || '', chapterText(note), percentText(note.percent),
          COLOR_LABELS[note.color] || note.color || '', note.text || '', note.note || '', dateText(note.updatedAt || note.createdAt)]);
      }
      for (const bookmark of entry.bookmarks || []) {
        rows.push(['书签', book.title || '', book.author || '', chapterText(bookmark), percentText(bookmark.percent),
          '', bookmark.excerpt || '', '', dateText(bookmark.createdAt)]);
      }
    }
    return rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n';
  }
  const lines = ['# BookNest 笔记与划线', ''];
  if (!entries.length) lines.push('（暂无划线或想法）', '');
  for (const entry of entries) {
    const book = entry.book || {};
    lines.push(`## ${bookHeading(book)[0]}`, '');
    for (const line of bookHeading(book).slice(1)) lines.push(`- ${line}`);
    lines.push('', '### 划线 / 想法', '');
    if (!(entry.notes || []).length) lines.push('（暂无划线或想法）', '');
    for (const note of entry.notes || []) {
      lines.push(`#### ${chapterText(note)}`, '');
      if (note.text) lines.push(`> ${note.text.replace(/\n/g, '\n> ')}`, '');
      if (note.note) lines.push(`想法：${note.note}`, '');
      const meta = [COLOR_LABELS[note.color] || note.color, percentText(note.percent), dateText(note.updatedAt || note.createdAt)].filter(Boolean);
      if (meta.length) lines.push(`- ${meta.join(' · ')}`, '');
    }
    if ((entry.bookmarks || []).length) {
      lines.push('### 书签', '');
      for (const bookmark of entry.bookmarks) {
        const meta = [chapterText(bookmark), percentText(bookmark.percent), dateText(bookmark.createdAt)].filter(Boolean).join(' · ');
        lines.push(`- ${meta}${bookmark.excerpt ? ' · ' + bookmark.excerpt : ''}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n').trimEnd() + '\n';
}
