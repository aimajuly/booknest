import { cp, mkdir, rm, stat, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 把 pdfjs-dist 的离线阅读运行时同步到 public/vendor/pdfjs。
// 阅读器只在打开 PDF 时动态加载这些文件，不依赖 CDN。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'node_modules', 'pdfjs-dist');
const target = path.join(root, 'public', 'vendor', 'pdfjs');

const files = [
  'build/pdf.min.mjs',
  'build/pdf.worker.min.mjs',
  'LICENSE',
];
const directories = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

await rm(target, { recursive: true, force: true });
await mkdir(path.join(target, 'build'), { recursive: true });
for (const file of files) {
  await copyFile(path.join(source, file), path.join(target, file));
}
for (const directory of directories) {
  await cp(path.join(source, directory), path.join(target, directory), { recursive: true });
}

let total = 0;
async function walk(directory) {
  for (const entry of await import('node:fs/promises').then(fs => fs.readdir(directory, { withFileTypes: true }))) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(full);
    else total += (await stat(full)).size;
  }
}
await walk(target);
console.log(`pdfjs vendor synced: ${(total / 1024 / 1024).toFixed(2)} MB`);
