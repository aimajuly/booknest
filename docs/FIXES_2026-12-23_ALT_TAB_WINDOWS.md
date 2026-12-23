# Alt+Tab / 进程中出现的测试夹具窗口（2026-12-23）

## 现象

Alt+Tab 中除了自身正在使用的应用外，还出现 7 个奇怪的窗口卡片：其中可见 `Download fixture`、`Pagination 101`、`测试书单`，其余 4 个为空白标题/空白占位缩略图（对应此前"进程里还有这些东西出现"）。

## 来源与原因

这些窗口全部来自本机执行自动化回归测试时启动的 **Playwright 无头浏览器（系统 Edge）与 Electron 测试实例**，不是安装版 BookNest 的功能，也不是残留病毒/第三方程序：

| 窗口标题 | 来源 |
| --- | --- |
| `Download fixture` | `scripts/check-browser-stream.mjs` 的本地夹具页（`<title>Download fixture</title>`） |
| `Pagination 101` | `scripts/check-booklist-pagination.mjs` 的本地夹具页（`<title>Pagination ${id}</title>`） |
| `测试书单` | `scripts/check-booklist.mjs` 等书单夹具页（`<title>测试书单</title>`） |
| 空白标题/空白缩略图 | 同一批测试浏览器或 UI 回归脚本打开的 `BookNest` 页面/初始空白页 |

根因：**Microsoft Edge 150+ 的无头模式（new headless）在 Windows 上会创建真实的 Edge 浏览器窗口**（实测标题形如 `Pagination 101 和另外 1 个页面 - 用户配置 1 - Microsoft Edge`，`IsWindowVisible=false`，带 `WS_EX_NOREDIRECTIONBITMAP`）。Playwright 通过系统 Edge 执行无头回归时为每个测试页面创建一个隐藏窗口；Windows 11 的 Alt+Tab 仍会把这些窗口列出来（缩略图为空白占位、标题按卡片宽度截断，正好显示为 `Download fixture` / `Pagination 101` / `测试书单`）。测试结束后进程退出，这些卡片随之消失；若资源管理器缓存了幽灵项，需要重启资源管理器或重新登录才会立即清除。

## 修复

1. 新增 `scripts/test-browser-path.mjs`：自动查找项目内 `.local/ms-playwright/chromium_headless_shell-*/**/chrome-headless-shell(.exe)`，供无头回归测试使用。
   - 独立 `chrome-headless-shell` 不创建任何浏览器窗口（实测枚举顶层窗口为 0），不会进入任务栏 / Alt+Tab。
   - 未安装 headless shell 的机器、或测试者显式设置了 `BROWSER_PATH` 时，继续保持原行为（系统 Edge / Chrome），不影响 CI 或其他环境。
2. `scripts/launch-browser.mjs`：未显式传入 `channel` / `executablePath`、未设置 `BROWSER_PATH` 且为无头模式时，优先使用本地 headless shell；新增 `systemBrowser: true` 选项用于强制系统浏览器。
3. `scripts/check-visual.mjs` 与 `scripts/check-a11y.mjs` 传入 `systemBrowser: true`：视觉基线（14 张截图）与对话框焦点语义依赖生产浏览器 Edge 的渲染/原生行为，继续保持系统 Edge（其中 `check-a11y` 的焦点归还是 Chromium 原生 `<dialog>` 的差异，使用 Edge 验证生产行为）。
4. 直接构造 `LibraryProvider` 或直接调用 `resolveBrowser('auto')` 的测试脚本（`check-adapter`、`check-booklist`、`check-booklist-pagination`、`check-browser-stream`、`check-parallel-browser-stream`、`check-download-limit`、`check-download-initiation`、`check-appearance`、`check-webdav`、`check-queue-performance`）在顶部调用 `preferHeadlessShell()`，这些正是产生 `Download fixture` / `Pagination 101` / `测试书单` 等夹具窗口的脚本。
5. 本地已下载 Playwright `chromium-headless-shell` 到 `.local/ms-playwright`（约 275 MB，已被 `.gitignore` 忽略，不进入源码包与安装包）；重新安装命令：
   `PLAYWRIGHT_BROWSERS_PATH=.local/ms-playwright node node_modules/playwright-core/cli.js install chromium-headless-shell`

## 验证

- 使用 headless shell 运行 `scripts/check-p2.mjs` 全程监控顶层窗口：没有新增任何 `BookNest` / 夹具标题窗口（0 个）；`check-booklist-pagination.mjs` 在旧路径下会创建 `Pagination 101` 隐藏窗口，改用 headless shell 后为 0 个。
- 未设置 `BROWSER_PATH` 时，全部浏览器/Provider 回归通过：`check-adapter`、`check-booklist`、`check-booklist-pagination`、`check-browser-stream`、`check-parallel-browser-stream`、`check-download-limit`、`check-download-initiation`、`check-p0`、`check-pdf`、`check-cbz`、`check-cbr`、`check-fulltext`、`check-opds`、`check-health`、`check-backup`、`check-prefs-sync`、`check-reader`、`check-reader-plus`、`check-auto-convert`、`check-modules`、`check-search-workspace`、`check-page-actions`、`check-renderer-overlap`、`check-ux`、`check-p2`、`check-settings`、`check-booklists`、`check-library-cards`、`check-appearance`、`check-webdav`、`check-queue-performance`、`check-ui`、`check-result-views`、`check-booklist-ui`。
- 保留系统 Edge 的回归通过：`check-a11y`、`npm run test:visual`（14 张基线，差异 0.00%）。
- `npm run check`、`npm test`（548 项，547 通过 / 1 跳过 / 0 失败）通过。
- 本机已停止 3210 预览服务与临时 3211 演示实例，清理了残留测试安装目录；当前无 `BookNest.exe` / `electron.exe` / 测试浏览器进程。

## 若 Alt+Tab 仍显示已消失窗口的残影

测试进程退出后条目一般会立即消失；如果 Windows 11 仍缓存旧卡片，可任选其一：

- 任务管理器结束并重新启动「Windows 资源管理器」；
- 注销并重新登录 Windows；
- 设置 → 系统 → 多任务 → Alt+Tab → 将「显示来自应用的标签页」改为「仅打开的窗口」（仅影响 Edge 标签显示方式，可选）。
