import { chromium } from 'playwright-core';
import { resolveBrowser } from '../src/browser-config.js';

// 本地检查脚本共用的 Playwright 启动器。
// 显式传入 channel 或设置 BROWSER_CHANNEL 环境变量时按 channel 启动；
// 否则自动解析本机可用的 Chrome / Edge（支持 BROWSER_PATH 覆盖），不再硬编码 Chrome。
export async function launchBrowser(options = {}) {
  const { channel, executablePath, ...rest } = options;
  const chosenChannel = channel || process.env.BROWSER_CHANNEL;
  if (chosenChannel) return chromium.launch({ ...rest, channel: chosenChannel });
  if (executablePath) return chromium.launch({ ...rest, executablePath });
  const resolved = await resolveBrowser('auto');
  return chromium.launch({ ...rest, executablePath: resolved.executablePath });
}
