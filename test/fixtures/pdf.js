// 生成最小可用的多页 PDF（含书签大纲与中文标题），供阅读器测试与回归使用。
// 仅生成测试夹具，不依赖任何第三方库。

function pdfString(value) {
  const text = String(value ?? '');
  if (/^[\x20-\x7e]*$/.test(text)) return `(${text.replace(/[\\()]/g, match => `\\${match}`)})`;
  const bytes = [0xfe, 0xff];
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    bytes.push(code >> 8, code & 0xff);
  }
  return `<${bytes.map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase()}>`;
}

function escapeText(value) {
  return String(value).replace(/[\\()]/g, match => `\\${match}`);
}

export function buildPdf({
  pageCount = 5,
  pageLabels = null,
  outline = null,
  title = 'BookNest PDF Fixture',
} = {}) {
  const pages = Math.max(1, Math.trunc(pageCount));
  const pageLabelsResolved = Array.from({ length: pages }, (_, index) => pageLabels?.[index] || `Page ${index + 1}`);
  const outlineItems = outline === null
    ? [{ title: 'Chapter One', page: 0 }, { title: 'Chapter Two', page: 1 }, { title: '第二章 中文标题', page: Math.min(pages - 1, 2) }]
    : outline;

  const firstPageObject = 3;
  const fontObject = firstPageObject + pages * 2;
  const outlineRootObject = fontObject + 1;
  const outlineFirstObject = outlineRootObject + 1;
  const infoObject = outlineFirstObject + Math.max(0, outlineItems.length);

  const objects = new Map();
  const pageObjectOf = index => firstPageObject + index * 2;
  objects.set(1, `<< /Type /Catalog /Pages 2 0 R /Outlines ${outlineRootObject} 0 R /PageMode /UseOutlines >>`);
  objects.set(2, `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, index) => `${pageObjectOf(index)} 0 R`).join(' ')}] /Count ${pages} >>`);
  for (let index = 0; index < pages; index++) {
    const pageObject = pageObjectOf(index);
    const contentObject = pageObject + 1;
    const label = pageLabelsResolved[index];
    const hue = (index * 0.17) % 1;
    const stream = [
      'q',
      `${(0.92 - hue * 0.3).toFixed(2)} ${(0.35 + hue * 0.35).toFixed(2)} ${(0.3 + hue * 0.4).toFixed(2)} rg`,
      `48 420 304 64 re f`,
      'Q',
      'BT /F1 30 Tf 0.12 0.12 0.12 rg 48 500 Td',
      `(${escapeText(label)}) Tj`,
      'ET',
      'BT /F1 12 Tf 0.25 0.25 0.25 rg 48 390 Td',
      `(${escapeText(`BookNest PDF fixture · page ${index + 1} of ${pages}`)}) Tj`,
      'ET',
      `0.15 0.15 0.15 RG 2 w 48 340 m 352 340 l S`,
      `48 320 m 352 ${300 - (index % 3) * 24} l S`,
      `BT /F1 10 Tf 0.35 0.35 0.35 rg 48 60 Td (${escapeText(label)}) Tj ET`,
    ].join('\n');
    const length = Buffer.byteLength(stream, 'latin1');
    objects.set(pageObject, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 560] /Resources << /Font << /F1 ${fontObject} 0 R >> >> /Contents ${contentObject} 0 R >>`);
    objects.set(contentObject, `<< /Length ${length} >>\nstream\n${stream}\nendstream`);
  }
  objects.set(fontObject, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

  if (outlineItems.length) {
    objects.set(outlineRootObject, `<< /Type /Outlines /First ${outlineFirstObject} 0 R /Last ${outlineFirstObject + outlineItems.length - 1} 0 R /Count ${outlineItems.length} >>`);
    outlineItems.forEach((item, index) => {
      const objectNumber = outlineFirstObject + index;
      const pageIndex = Math.min(pages - 1, Math.max(0, Math.trunc(Number(item.page) || 0)));
      const parts = [`/Title ${pdfString(item.title)}`, `/Parent ${outlineRootObject} 0 R`, `/Dest [${pageObjectOf(pageIndex)} 0 R /Fit]`];
      if (index > 0) parts.push(`/Prev ${objectNumber - 1} 0 R`);
      if (index < outlineItems.length - 1) parts.push(`/Next ${objectNumber + 1} 0 R`);
      objects.set(objectNumber, `<< ${parts.join(' ')} >>`);
    });
  } else {
    objects.set(outlineRootObject, '<< /Type /Outlines /Count 0 >>');
  }
  objects.set(infoObject, `<< /Title ${pdfString(title)} /Producer (BookNest test fixture) >>`);

  const chunks = [];
  let offset = 0;
  const push = text => {
    const buffer = Buffer.from(text, 'latin1');
    chunks.push(buffer);
    offset += buffer.length;
  };
  push('%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n');
  const offsets = [];
  const maxObject = Math.max(...objects.keys());
  for (let number = 1; number <= maxObject; number++) {
    offsets.push(offset);
    push(`${number} 0 obj\n${objects.get(number)}\nendobj\n`);
  }
  const xrefOffset = offset;
  push(`xref\n0 ${maxObject + 1}\n`);
  push('0000000000 65535 f \n');
  for (const position of offsets) push(`${String(position).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${maxObject + 1} /Root 1 0 R /Info ${infoObject} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.concat(chunks);
}
