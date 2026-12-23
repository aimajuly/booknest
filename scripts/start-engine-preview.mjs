// 以 Electron 内置引擎启动本地预览服务：不创建桌面主窗口，不拉起系统 Edge。
// 用法：node scripts/start-engine-preview.mjs [--demo]（端口取 PORT，默认 3210；数据目录 .data/live 或 .data/demo）
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demo = process.argv.includes('--demo');
const port = String(process.env.PORT || 3210);
let electron;
try { electron = createRequire(import.meta.url)('electron'); } catch { electron = ''; }
if (!electron || !existsSync(electron)) {
  console.error('未找到 Electron，请先在项目目录运行 npm ci');
  process.exit(1);
}

const env = {
  ...process.env,
  PORT: port,
  BOOKNEST_SERVER_ONLY: '1',
  BOOKNEST_DATA_DIR: process.env.BOOKNEST_DATA_DIR || path.join(root, '.data', demo ? 'demo' : 'live'),
};
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, ['.', ...(demo ? ['--demo'] : [])], { cwd: root, env, stdio: 'inherit' });
child.on('error', error => { console.error('无法启动 Electron：', error.message); process.exit(1); });
child.on('exit', code => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill());
