// 回归测试用浏览器路径解析。
// Edge 150+ 的无头模式（new headless）会在 Windows 上创建隐藏的 Edge 窗口：测试夹具页
// （Download fixture / Pagination 101 / 测试书单 等）和 BookNest 页面会被注册进系统任务切换器，
// 在 Alt+Tab 中显示为空白/夹具窗口。本地若已安装 Playwright 的 chromium-headless-shell
// （.local/ms-playwright），测试默认改用它：独立无头内核不创建任何浏览器窗口，不会污染桌面；
// 未安装或显式设置了 BROWSER_PATH 时继续保持原行为（使用系统 Edge / Chrome）。
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function headlessShellPath() {
  const base = path.join(projectRoot, '.local', 'ms-playwright');
  let versions;
  try {
    versions = readdirSync(base).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse();
  } catch {
    return '';
  }
  const layouts = [
    ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
    ['chrome-headless-shell-win32', 'chrome-headless-shell.exe'],
    ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
    ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
    ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
    ['chrome-win', 'headless_shell.exe'],
    ['chrome-linux', 'headless_shell'],
  ];
  for (const version of versions) {
    for (const parts of layouts) {
      const candidate = path.join(base, version, ...parts);
      if (existsSync(candidate)) return candidate;
    }
  }
  return '';
}

// 供直接构造 LibraryProvider 或调用 resolveBrowser('auto') 的测试脚本在启动浏览器前调用。
export function preferHeadlessShell() {
  if (!process.env.BROWSER_PATH) {
    const shell = headlessShellPath();
    if (shell) process.env.BROWSER_PATH = shell;
  }
  return process.env.BROWSER_PATH || '';
}
