import { chromium } from 'playwright-core';
import { resolveBrowser } from '../src/browser-config.js';
import { headlessShellPath } from './test-browser-path.mjs';

// 本地检查脚本共用的 Playwright 启动器。
// 显式传入 channel 或设置 BROWSER_CHANNEL 环境变量时按 channel 启动；
// 显式传入 executablePath 时直接使用；
// 否则在未设置 BROWSER_PATH 且本地存在 Playwright chromium-headless-shell 时优先使用它
// （避免 Edge 150+ 无头模式创建隐藏窗口、污染 Windows Alt+Tab）；
// 其余情况自动解析本机可用的 Chrome / Edge（支持 BROWSER_PATH 覆盖）。
export async function launchBrowser(options = {}) {
  const { channel, executablePath, systemBrowser = false, ...rest } = options;
  const chosenChannel = channel || process.env.BROWSER_CHANNEL;
  if (chosenChannel) return chromium.launch({ ...rest, channel: chosenChannel });
  if (executablePath) return chromium.launch({ ...rest, executablePath });
  if (!systemBrowser && !process.env.BROWSER_PATH && rest.headless !== false) {
    const shell = headlessShellPath();
    if (shell) return chromium.launch({ ...rest, executablePath: shell });
  }
  const resolved = await resolveBrowser('auto');
  return chromium.launch({ ...rest, executablePath: resolved.executablePath });
}
