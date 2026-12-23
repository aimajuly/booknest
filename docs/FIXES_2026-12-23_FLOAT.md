# 浮窗阅读置顶在全屏游戏下失效（2026-12-23）

## 现象

- 浮窗阅读已开启「置顶」（前台显示），但游戏全屏运行、点击游戏画面后，浮窗会被游戏盖住消失。
- 游戏在前台时按 Alt+Tab 切不回浮窗；任务栏与 Alt+Tab 中浮窗和主窗口同名，不易辨认。

## 原因

- Electron 桌面端只在打开浮窗或点击置顶按钮时调用一次 `win.setAlwaysOnTop(true)`。`level` 参数只在 macOS 生效，Windows 下这是普通的 `HWND_TOPMOST`。
- 许多全屏游戏在获得焦点、被点击或切换全屏时会把自己设为置顶窗口（或切换到独占全屏表面），把浮窗压到置顶窗口组下方；浮窗失焦后不会再声明置顶，所以之后一直处于游戏后面。
- 浮窗页标题与主窗口阅读页都是「书名 · BookNest」，且未显式声明任务栏/Alt+Tab 可见性（`setSkipTaskbar(false)`），在 Alt+Tab 中与主窗口难以区分。

## 修复

- `desktop/main.js`：
  - 置顶状态统一由 `applyFloatWindowPinned()` 管理；置顶期间每 650ms 调用 `setAlwaysOnTop(true, 'screen-saver')` + `moveTop()`，把浮窗抬回置顶窗口组最上层（`moveTop` 不抢焦点；仅在窗口可见且未最小化时执行）。
  - 在 `blur`、`focus`、`show`、`restore` 事件时立即重新置顶，并在失焦 220ms 后再抬一次，避免游戏在拿到焦点后再次置顶自己。
  - 取消置顶时立即清除计时器并取消置顶；关闭浮窗时清理计时器、置顶状态与窗口引用。
  - 创建浮窗时显式调用 `win.setSkipTaskbar(false)`，确保出现在任务栏与 Alt+Tab。
- `public/reader.js`、`public/floating.js`：浮窗页标题改为「书名 · 浮窗阅读」（初始为「浮窗阅读 · BookNest」），在任务栏与 Alt+Tab 中与主窗口明确区分。
- `public/index.html`：浮窗外观设置提示补充独占全屏说明。
- 边界：独占全屏（Exclusive Fullscreen）会绕过桌面合成器，任何普通窗口都无法覆盖其上，需要把游戏改为「无边框 / 窗口化全屏」；无边框全屏以及自置顶的全屏窗口，本次修复后浮窗会持续保持最前。

## 验证

- 使用模拟的置顶全屏游戏窗口（Tk `-topmost`，被点击/获得焦点时重新置顶自己）做 Z 序测试：
  - 修复前：游戏出现后 `float_above_game: false`（游戏盖住浮窗）。
  - 修复后：浮窗打开后、真实鼠标点击游戏画面后、浮窗重新获得焦点后均为 `float_above_game: true`；取消置顶后为 `false`，重新置顶后恢复 `true`。
  - 在打包产物 `out/nsis/win-unpacked/BookNest.exe` 上复测结果一致：点击游戏后游戏为前台窗口，浮窗仍位于其上层。
- 回归：`npm run check`、`npm run test:desktop-float`、`npm run test:desktop` 通过；`npm test` 548 项（547 通过 / 1 跳过 / 0 失败）。
- 同时修复 `test/booklist-cache.test.js` 在并行负载下的 TTL 时序偶发失败（初始用例 TTL 40ms 过短，改为 60s；过期用例仍用 30/40ms 并保留 70ms 等待）。
