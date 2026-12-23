# 本地定制版说明（BookNest / 书巢）

本仓库基于开源底版 `zlibrary-no-public` 改造而来，品牌为「书巢 BookNest」，功能目标与底版一致，运行方式、站点引擎与界面有较大差异。本文记录相对底版的改造内容、运行方式和已知限制；其余上游功能说明见 `README.md`。

## 运行方式

| 方式 | 命令 | 站点引擎 | 说明 |
|---|---|---|---|
| **预览（推荐）** | `npm run preview`（演示：`npm run preview:demo`） | Electron 内置 Chromium | 不创建桌面窗口、不拉起系统 Edge，固定端口 3210，数据目录 `.data/live`（demo 用 `.data/demo`），供浏览器预览面板使用 |
| 桌面窗口 | `npm run desktop` / `npm run desktop:demo` | Electron 内置 Chromium | 正常桌面窗口 + 托盘；应用内登录窗口与站点引擎共享会话分区 |
| 网页模式 | `npm start`（演示：`npm run demo`） | Playwright（本机没有 Chromium 时回退系统 Edge） | 仅在没有 Electron 时使用；会拉起 Edge 进程，不推荐作为日常预览 |

- 预览服务相关环境变量：`PORT`（默认 3210）、`BOOKNEST_DATA_DIR`（数据目录，默认 `.data/live` 或 `.data/demo`）、`BOOKNEST_USER_DATA`（Electron 用户数据目录，用于多实例隔离）、`BOOKNEST_SERVER_ONLY=1`（后台服务模式，不建主窗口）。
- 后台预览模式（`BOOKNEST_SERVER_ONLY=1` / `--server-only`）使用独立的 Electron 配置目录 `%APPDATA%\BookNest Local Library Preview`，不再占用安装版的 `%APPDATA%\BookNest Local Library` 单实例锁；修复「预览服务运行时点击安装版快捷方式无法启动（进程静默退出）」。安装版与预览共用账号/书库时，可把 `.data/live` 的数据复制到 `%APPDATA%\BookNest Local Library\live`。
- **桌面窗口标题栏（2026-12-22）**：Windows 主窗口改为无边框（`frame: false`，保留系统边缘缩放与阴影），移除系统 `titleBarOverlay` 浮层；在顶栏操作区末尾新增 `.window-controls`（`#window-minimize` / `#window-maximize` / `#window-close`），通过 `desktop/preload.cjs` 的 `windowControls` 与主进程 IPC 控制最小化/最大化还原/关闭（关闭沿用原 `requestWindowClose` 确认流程），最大化状态同步 `is-maximized` 与箭头图标/`aria-label` 切换；双击顶栏空白处也可最大化/还原。`html[data-desktop-window]` 下顶栏与侧栏（含 `.brand` Logo/标语区）空白处为 `app-region: drag`，交互控件为 `no-drag`；Logo 图片设 `-webkit-user-drag: none` 与 `pointer-events: none`，修复拖动 Logo 产生图片拖影/残影。`scripts/check-desktop.mjs` 已改为断言自绘控制键位置、拖拽/非拖拽区、最大化切换与 Logo 不可拖动。
- 停止服务：`npm run stop:background` 只针对 `npm start` 启动的网页服务；Electron 预览服务结束其 Electron 进程即可。

## 品牌与界面

- 品牌名「BookNest / 书巢」：侧栏 logo `public/brand-logo.svg`（无副标语）、侧栏标语「看书，／从此做一个与文字为伍的人。」；桌面图标 `desktop/app-icon.ico|icns|png` 已替换为 BookNest 双色图标（经 `scripts/export-app-icons.mjs` 导出）。
- 视觉：`theme.css` 双主题（书香羊皮纸 / 电影感书巢）；`motion.css` 动效（含 `prefers-reduced-motion`）；`shell.css` 壳层（方案 B）。
- 壳层：分组侧栏（发现 / 过程 / 资产 / 工具）、顶栏（标题、全局搜索 Ctrl K、队列进度、账号胶囊、主题切换、右栏开关）、任务流水线（发现 → 匹配中 → 下载中 → 已入库 → 加工中 → 同步）、右栏（≥1360px 常驻可收起，记忆 `localStorage['booknest.taskRail']`；<1360px 抽屉）、「为您推荐」顶部书桌摘要。
- 导航新增「主题书单」（`data-view="booklists"`，`public/themed-booklists.js` + `public/booklists.css`），保留原有「书单导入」（网站链接 / 粘贴书目）。

## 站点与账号

- **书源默认留空**：首次使用需在「设置 → 账号与站点」填写并检测站点（地址由你自行填写，仓库不内置站点域名）。站点镜像域名会轮换：2026-12-22 实测旧镜像域名会自动跳转到新域名；引擎检测到跳转时会在错误提示里直接给出新域名（如「站点已跳转到 <新域名>，请在「设置 → 账号与站点」把站点地址改为该域名并重新登录」），改站点后可用已保存账号自动登录。`src/site-trust.js` 对自配站点：`unknown` 放行，`revoked` / `suspicious` / `invalid` 拒绝；上游签名名单的私钥不在本仓库维护者手中，无法重签，**请只填写你信任的站点**。
- **Electron 站点引擎**（`desktop/site-engine.js`，`ElectronSiteProvider`）：用隐藏 `BrowserWindow` + 会话分区 `persist:booknest-site` 抓取站点，提供搜索、分类、推荐、书籍详情、下载、额度读取、书单读取、应用内登录；已实测登录会话恢复、搜索、分类、推荐、额度、主题书单。
- 账号密码经 `src/account.js` 保存，仅本机（桌面用 `safeStorage`，网页模式 base64，文件权限 600）；Cookie 存 `site-cookies.json`，桌面端导入 Electron 会话分区，网页端交给 Playwright。自动登录走 `signInWithSavedCredentials`；桌面「打开登录浏览器」为应用内登录窗口，登录后 Cookie 桥接回服务。
- 账号隐私：设置页的绑定摘要、登录成功提示（`maskEmail`，如 `rea***86@example.com`）均中间打码；「账号邮箱」输入框未聚焦时显示打码值，聚焦编辑时恢复完整邮箱，失焦未修改则重新打码。
- 可信名单：设置页不再提供「更新名单」按钮（上游名单源 `raw.githubusercontent.com/booknest/booknest/...` 固定返回 404，且签名私钥不在本仓库），改为在「检测站点」下显示内置名单信息（当前 v1 · 有效期至 2027-03-12 · 2 个已核验站点 · 自配站点无需更新名单即可使用）；`/api/site/refresh` 与 `site-trust.refresh()` 仍保留供未来使用，失败信息会说明继续使用内置名单。
- 网页模式（`src/provider.js`，Playwright）保留完整方法，用于测试与无 Electron 环境。

## 主题书单（Z-Library 公开专栏）

- 入口：「发现 → 主题书单」。站点来源：`/booklists`「公开专栏」（他人整理、公开推荐的书单；每个书单含整理者、本数、浏览/评论、简介、编辑精选、封面预览）。「我的书集 / 收藏」尚未接入。
- 站点接口（由引擎在已登录页面内调用，同源）：
  - 列表：`GET /papi/booklist/get-page/<n>?access=public&order=popular|date_created|date_updated|bestmatch&searchQuery=<q>&color=all&languages[]=<lang>`，返回 `readlists[]` + `nextPage`。
  - 单书单全量书籍：`POST /papi/booklist/<id>/get-books/<n>?order=date_saved&searchQuery=&hash=<hash>`（body `{}`，需 `x-requested-with: XMLHttpRequest`），返回 `books[{ book:{href,title,author,year,language,extension,filesizeString,cover,...} }]` + `pagination`，每页 20 本。
- 服务接口：`POST /api/booklists/search`、`POST /api/booklists/books`（`statusOnly: true` 用服务端缓存刷新书库状态）、`POST /api/booklists/download`（`{ url, ids? }`，不传 `ids` 即整张书单）。
- 查重口径：**同一版本（`/book/<id>`）不论格式**，只要书库中存在可用文件即视为「书库已有」，打开书单时置灰、禁用勾选，一键下载时由服务端再次实时查重并剔出下载序列；已在队列（排队中/下载中）的书也不会重复入队。剔除结果返回 `added / skippedLibrary / skippedQueue / reused / total`。
- 下载顺序：按书单原本顺序入队；`fresh = 书单顺序中未被剔除的书`。
- 读取与进度：Electron 引擎在打开书单页读取标题/作者/简介后，按分页接口 4 路并发读取剩余页（保持页码顺序、按书籍 id 去重，遇 5xx/超时自动重试 2 次），服务端通过 SSE `booklists-progress` 推送进度，前端显示「已读取 N 本（x / y 页）…」与进度条；461 本书单实测约 8.9 秒（原顺序读取 22.8 秒）。
- 缓存与上限：服务端内存缓存书单 10 分钟（最多 6 张）；单张书单最多 5000 本（250 页），超过则报错并保留已读部分；单次请求上限 180 秒。

## 设置中心（2026-12-22 改版）

- 目录：`public/index.html`（#view-settings）、`public/settings.css`（新样式表，已登记 `src/renderer-assets.js` 与 `index.html`）、`public/app.js`（设置中心逻辑块）。旧的 `style.css` 设置规则保留，由 `#view-settings` 前缀的 `settings.css` 覆盖。
- 结构：左侧「设置中心」分组导航（账户与连接 / 使用偏好 / 数据与支持）带搜索框、每项实时状态小字与底部本机存储提示；右侧每个分区有引导标题、说明与状态徽标（账号登录状态、并发与恢复方式、主题、WebDAV、版本），表单内容以卡片呈现并区分卡片头部 / 行 / 操作栏；折叠面板与设置卡使用清晰标题层级。
- 交互：分区选择记忆（`localStorage['booknest.settingsSection']`，刷新/重进保持上次所在分区）；侧栏搜索支持按设置项名称或说明检索，结果以浮层列出，点击或回车跳转到对应分区、自动展开折叠面板并滚动高亮目标，Esc / 点击外部关闭；外观主题改为明暗预览卡片（radio 仍为 `appearance-theme`，可访问名称保持「明亮主题」「暗色主题」）；状态徽标随会话、保存设置、主题切换与 WebDAV 快照实时更新。
- 响应式：≥901px 为左侧栏 + 内容滚动区（内容容器宽度 <600px 时行自动由左右两列改为上下堆叠）；≤900px 侧栏收起为顶部横向标签条（隐藏状态小字），内容区自然滚动；≤640px 卡片与控件进一步紧凑。所有既有 `id`、`name`、`data-settings`、`aria-controls` 与表单提交行为保持不变。
- 回归：`npm test` 457 项（456 通过 / 1 跳过）；`npm run check` 通过；`npm run test:ui`（3211 demo 实例）、`check-queue-controls`、`check-webdav`、`check-renderer-overlap`、`npm run test:booklists`、`npm run test:settings` 通过；实测演示/真实实例 1440、1280、1080、900、390 宽度无横向溢出、无控制台错误（截图 `settings-v2-*.png`）。`scripts/check-appearance.mjs` 已同步当前主题令牌与移动端品牌布局（浅色 `--bg #f6f1e7`、`--accent-fill #a8500f` / 暗色 `#c9963f`、主题过渡等待、设置分区标题含 AI 配置）并通过；`scripts/check-result-views.mjs` 在演示实例（`TEST_ORIGIN=http://127.0.0.1:3211`）上通过。

## 信息架构调整（2026-12-22）

- **AI 配置并入设置**：主导航「工具」组不再单独显示「AI 配置」；设置侧栏新增「智能工具 → AI 配置」，内部保留 PDF 默认处理方式 / 本地语义模型 / 自定义 API / MCP 连接四个子页签（`[data-ai-settings]` 与 pane ID 原样保留，样式由 `settings.css` 接管）。`zlib:open-ai-settings` 事件（MCP 弹窗的「MCP 设置」、转换对话框里的模型/API 入口）改为跳转到「设置 → AI 配置」对应子页签；`ai-local.js` 的可见性判断改为沿祖先 `hidden` 检查，不再依赖 `#view-ai`。
- **侧栏底部 AI 快速入口**：`.sidebar-note` 在状态与书单提醒之间新增 `#ai-quick-entry`（bot 图标，`aria-label="AI 配置"`），点击直接打开「设置 → AI 配置」；停留在 AI 配置分区时高亮（`is-active` / `aria-current="page"`），AI 已配置或启用 MCP 时图标右上角显示小圆点。设置导航新增「AI 配置」状态徽标（未配置 / API 已配置 / MCP 已启用）。
- **书桌摘要移到搜索书籍**：`#desk-summary`（进行中 / 每日额度 / 最近入库三张卡片）从「为您推荐」顶部移动到「搜索书籍」视图顶部；进入搜索与设置时强制刷新汇总数据。
- **流水线仅在下载队列**：`#pipeline` 只在 `body[data-view="queue"]` 显示，其他视图全部隐藏（`body:not([data-view="queue"]) .pipeline { display: none; }`）；≤1024px 原有隐藏策略保留。
- 脚本同步：`check-ui` 分区标题断言加入「AI 配置」；`check-ai-agent-workflows` / `check-page-actions` 改走 `#ai-quick-entry`；`check-queue-controls` 夹具补充 `/api/ai` 与 `/api/mcp` 只读汇总响应；`check-appearance` 更新为当前主题令牌并补齐「AI 配置」分区检查；`check-result-views` 在测试状态中固定为未绑定账号（不依赖 live 账号）并在演示实例上通过。回归结果：`npm test` 457 项（456 通过 / 1 跳过）、`npm run check`、`check-ui`（3211 演示实例）、`check-page-actions`、`check-queue-controls`、`check-webdav`、`check-renderer-overlap`、`check-booklists`、`check-appearance`、`check-result-views`（3211 演示实例）、`npm run test:settings` 通过。
- **设置中心 UI 回归（2026-12-22）**：新增 `scripts/check-settings.mjs`（`npm run test:settings`，自建演示服务 + 无头浏览器），覆盖主导航无 AI 配置 / 侧栏 AI 快速入口可见、书桌摘要位于搜索页顶部、流水线仅在下载队列显示、设置侧栏四组与 7 个分区切换、外观明暗预览卡即时生效并同步徽标、分区记忆（刷新恢复）、设置搜索浮层 / 回车跳转自动展开 / Esc 与点外部关闭 / 搜索词保留、搜索 MCP 跳转到 AI 配置 MCP 子页签并点亮快速入口、AI 快速入口默认子页签与四页签切换、离开 AI 分区取消高亮、`zlib:open-ai-settings` 跳转、1280/1100/900/390 宽度无横向溢出，全部通过。

## UX P0 修复（2026-12-22，依据 `docs/UX_AUDIT_2026-12-22.md`）

- **P0-1 旧域名绑定按钮移除**：删除 `public/app.js` 中硬编码旧镜像地址的 `Z_SITE_URL` 与 `#account-bind-site`（「绑定 z站地址」）按钮及其处理函数；设置页「账号与站点」卡片只保留「应用内登录 z站」，站点地址统一在上方「站点与登录会话」中维护与检测。
- **P0-2 错误归一化**：`api()` 统一处理 fetch 失败 / 超时 / 非 JSON 响应 —— 用户中止（`AbortError`）照旧抛出；超时 →「请求超时，请稍后重试」；断网 →「无法连接本地服务，请确认 BookNest 仍在运行，然后重试」；HTTP 非 2xx 有 `error` 字段则保留服务端文案，否则按 401/403/404/429/5xx 映射中文提示；非 JSON 成功响应 →「本地服务返回异常（HTTP xxx）」。错误对象带 `kind`（`network` / `timeout` / `server` / `http`）与 `status`。
- **P0-3 错误提示可靠化**：`#toast` 改为多条堆叠容器（最多 3 条错误），成功 5 秒自动消失且替换旧成功提示，错误 toast 使用 `role="alert"` + `aria-live="assertive"`、悬停/聚焦暂停计时、20 秒后自动消失，带「关闭提示」按钮；关闭后焦点归还触发按钮（`task(button, fn)` 失败时把触发按钮传给 `toast`）。`#connection-error` 改为 `role="alert"` 结构。
- **P0-4 断线横幅与重连**：`#connection-error` 增加 `#connection-error-text` 与 `#connection-retry`；CSS 改为 `position: sticky`（`top: calc(var(--shell-topbar) + 10px)`，`z-index: 39`），任意视图/滚动位置可见；`body.is-disconnected` 标记断连态；`task()` 在断连时拦截其余任务并提示「本地服务未连接，请先点击页面顶部的「重新连接」」；`search()` 与「下载所选」同样前置提示；点击「重新连接」立即 `refresh()`，恢复后横幅消失并 toast「已重新连接本地服务」；断线/恢复时同步侧栏状态与账号胶囊。
- **P0-5 亮色对比度**：`public/shell.css` 12 处、`public/style.css` 4 处语义文字由 `--quiet` 改为 `--muted`（侧栏分组标题 3.38 → 4.59:1，顶栏 kicker / Ctrl K 3.69 → 5.01:1，书桌摘要标签 4.09 → 5.55:1，流水线箭头同步改为 `--muted` 0.55 透明度）；仅保留圆点/分隔线等装饰元素使用 `--quiet`；实测明暗主题 × 搜索/设置/队列 0 处不达标。
- **P0-6 额度自动刷新**：`shellRenderQueue` 调 `noteQuotaAfterQueue()`，检测到已完成任务数增加或 `autoPause.kind === 'quota'` 新出现时，在已登录且非演示/非断连状态下标记 `shell.quotaStale`、书桌摘要显示「额度可能已变化 · 正在刷新…」，并节流（≥5 秒）调用 `/api/quota/check` 更新 `shellSetQuota` 与账号胶囊；失败时清除过期标记保留旧值。实测模拟队列完成事件后 2.6 秒内书桌摘要与胶囊更新为 `9 / 10`。
- **回归**：新增 `scripts/check-ux.mjs`（`npm run test:ux`，自建演示服务 + 无头浏览器），覆盖：旧绑定按钮与旧域名清除、明暗主题 × 搜索/设置/队列对比度 0 违规、502 HTML 与断网搜索文案归一化、错误 toast（alert / 持续可见 / 关闭 / 焦点归还）、断线横幅吸顶 + 滚动可见 + 离线不提交 + 重试恢复提示。实测通过；`npm test` 457 项（456 通过 / 1 跳过）、`npm run check`、`check-ui` / `check-appearance` / `check-result-views`（3211 demo）、`test:settings`、`test:booklists`、`check-queue-controls`、`check-webdav`、`check-renderer-overlap`、`check-page-actions` 全部通过。

## UX P1 修复（2026-12-22）

- **状态术语统一**：`sessionLabels['logged-in'].label` 由「正常运行」改为「已登录」，与顶栏账号胶囊、设置卡片「账号状态 · 已登录」、设置侧栏小字一致；`scripts/check-result-views.mjs` 断言同步更新。
- **首屏主题不闪白**：新增 `public/theme-init.js`（`<head>` 中同步加载、CSP 同源外链、已登记 `renderer-assets.js`），读取 `localStorage['booknest.theme']` 在首帧应用 `data-theme`；`applyTheme()` 写入缓存，`/api/state` 返回后以服务端值为准。
- **搜索加载与取消**：`renderBooks()` 在首次搜索且无结果时渲染与当前布局一致的 `.book-skeleton`（封面/网格/列表），结果容器 `aria-busy`；`#stop-search` 在搜索中显示，点击调用 `cancelSearch()` 并清理新搜索状态、恢复按钮、聚焦输入框并 toast「已停止搜索」；骨架动画在 `prefers-reduced-motion` 下停用。
- **错误态与重试**：主题书单详情失败显示 `role="alert"` 文案 + `#booklist-detail-recovery`（「重试打开书单」`#booklist-detail-retry` / 「返回书单列表」`#booklist-detail-back`）；书库 `library.js` 统一归一化 fetch 超时/断网/非 JSON 错误，失败显示 `#local-library-retry`「重试读取书库」，成功隐藏。
- **字段级校验**：新增 `ensureFieldError/setFieldError`（字段下方 `p.field-error[role=alert]`、`aria-invalid`、`aria-describedby`）；`#account-form` / `#settings-form` / `#download-settings-form` 加 `novalidate`；账号邮箱、站点地址（新建 URL 协议校验）、下载目录在提交前校验并聚焦首个错误字段；服务端关于邮箱/密码/站点/目录的错误映射回对应字段；输入时自动清除错误。样式在 `settings.css`。
- **字号阶梯**：结果卡片 `.book-meta` 9→11px、`.book-author` / `.format-tag` / 下载按钮 / 筛选标签 / 列表视图元信息 / 状态徽标等 10→11px；设置导航标签与说明 10.5→11px；移动端底部导航 10.5→12px、角标 10.5px；部分纯装饰性封面占位字仍保留小字号。
- **统一确认对话框**：新增 `public/confirm-dialog.js`（`confirmDialog` 返回 `'confirm' | 'alternate' | 'cancel'`，`confirmAction` 返回布尔；原生 `<dialog id="confirm-dialog">`，默认焦点在「取消」，Esc 取消，关闭后焦点归还触发元素；`tone='danger'` 使用危险色主按钮），样式在 `style.css`。`app.js`（账号清除 / 移除书单 / 恢复自动暂停队列 ×2 / 等待额度恢复）、`webdav.js`（取消全部 / 保存重置 / 空目录确认 / 清除配置）、`webdav-plan.js`（启用自动任务）、`ai-local.js`（移除本地模型）共 10 处 `confirm()` 全部迁移。
- **大书单下载保护**：主题书单可下载数 >20 时 `download(true)` 先弹 `confirmDialog`：「下载整张书单？」显示将入队数量与按每日 10 本估算的天数，按钮「先不下 / 先下载前 10 本 / 全部入队（N 本）」；选择前 10 本只按书单顺序提交前 10 个 id；≤20 本保持一步入队。
- **设置搜索无障碍**：输入框 `role="combobox"` + `aria-expanded` + `aria-controls` + `aria-autocomplete="list"`，结果 `role="listbox"`、项 `role="option"`；匹配片段用 `<mark>` 高亮并显示所属分区；输入框 ↓ 进入首项，结果内 ↑↓/Home/End 移动、↑ 回到输入框、Esc 回到输入框；输入有值时显示 `#settings-search-clear` 清除按钮。
- **搜索页签键盘**：关闭按钮 `tabindex="0"`，页签与关闭按钮标注 `aria-keyshortcuts="Delete"`，关闭按钮 `title="关闭页签（Delete）"`；关闭后焦点落在相邻页签。
- **移动端热区（≤640px）**：侧栏底部图标 40px、顶栏图标/队列按钮/账号胶囊 40px、搜索主按钮与筛选按钮 `min-height: 40px`、搜索页签与关闭按钮 40px、新建页签 40px、右栏页签 40px、额度读取 40px、右栏关闭 40px；实测 390 / 360 / 320 宽度无横向溢出，可见操作控件无 <40px 命中盒。
- **脚本同步**：`check-page-actions` / `check-queue-controls` / `check-webdav` 由监听原生 dialog 改为操作 `#confirm-dialog`（取消 / 确认 / 备选按钮）；`check-result-views` 登录状态文案改为「已登录」；`check-ux` 扩展为 14 组断言。
- **回归**：`npm test` 457 项（456 通过 / 1 跳过）、`npm run check`、`npm run test:ux`、`test:settings`、`test:booklists`、`check-ui` / `check-appearance` / `check-result-views`（3211 demo）、`check-queue-controls`、`check-webdav`、`check-renderer-overlap`、`check-page-actions` 全部通过。

## 阅读器 / 侧栏折叠 / 书库书名 / 浮窗阅读（2026-12-22，同日迭代）

- **左侧栏折叠**：`public/index.html` 侧栏加 `id="sidebar"`，右侧边缘新增 `#sidebar-toggle` 折叠手柄（桌面端 ≥901px 可见）；`theme-init.js` 首屏读取 `localStorage['booknest.sidebarCollapsed']` 设置 `html[data-sidebar="collapsed"]` 避免闪动；`app.js` 负责切换、焦点/ARIA（`aria-expanded`/`aria-controls`、折叠时 `inert` + `aria-hidden`）、`localStorage` 持久化与 340ms 动画类；折叠时侧栏左移隐藏、`main`/`.topbar` 归零并留出 22px 左侧避让，展开按钮固定在左侧边缘中部并显示「展开侧栏」文字；≤900px 隐藏手柄与折叠行为，移动端顶栏布局不受影响。
- **书库「显示书籍名称」开关**：书库标题栏新增 `#library-show-titles` 复选框（持久化 `localStorage['booknest.libraryShowTitles']`）；`library.js` 的 `coverTile` 增加 `.library-tile-title`，`#local-library-results.show-titles` 时在封面下方显示书名（最多两行省略）；默认关闭；网格/列表视图原本即显示书名。
- **应用内阅读器**（`public/reader.js`、`public/reader.css`、`public/index.html #reader`）：
  - **打开方式**：书库卡片/封面**双击**打开（单击「查看详情」延迟 200ms 以区分双击，宽屏原有非模态详情、窄屏模态详情保持不变）；书库卡片操作、更多菜单与详情对话框新增「阅读」按钮；支持 EPUB / TXT / FB2 / PDF（PDF 以内嵌原版式 iframe 预览，目录/书签/字号等控件相应禁用）以及演示 `.demo.txt`；其他格式给出中文提示。
  - **内容解析**：`src/reader-content.js` 与 `src/read-epub-export.js` 的 `readEpubForReader()`：复用现有 EPUB 解析（sanitize 白名单、目录锚点、图片资源）并内联为 data URL；TXT 自动识别 UTF-8 BOM / UTF-16 / GB18030 并按中文章节标题分章（无标题时按段落切分）；FB2 先转 EPUB 再按 EPUB 读取；输出分章 HTML 与目录 `{title, depth, chapter, anchor}`；上限 1200 章、40MB。
  - **横向分页阅读**（`public/reader.js` 多列分页 + `#reader-viewport`）：每章按视口宽高做 CSS 多列排布（`column-width = 视口宽`，`column-fill: auto`，横向 `translate3d` 翻页，180ms 过渡；`prefers-reduced-motion` 关闭动画），图片/表格/代码块/标题避免跨页拆分，图片按页高限高；`measurePages()` 以 `scrollWidth / stride` 计算页数；字号/字体/行距变化、图片加载完成、窗口/浮窗尺寸变化（`ResizeObserver`）都会重新分页并保持章内相对位置；旧版纵向滚动比例与新分页比例兼容（进度与书签仍存 `chapter + ratio`，`ratio` 为章内页位置 0–1）。
  - **翻页交互**（参考主流阅读软件）：底部栏改为「← 上一页 / 进度百分比 · 第 x / y 页 / 下一页 →」，章节首页上一页自动翻到上一章末页，章节末页下一页进入下一章首页，全书首/末页按钮禁用并提示「已经是第一页了 / 最后一页了」；**点击区域翻页**：视口左 30% 上一页、右 30% 下一页、中间 40% 切换沉浸模式（隐藏/显示顶栏与底栏，版面与分页保持不变，Esc 恢复）；**触摸左右滑动**翻页（鼠标拖动保留为选中文字）；**滚轮/触控板**上下或左右滚动翻页（320ms 节流）；键盘 `←/PageUp` 上一页、`→/PageDown/Space` 下一页、`Shift+Space` 上一页、`Home/End` 全书首末页；正文内 `#anchor` 链接跳转到对应页；首次打开提示操作方式（`booknest.reader.tapHint`）。
  - **工具栏与面板**：顶部工具栏（返回、书名/作者/章节、目录、添加/移除当前页书签、书签列表、Aa 阅读设置、浮窗按钮、浮窗内的置顶按钮）、进度条；目录与书签侧边抽屉（桌面保留、窄屏跳转后自动收起）；阅读设置包含 5 套背景主题（纸白/羊皮纸/护眼/夜间/纯黑）、3 种字体（宋体/黑体/楷体）、13–30px 字号滑杆与 A−/A+、3 档行距；`Esc` 关闭面板/取消沉浸/退出阅读，Tab 焦点在阅读器内循环，关闭后焦点回到触发元素。
  - **自动保存与恢复**：`src/reader-state.js`（`reader-state.json`，原子写入）与接口 `GET /api/reader/state?bookId=`、`POST /api/reader/state`、`GET /api/reader/book/<id>`；阅读进度（章节 + 章内页比例 + 总百分比）翻页后防抖 650ms 保存、关闭/切浮窗/`pagehide` 立即保存；重新打开按比例恢复章节与页码并提示「已恢复上次阅读位置」；书签（章节 + 比例 + 当前页摘要 + 时间）支持添加/移除/跳转；字号/行距/字体变化后尽量保持当前阅读位置。
- **浮窗阅读**（`public/floating.js`、`public/float.css`、`desktop/main.js`、`desktop/preload.cjs`）——**重新按「阅读页即浮窗」设计，不再模拟手机外壳/手机界面**：
  - **形态**：浮窗是一块手机大小的独立阅读窗口（默认 400×800，可拖边角自由缩放，最小 300×420），窗口内只有阅读页本身，没有手机圆角外壳、没有底部 6 项导航，也不再承载搜索/书库/设置等整套应用界面。
  - **Electron 桌面端**（`window.desktopLibrary.openFloatReader` / `closeFloatReader` / `setFloatReaderPinned` / `setFloatReaderAppearance` / `onFloatReaderClosed`）：主进程创建真实 `BrowserWindow`（`frame:false`、`thickFrame:true`、`resizable:true`、`alwaysOnTop`、`backgroundColor`、`setOpacity`，独立于主窗口，随主窗口位置靠右显示），加载同源 `/?float=1&openBook=<id>`；无边框窗口通过阅读器顶栏拖动（`-webkit-app-region: drag`，按钮 `no-drag`），沉浸模式隐藏顶栏时保留顶部 16px 拖动区域；拖动系统窗口四边/四角缩放；关闭按钮/Esc 先保存进度再关闭浮窗窗口，`closed` 事件通知主窗口刷新书库与浮窗按钮状态；复用时直接载入新书并刷新置顶/透明度/底色。
  - **浏览器预览 fallback**（无 Electron 桥时）：页内浮窗容器 `#floatFrame`（普通 12px 圆角窗口，不再是 32px 手机外壳）内嵌同源 `/?float=1&openBook=<id>` 阅读页 iframe；顶部 10px 拖动条移动窗口，四角缩放热区调整宽高（限制在视口内），窗口位置与尺寸记忆在 `localStorage['booknest.float.geom']`；打开时背景页变暗模糊（`body.floating-mode::before`），避免半透明窗口透出可读残影文字。
  - **浮窗页**（`?float=1`）：`theme-init.js` 首帧写入 `html[data-float-window="1"]` 并还原底色/不透明度；`float.css` 隐藏应用侧栏、顶栏、`main` 及所有 dialog，只保留铺满窗口的阅读器；阅读背景为不透明主题底色与浮窗底色的轻微混合（不再透出底层页面）；`openBook` 自动打开指定书籍并恢复进度。
  - **置顶**：浮窗内阅读器顶栏新增 `#reader-pin-toggle`（仅浮窗显示），默认置顶（`alwaysOnTop: true` / `localStorage['booknest.float'].pinned`），点击切换并持久化；Electron 中通过 IPC 调用 `setAlwaysOnTop`。
  - **外观**：阅读器 Aa 面板在浮窗内新增「浮窗底色」（5 个预设 + 自定义颜色选择器）与「窗口不透明度」（35%–100%），保存在 `localStorage['booknest.float']`；Electron 调用 `setBackgroundColor` 与窗口级 `setOpacity`，fallback 同步到 `--float-bg-rgb` / `--float-opacity` 作用于整个浮窗容器（窗口级不透明度的透明度语义，不再叠一层阅读器透明底）。
  - **入口与状态切换**：阅读器工具栏浮窗按钮与顶栏 `#float-mode-toggle` 都可进入（未在阅读时使用最近一次打开的书 `localStorage['booknest.reader.lastBook']`，没有则提示先打开书籍）；从阅读中进入时先保存进度并关闭页内阅读器，再由浮窗打开同一本书并恢复章节与页位置；关闭浮窗后刷新书库与队列摘要，按钮状态复位。
- **测试**：`test/reader.test.js`（5 项：文本分章/编码、EPUB 分章与目录锚点/图片内联、TXT/PDF/不支持格式、状态存储与校验）；`scripts/check-reader.mjs`（`npm run test:reader`，自建演示服务 + 无头浏览器）改写为分页与浮窗回归：侧栏折叠与持久化、书库书名开关、双击阅读、横向多列布局（无纵向滚动）、目录跳转、上一页/下一页与章节边界衔接、全书首末页禁用、点击左右/中间区域翻页与沉浸工具栏、滚轮与键盘翻页、方向键/PageDown/Home、书签按页添加-删除-跳转与摘要、字号/字体/行距/主题调整后位置保持、关闭重开恢复同页与设置、浮窗阅读（普通窗口形态/无手机导航/只显示阅读页/置顶开关/底色与窗口不透明度/拖动/四角缩放/尺寸记忆/阅读中切换浮窗保持章节与进度）。
- **已知限制**：PDF 仅内嵌原版式预览（无应用内目录/书签/字体主题/翻页）；MOBI/AZW3/DJVU 暂不支持应用内阅读；阅读进度按章内页位置比例保存，换到不同尺寸的窗口（如主窗口 ↔ 浮窗）时页码会按比例换算；置顶、原生拖边角缩放与窗口级不透明度依赖 Electron 桌面端，浏览器预览使用页内 fallback 窗口；`window.open` 复用同一浮窗窗口。

## 阅读状态 / 划线批注 / 本书搜索（2026-12-22，功能补齐第一批）

- **阅读状态与继续阅读**：`src/reader-state.js` 每本书新增 `status`（`reading` / `want` / `done`，旧记录有进度时载入迁移为在读）、`lastReadAt`、`notes`；打开阅读器自动置为在读（已读保持），`POST /api/reader/state` 可只传 `status` 切换或清除。新增 `GET /api/reader/recent?limit=` 返回「最近阅读」并按书库存在性过滤补全书籍摘要；`/api/library` 每项附带 `reading` 摘要（状态、百分比、最近阅读时间、书签/笔记数），支持 `reading=reading|want|done|unread` 筛选与 `sort=lastReadAt` 排序（`src/library-query.js`、`src/local-library.js` 的 `list()` / 新增 `brief(id)`）。
  - 书库：封面/网格/列表显示阅读状态徽标（在读 xx% / 想读 / 已读），筛选面板新增「阅读状态」，排序新增「最近阅读」；详情对话框新增「阅读状态」切换与「已读至 xx%」摘要，阅读按钮在有进度时变为「继续阅读」；阅读器关闭/保存进度后书库自动刷新徽标。
  - 搜索页书桌摘要：由 3 张卡片扩展为 4 张（≤1100px 两列、≤720px 单列），新增「继续阅读」卡片显示最近阅读书名与状态百分比，点击通过 `booknest:open-reader` 事件直接续读；阅读器进度/关闭和书库更新时刷新。
- **划线 / 想法批注**（`public/reader.js`、`public/reader.css`、`public/index.html`）：阅读器选中正文文字后弹出浮动工具条（黄/绿/蓝/粉四色划线、写想法、复制），选中范围以章节纯文本字符偏移（`start`/`end`）存入 `reader-state` 的 `notes`（含章节、摘要文本、想法、颜色、比例/百分比、时间；服务端 `sanitizeNotes` 校验并限制 600 条、文本 600 字、想法 1000 字、单段 8000 字符）；划线用 `<mark class="reader-note-mark" data-note-id data-color>` 包裹文字节点，不改布局与分页，重开/换章/重新排版后按偏移精确还原；点击正文高亮打开「书签与笔记」面板的笔记页并定位高亮。书签面板改为「书签 / 笔记」双页签（带数量徽标），笔记支持带颜色编辑想法、删除、点击跳转到原页并闪烁定位；工具栏「书签列表」按钮改名为「书签与笔记」，从工具栏打开时默认显示书签页。划线批注在关闭阅读器/切浮窗/`pagehide` 时随进度、书签一并保存。
- **本书搜索**：目录面板改为「目录与搜索」，顶部新增搜索框（`#reader-book-search`）与清除按钮；对全书各章纯文本做忽略大小写匹配（每章文本按需缓存，最多显示 80 处并提示截断），结果列表显示章节名与上下文片段（命中词高亮）；点击结果或按 Enter 逐条跳到对应章节与页码，并在正文中高亮命中片段（`mark.reader-search-hit`）；窄屏跳转后自动收起面板；清除搜索恢复目录列表；Esc 优先清空搜索词。
- **测试**：`test/reader.test.js` 新增阅读状态、笔记非破坏性保存/校验、最近阅读排序用例；`scripts/check-reader.mjs` 扩展 8a/8b/8c 段：划线工具条位置与多色划线、写想法、编辑、删除、点击高亮打开笔记并定位、重开恢复划线、本书搜索跨章跳转与回车逐条、清除搜索、阅读状态徽标/详情切换/状态筛选/恢复在读、继续阅读卡片展示与点击续读。`npm test` 463 项（462 通过 / 1 跳过）、`npm run check`、`npm run test:reader` 全部通过。

## 阅读数据 WebDAV 同步（2026-12-22，功能补齐第二批）

- **同步内容**：把每本书的阅读进度、书签、划线/想法、阅读状态与阅读时间、以及阅读设置（主题/字号/字体/行距）合并为一个远端文件 `.booknest-reading.json`（位于 WebDAV 配置的远程书籍目录根部，约几十 KB），不再只停留在本机 `reader-state.json`。
- **合并策略**（`src/reader-state.js` 的 `exportState()` / `mergeRemote()` 与 `mergeBooks()`）：阅读进度取 `progress.updatedAt` 较新者；书签、笔记按 `id` 取并集，同 `id` 取更新时间较新版本（并在合并后按章节/位置排序）；阅读状态取 `statusUpdatedAt` 较新者；`lastReadAt` 与 `updatedAt` 取较新值；阅读设置取 `settingsUpdatedAt` 较新者。`mergeRemote` 返回本地/远端是否需要更新与计数，本地有变化时立即原子写回 `reader-state.json`；历史数据载入时补 `settingsUpdatedAt` / `statusUpdatedAt`，旧进度记录迁移为在读。
- **传输**（`src/webdav-sync.js` 新增 `syncReading()` / `scheduleReadingSync()`，`src/webdav-client.js` 新增 `putSmall()`）：先 `PROPFIND` 探测远端文件，`GET` 读取（上限 12 MB，超限或无法解析时拒绝覆盖并保留远端原文件），合并后仅在远端内容落后时以 `PUT` 写回（新建用 `If-None-Match: *`，更新用 `If-Match: etag`，412 冲突自动重读合并重试最多 3 次）；成功后记录 `lastSync` 与书/书签/笔记计数到 `webdav.json`（`readingSync`），失败记录 `lastError`；同一时刻只运行一次，期间发生的新本地保存会在结束后补跑。
- **触发时机**：保存阅读状态（`POST /api/reader/state`）后 4 秒防抖自动拉取合并并推送（新设备打开任一书籍产生首次保存、或点手动按钮时自动拉取合并）；设置 → 同步新增「阅读数据同步」卡片，显示上次同步时间/数量或失败原因，并提供「同步阅读数据」按钮（`POST /api/webdav/reader-sync`）。服务端通过 SSE `reader-sync` 广播同步结果与 `localChanged/changed`，前端刷新「继续阅读」卡片与书库徽标（其他设备的进度会自动出现）。
- **测试**：`test/reader.test.js` 新增 `mergeRemote` 双设备合并用例（进度取新、书签并集、同笔记取新版本、无效版本拒绝、稳定态不重复写入）；新增 `test/reader-sync.test.js` 使用模拟 WebDAV 服务启动两个独立书库实例，验证 A 同步后 B 首次同步拉齐进度/状态/书签/笔记/设置，随后双方交叉修改（B 改笔记并加书签、A 更新进度）再同步后两边都保留并集与较新值，以及远端 JSON 损坏时拒绝覆盖并保留原文件；`test/fixtures/webdav.js` 的 `PUT` 支持 `If-Match` 条件覆盖（无匹配仍返回 412）。`check-settings.mjs` 同步书桌摘要卡片数量为 4，通过。

## 书库增强：自动转换阅读与监视目录自动入库（2026-12-22，功能补齐第三批）

- **MOBI / AZW3 点击阅读自动转 EPUB**（`public/library.js`）：统一阅读入口 `openBookForReading()`：可直接阅读格式立即打开；MOBI/AZW3 先查询 `/api/conversions` 是否已有完成的 EPUB 结果（同 `sourceLibraryId` 且有 `resultLibraryId`）直接复用，否则调用 `POST /api/conversions/start`（`format: 'EPUB'`、UUID `requestId`）并每 800ms 轮询 `GET /api/conversions?job=` 直到完成/失败，完成后刷新书库并打开 `resultLibraryId`；转换中在书库提示条显示「排队中 / 转换中」，同一本书重复点击不会重复提交，失败或缺少转换组件（例如未带 `.local` 运行时）时显示服务端原因并提示可在详情用「转换…」重试或打开原文件使用其他阅读器；转换结果沿用现有转换流程入库为 EPUB 版本。书库卡片、详情与菜单中此类书籍的阅读按钮显示「转换后阅读」。演示模式或真实环境缺少 Kindle 运行时都会得到明确提示。
- **书库自动入库（监视文件夹）**（`src/library-watch.js`、`src/library-import.js` 复用、`public/library-watch.js`、`public/index.html`、`src/server.js`）：`dataDir/library-watch.json` 保存最多 10 个监视目录；添加目录（本机绝对路径，`copy` 复制到书库目录 / `link` 关联原文件）后立即扫描并每 6 秒轮询，递归最多 4 层子目录、每次最多 2000 个支持格式文件（EPUB/PDF/MOBI/AZW3/TXT/DJVU/FB2，跳过隐藏项与 `.part` 等无关文件），按相对路径 + 大小 + mtime 指纹判断变化；发现变化复用现有 `createLibraryImporter`（重复内容自动跳过，复制模式落到「本地导入」目录，关联模式保留 `link` 标记）；正在手动导入时跳过本轮稍后重试；目录缺失记录错误不影响其它目录；移除目录后停止扫描。接口 `GET /api/library/watch`、`POST /api/library/watch`（`action: add | remove | scan`）；SSE `library-watch` 推送扫描结果，导入完成沿用 `library` 事件刷新书库与徽标。桌面端新增 `desktopLibrary.chooseWatchDirectory()`（`desktop/preload.cjs` + `desktop/main.js` 的 `desktop-library:choose-watch-directory`，仅可信主窗口调用），浏览器预览 fallback 在设置页手动填写绝对路径。设置 → 诊断与本地数据新增「书库自动入库」卡片：入库方式选择、添加/立即扫描、目录列表（路径、模式、上次扫描时间、新增/跳过/失败计数与错误）、移除；演示模式显示不可用说明并禁用操作。
- **测试**：新增 `test/library-watch.test.js`（非演示服务集成：参数校验、添加后自动扫描导入含子目录的两本新书并复制到「本地导入」、忽略 `.part`、二次扫描全部计为重复、写入新文件后轮询自动入库、link 模式保留关联标记、移除目录后不再入库）；新增 `scripts/check-auto-convert.mjs`（`npm run test:auto-convert`，无头浏览器 + 路由模拟覆盖「详情显示转换后阅读 → 转换完成自动打开阅读器」「缺少转换组件时的失败提示与不打开阅读器」以及自动入库卡片在演示模式的说明与真实服务的添加/自动入库/移除交互）；`npm run check` 纳入 `src/library-watch.js`、`public/library-watch.js` 与新增检查脚本。

## 书库阅读分类与收藏（2026-12-22，功能补齐第四批）

- **三种阅读分类**：每本书归入「未读 / 阅读中 / 已读」之一。`src/reader-state.js` 的 `READING_STATUSES` 改为 `unread | reading | done`，旧版 `want`（想读）在载入与保存时自动并入 `unread`；没有手动标记且没有进度的书在摘要里默认视为「未读」，旧记录有进度且无状态时仍迁移为「阅读中」。打开阅读器时仅对尚未分类的书自动置为「阅读中」，手动标记的未读 / 阅读中 / 已读不会被打开动作覆盖。`summary()` 增加 `favorite`，`save()` 支持只更新 `favorite`，`mergeBooks()` / `canonical()` / `countsOf()` 纳入收藏及 `favoriteUpdatedAt`（同步时按更新时间取较新状态，同时间优先已收藏），收藏与阅读数据一并走现有 WebDAV 同步。
- **分类筛选与手动打标签**：书库查询 `src/library-query.js` 支持 `reading=unread|reading|done`（兼容 `want`）与 `favorite=1`，`/api/library` 与 `/api/library/selection` 均传入阅读摘要，因此多选「全选结果」也受当前分类/收藏筛选约束。书库搜索表单下方新增快捷筛选条「全部 / 未读 / 阅读中 / 已读 / 收藏」，默认「全部」显示所有书籍；筛选面板移除旧的「阅读状态」下拉，收藏与分类集中在快捷条。详情对话框改为一键切换三种分类（不再提供清除），「更多操作」菜单新增「收藏 / 取消收藏」与「标为未读 / 阅读中 / 已读」，卡片/详情操作后立即刷新徽标与筛选结果。
- **收藏功能**：卡片（封面 / 网格 / 列表）与详情均提供星标收藏按钮（`aria-pressed` 表示是否已收藏），封面与网格卡片上的星标位于封面右下角，不遮挡分类徽标与更多菜单；快捷筛选条的「收藏」只显示已收藏书籍。封面卡片徽标仅显示分类名（「未读 / 阅读中 / 已读」），网格与列表及详情仍显示「阅读中 xx%」进度；空态也识别收藏筛选。
- **书桌摘要**：搜索页「继续阅读」卡片状态文案同步为「未读 / 阅读中 / 已读」，点击继续阅读逻辑不变。
- **测试**：`test/reader.test.js` 覆盖默认未读、旧版想读迁移、手动未读在阅读后保持、三种状态切换、收藏保存/关闭/合并（含取消收藏取较新时间）；`test/reader-sync.test.js` 增加收藏随 WebDAV 同步断言；`scripts/check-reader.mjs` 覆盖默认全部、详情手动标未读与收藏、未读/阅读中/已读/收藏快捷检索、更多菜单标为已读/阅读中、收藏持久化与继续阅读卡片文案。`npm test` 466 项（465 通过 / 1 跳过）、`npm run check`、`npm run test:reader`、`npm run test:auto-convert`、`npm run test:settings` 通过。

## 阅星瞳（Xteink X4 / X3 原厂固件）局域网传书（2026-12-22，功能补齐第五批）

- **传输方案**：阅星瞳原厂固件的「电脑传书」在设备本地提供 HTTP 接口（设备与电脑处于同一 Wi-Fi 时）：`GET /status`（设备状态 JSON）、`GET /Read_staNameIp`（设备名与 IP）、`GET /Read_info`（较老固件的版本/ID 文本）、`GET /list?dir=/目录/`（目录列表 JSON）、`POST /edit`（`multipart/form-data`，字段名 `data`，`filename` 为设备上的绝对路径如 `/Books/书名.epub`）。`http://e-paper.local` 为原厂默认 mDNS 域名，设备页面也会显示实际 IP；设备热点直连地址为 `192.168.3.3`。原厂固件上传成功响应不能完全相信：若目标目录不存在或写入失败，仍可能返回 2xx，因此发送后必须重新 `GET /list` 确认文件名与大小已落盘。较早固件可能缺少 `/status`，适配器回退到 `/Read_info` 识别设备；旧版 Calibre 插件曾提到需先访问 `bofi.xteink.com` 解锁，但当前官方电脑传书页与新版固件直接访问设备 API，本实现不访问外部站点，若旧固件无响应会提示检查设备模式/固件。
- **适配器**（`src/transfer-xteink.js`）：`normalizeXteinkTarget()` 只接受 `http://` 的私有 IPv4 / IPv6 ULA 或 `e-paper.local`（可带端口），拒绝公网、凭据、路径、查询、片段与 0 端口；`dir` 可选（默认 `/`，可填 `/Books`，自动规范为以 `/` 结尾并拒绝 `..`、反斜杠与控制字符）。`test()` 探测 `/status` 与 `/Read_staNameIp`（失败回退 `/Read_info`），返回「已连接阅星瞳（设备名/固件版本）」。`send()` 仅接受 EPUB / TXT；发送前检查目标目录存在；TXT 若为 UTF-16 / GB18030 等非 UTF-8 编码先用 `decodeText()` 转成 UTF-8（≤32 MB），EPUB 流式上传不整本读入内存；上传使用随机边界 multipart，流式发送并校验本地大小；HTTP 4xx/5xx 明确报拒绝，连接中断或 2xx 后列表找不到文件/大小不一致时返回「待确认」而不是已送达；确认落盘后返回「已传到阅星瞳，请在设备的『文件夹』中查看」。不跟随重定向、不使用系统代理、不扫描局域网。
- **传书入口与设置**：`src/transfers.js` 新增 `xteink` 目标（`阅星瞳`，支持 `EPUB`、`TXT`，手动兜底链接为 `http://bofi.xteink.cn/index.html`），保存设置走 `normalizeXteinkTarget`，重复判断按 `url + dir` 区分设备/目录；`public/index.html` 的「设置 → 传书」新增「阅星瞳 · 局域网传书」卡片（设备地址、可选目标目录、保存/测试/清除），方式计数更新为 4 种；`public/transfer.js` 增加目标说明与手动入口（已配置时直接打开设备地址）。演示模式仍为模拟传书。
- **测试**：新增 `test/transfer-xteink.test.js`（地址/目录校验；模拟设备覆盖 `/status`、`/Read_staNameIp`、`/list`、`/edit`，验证 EPUB 原样上传到 `/Books/`、GB18030 TXT 自动转 UTF-8、200 但未写入返回待确认、拒绝上传报错、目标目录不存在不上传、PDF 拒绝、老固件 `/Read_info` 回退）；`test/transfers.test.js` 更新目标数量为 4 并覆盖阅星瞳设置保存/校验/清除；`scripts/check-modules.mjs` 同步目标清单。真实阅星瞳设备发送因本机没有设备，未做硬件实测。

## 传书拆为独立视图（2026-12-22）

- 左侧「工具」分组新增「传书」入口（`data-view="transfer"`，位于「设置」上方），顶栏标题与页面标题为「传书」；原设置中心的传书分区与侧栏项移除，设置中心不再包含传书配置。
- 传书页复用原设置中心的传书卡片样式（`public/settings.css` 的 `#view-settings` 选择器扩展为 `:is(#view-settings, #view-transfer)`），包含 4 个传书目标配置与最近传书记录；页头新增「去我的书库选书」按钮。传书弹窗里的「打开传书设置」改为跳转独立传书页并展开对应目标面板。
- `public/transfer.js` 改为监听 `#view-transfer` 显隐刷新设置；`scripts/check-settings.mjs`、`check-desktop.mjs`、`capture-readme-screenshots.mjs` 同步更新入口与设置分区断言。

## 我的书库导入书籍：文件夹 / 选择书籍 / 路径导入与监视标记（2026-12-22）

- **入口**：`public/app.js` 不再仅在桌面桥可用时显示「＋ 导入」，真实模式（含浏览器预览）都显示；演示模式保持隐藏。
- **导入对话框**（`public/index.html`、`public/library-tools.js`）：保留复制/关联模式和桌面原生「选择文件… / 选择文件夹… / 从 WebDAV 导入」；新增浏览器回退与路径导入：
  - 浏览器/预览环境点击「选择文件…」使用隐藏 `<input type="file" multiple>`，点击「选择文件夹…」使用 `<input webkitdirectory multiple>`，筛选 EPUB/PDF/TXT/FB2/MOBI/AZW3/DJVU 后逐个上传（最多 500 个）并显示上传进度。
  - 新增「或填写本机文件夹 / 书籍路径」输入框与「导入此路径」按钮，可配合复制/关联模式；勾选「同时标记为监视目录（新书自动加入书库）」会在导入完成后调用现有 `libraryWatch.add` 把该文件夹加入自动入库列表。
  - 进度通过 SSE `library-import` 转发为 `library-import:progress`；导入期间关闭按钮变为「停止导入」，网页流程可中止上传并调用 `/api/library/import-cancel`。
- **服务端**：
  - `src/library-upload-import.js`：按 UUID 批次把浏览器上传文件暂存到 `dataDir/import-uploads/<batch>/`，校验批次格式、相对路径（拒绝 `..`、隐藏文件、非法字符、非支持格式，支持子目录相对路径）、单文件上限 2 GB、空文件；提交时复用 `createLibraryImporter` 以复制模式导入并在 finally 清理批次目录；支持 `discard` 清理与关闭清理。
  - 路由：`POST /api/library/import-upload?batch=&name=`（`application/octet-stream` 流式写入）、`POST /api/library/import-commit`、`POST /api/library/import-cancel`、`POST /api/library/import-discard`、`POST /api/library/import-paths`（绝对路径数组、copy/link 模式、可选 `watch` 标记监视目录并返回 `watch`/`watchError`）。上传路由在通用 JSON body 解析之前处理并校验 `X-Local-Client`；演示模式拒绝导入。
- **测试**：新增 `test/library-import-web.test.js`（上传暂存/提交、不支持格式/非法批次/路径穿越拒绝、link 提交拒绝、临时目录清理、路径导入 link 模式 + 监视目录标记、重复跳过、非法路径 400）；新增 `scripts/check-library-import-web.mjs`（`npm run test:library-import-web`，无头浏览器验证网页版导入按钮、路径导入含监视标记、文件上传导入）；`npm run check` 纳入 `src/library-upload-import.js`。桌面端 `scripts/check-library-import.mjs` 回归通过。

## 设置 → 本地文件与会话：下载位置可编辑、移除浏览器配置目录显示（2026-12-22）

- `public/index.html` 中「本地文件与会话」的「下载位置」由只读文本改为可编辑输入框，新增「保存」按钮与桌面端「选择目录」按钮；移除原「会话存储」行（Chrome `browser-profile-chrome` / Edge `browser-profile` 原始配置目录名不再显示）。
- `public/app.js` 新增 `setDownloadDirectoryFields()` 同步两处下载目录输入（「下载」分区的根目录与「本地文件与会话」的下载位置），保存后通过 `/api/settings` 持久化并刷新；输入中的未保存内容不会被状态轮询覆盖，空值与服务端路径校验错误以内联字段提示呈现。
- `scripts/check-settings.mjs` 增加断言：会话存储/浏览器配置目录不再出现，下载位置可保存并同步到下载设置，空值给出内联错误；`scripts/capture-readme-screenshots.mjs` 适配新的输入框并继续隐藏真实路径。

## 功能补齐 P0（2026-12-22）：书库资产化、阅读数据闭环与文本锚点

- **标签 / 自定义书架 / 批量打标**（`src/reader-state.js`、`src/library-query.js`、`src/server.js`、`public/library.js`、`public/library-tools.js`）：
  - 每本书新增 `tags`（最多 30 个、每个 ≤30 字）与 `tagsUpdatedAt`，通过 `POST /api/reader/state` 或新的 `POST /api/library/tags`（`ids` + `tags` 替换 / `add` / `remove`，一次最多 200 本）批量增删改；标签随 `.booknest-reading.json` 走现有 WebDAV 阅读数据同步，合并按 `tagsUpdatedAt` 取较新（较新的空数组可清空）。
  - 书库查询支持 `tag` 精确筛选，`/api/library` 返回全部标签分面；详情显示标签芯片并可点击按标签筛选；详情「编辑标签」与多选工具栏「标签…」共用标签对话框（单本预填保存、批量添加/移除）。
- **智能书架**（`src/library-shelves.js`）：`dataDir/library-shelves.json` 保存最多 30 个命名筛选条件（搜索词、格式、来源、语言、作者、系列、标签、阅读分类、收藏、排序等）；`GET /api/library/shelves` 与 `POST /api/library/shelves`（`save` / `remove`）；书库快捷筛选条新增「智能书架」下拉、「保存当前筛选」与「删除书架」，选择后恢复全部筛选条件。智能书架目前保存在本机，暂未纳入 WebDAV 同步。
- **元数据编辑与作者/系列浏览**（`src/epub-cover.js`、`src/library-metadata.js`、`src/local-library.js`、`src/library-query.js`、`public/library.js`）：
  - EPUB 元数据提取新增 `calibre:series` / `belongs-to-collection`、`calibre:series_index` / `group-position` 与 `dc:description`；FB2 提取 `<sequence>` 与 `<annotation>`；TXT 支持 `系列`、`系列序号`、`简介` 头字段。
  - `local-library` 新增 `updateMetadata(id, fields)` 与 `refreshMetadata(id)`，可编辑书名、作者、系列、系列序号、出版社、年份、语言、ISBN、简介（书名不能为空）；`POST /api/library/metadata` 支持保存与 `refresh: true` 从文件重新读取。
  - 书库详情新增「编辑信息」对话框与「从文件重新读取」；作者、系列以可点击按钮显示，点击即按该作者/系列筛选；筛选面板新增「作者」「系列」下拉，排序新增「系列」，搜索范围覆盖系列与简介。
- **笔记/划线导出与全局笔记页**（`src/reader-export.js`、`src/server.js`、`public/reader.js`、`public/notes.js`、`public/index.html`）：
  - 阅读器「书签与笔记」面板的笔记页签新增导出格式（Markdown / CSV / JSON）与「导出笔记」按钮；`GET /api/reader/export?bookId=&format=` 导出当前书的划线/想法与书签，`scope=all` 导出全部书籍。
  - 侧栏「资产」新增「笔记」视图（`#view-notes`）：汇总所有书籍的划线/想法，支持关键词搜索、按颜色/书籍筛选、按最近更新/最早/书名排序、复制引用、打开原文（直接定位到对应章节与笔记高亮位置）以及导出全部。笔记新增 `chapterTitle` 字段并随阅读数据同步。
- **阅读位置文本锚点**（`src/reader-state.js`、`public/reader.js`）：
  - 进度与书签新增 `offset`（章节内字符偏移）与 `anchor`（引用片段，48 字内），保留 `ratio` 兼容旧数据；恢复时优先按文本偏移、其次引用片段、最后比例定位。改变字号/行距/窗口宽度或重开阅读器时尽量停留在同一段文字，而不是同一页码；书签跳转同样按锚点定位。
  - 服务端校验偏移范围并限制引用长度；WebDAV 合并保留锚点字段；旧客户端只写 `chapter/ratio/percent` 时不会错误沿用跨章节的旧锚点。
- **测试**：`test/reader.test.js` 新增标签批量增删改/合并与文本锚点用例；`test/reader-export.test.js` 覆盖 Markdown/CSV/JSON 导出；`test/library-shelves.test.js` 覆盖智能书架持久化与校验；`test/local-library.test.js` 覆盖元数据编辑、作者/系列筛选与从文件重读；`test/reader-sync.test.js` 增加标签同步断言；新增 `scripts/check-p0.mjs`（`npm run test:p0`）无头浏览器覆盖标签/批量打标/标签筛选、智能书架保存/应用/删除、元数据编辑与作者/系列筛选、阅读器导出、全局笔记页筛选/搜索/跳回原文、文本锚点跨窗口恢复。`npm run check` 纳入新文件；`npm test` 476 项（475 通过 / 1 跳过）、`check-p0`、`check-reader`、`check-settings`、`check-ux`、`check-auto-convert`、`check-library-import-web`、`check-booklists` 均通过。

- **语音朗读 / 自动翻页 / 定时关闭**（2026-12-22，`public/tts.js`、`public/reader.js`、`public/index.html`、`public/reader.css`、`public/icons.svg`）：
  - 阅读器工具栏新增「朗读」按钮与朗读面板：开始 / 暂停 / 继续 / 停止，语音选择（优先列出中文语音，选择结果记忆在 `localStorage['booknest.reader.tts']`），语速 0.75×–2×，定时关闭 15 / 30 / 60 分钟（面板显示倒计时，到时自动停止并提示）。
  - 基于 Web Speech API：按当前页起始位置提取本章剩余文本，切成 ≤150 字的句子片段逐段朗读（`splitSpeechText`）；朗读到下一页文字时自动翻页，章末自动进入下一章，全书末尾自动停止；用户手动翻页 / 目录跳转时从新位置继续朗读；关闭阅读器或退出浮窗时停止朗读。
  - 不支持语音合成的环境会给出提示，不阻塞阅读；PDF 保持原版式，朗读按钮禁用。
- **划词翻译 / 词典**（2026-12-22，`src/translate.js`、`src/ai-settings.js`、`src/server.js`、`public/reader.js`、`public/reader.css`）：
  - 选区工具条新增「翻译」：单个英文单词进入词典模式（标题「词典释义」），句子 / 中文进入翻译模式；底部弹出卡片显示原文、音标、译文、词性释义（最多 8 条）与来源，支持复制译文、失败重试、Esc / 关闭按钮收起；翻页时自动收起。
  - 服务端 `POST /api/translate`（`{ text, mode }`，最多 1000 字）优先使用「设置 → AI 配置」中已保存的服务（`aiSettings.chat`，Key 只在服务端使用），未配置或失败时回退到公开词典接口（有道 `dict.youdao.com/jsonapi` → MyMemory），全部失败返回明确错误；结果仅在内存缓存最近 200 条，不落盘、不记录查询历史。
- **阅读统计**（2026-12-22，`src/reading-stats.js`、`public/stats.js`、`public/reader.js`、`public/index.html`、`public/style.css`）：
  - 服务端 `dataDir/reading-stats.json` 按本地日期累计阅读秒数与翻页数，并记录每本书的贡献，保留最近 400 天；`POST /api/reader/stats` 上报（单次裁剪到 3600 秒 / 500 页），`GET /api/reader/stats?days=7|30|90` 返回今日 / 近 7 天 / 近 30 天 / 累计、连续阅读天数（每天满 1 分钟计入，当天尚未阅读时从昨天起算）、每日序列与书籍排行（用书库信息补全书名与作者）。
  - 阅读器每 10 秒检查一次活跃状态（页面可见且 2 分钟内有操作才计入），翻页时计数；每累计 30 秒或 5 页批量上报，关闭阅读器 / 页面隐藏时用 `keepalive` 补报，统计失败不影响阅读。
  - 书库标题栏与「笔记与划线」页新增「阅读统计」按钮，打开统计对话框：四张概览卡片（今日 / 近 7 天 / 累计 / 连续阅读）、近 7 / 30 / 90 天每日时长柱状图（今日高亮、悬停显示日期/时长/页数）、阅读时长排行（点击书籍直接打开阅读器）。
- **测试**：新增 `test/reader-tts.test.js`（朗读切分、语速裁剪、语音选择、倒计时格式化）、`test/translate.test.js`（方向识别、有道 / MyMemory 解析、AI 优先与降级、缓存与校验）、`test/reading-stats.test.js`（按日累计、持久化、连续天数、异常数据容错）；新增 `scripts/check-reader-plus.mjs`（`npm run test:reader-plus`，无头浏览器 + 模拟语音合成 + 拦截翻译接口，覆盖朗读自动翻页 / 暂停继续 / 语速 / 定时 / 停止、词典与句子翻译 / 复制 / 失败重试、统计上报 / 对话框 / 范围切换 / 书籍排行 / 双入口）。`npm run check` 纳入新文件；`npm test` 492 项（491 通过 / 1 跳过），`test:reader`、`test:reader-plus`、`test:p0`、`test:settings` 均通过。语音朗读使用浏览器 / Electron 的 Web Speech API，真实中文语音取决于操作系统已安装的语音包。

- **备份与恢复 + 诊断包**（2026-12-22，`src/backup.js`、`src/server.js`、`public/backup.js`、`public/index.html`、`src/reader-state.js`、`src/reading-stats.js`、`src/library-shelves.js`、`src/library-watch.js`、`src/local-library.js`）：
  - `GET /api/backup/export` 导出 zip（`manifest.json` 含格式版本、应用版本、摘要计数、文件 sha256 与排除说明；`data/reader-state.json`、`reading-stats.json`、`library-shelves.json`、`library-watch.json`、`local-library.json`），明确不包含账号、Cookie、浏览器配置、AI / WebDAV / 传书 / MCP 凭据、日志、封面缓存与电子书文件。
  - `POST /api/backup/restore?mode=merge|replace` 流式接收 zip（≤50 MB，逐条校验大小与 sha256），合并模式复用各存储的合并逻辑（阅读进度/书签/笔记按较新版本或并集、统计逐日逐书取较大值不翻倍、书架同名更新/追加、监视目录按路径去重、书库索引按 id 与转换任务去重），覆盖模式整体替换；恢复立即写入内存与磁盘并广播书库刷新。为各存储新增 `readerStore.importState`、`readingStats.exportData/importData`、`libraryShelves.importShelves`、`libraryWatch.importFolders`、`library.exportIndex/importIndex`。
  - `GET /api/diagnostics/export` 导出诊断 zip：`environment.json`（平台、Node 版本、应用版本、时区等）、`status.json`（脱敏设置、书库/阅读/队列/WebDAV/AI/MCP/转换可用性）、`diagnostics-report.txt`（复用现有脱敏诊断报告）、`logs/runtime.jsonl`（最近 256 KB）。
  - 设置 → 诊断与本地数据新增「备份与恢复」卡片：导出备份、合并恢复…、覆盖恢复…（文件选择 + 确认对话框，覆盖为危险操作样式）、导出诊断包与结果摘要/错误提示。
- **AI 读书助手**（2026-12-22，`src/reading-assistant.js`、`src/server.js`、`public/reader.js`、`public/index.html`、`public/reader.css`）：
  - `POST /api/reader/assistant`（`{ bookId, chapter, action: 'summary'|'explain'|'ask', question, text, excerpt, history }`）读取当前书与章节正文（最多 8000 字）、当前页摘录与最近 8 轮历史，通过已配置的 AI 服务（`aiSettings.chat`）生成回答；校验问题 ≤500 字、选中文字 ≤1200 字，PDF 与 CBZ 漫画给出明确提示；按书籍路径/大小/修改时间缓存解析结果（最多 3 本），不保存对话。
  - 阅读器工具栏新增「助手」按钮与右侧面板：总结本章、解释本页、清空对话、输入框（Enter 发送 / Shift+Enter 换行）与消息气泡（用户/助手/错误/思考中）；选区工具条新增「问 AI」，选中文字后直接打开面板请求解释；未配置 AI 时显示配置提示、禁用发送并提供「去设置 AI 配置」入口（关闭阅读器并跳转设置 AI 分区）。
- **书库全文检索**（2026-12-22，`src/fulltext.js`、`src/local-library.js`、`src/server.js`、`public/library-fulltext.js`、`public/index.html`、`public/style.css`、`public/reader.js`、`public/library.js`）：
  - 按需解析 EPUB / TXT / FB2 正文并缓存到 `dataDir/fulltext/<bookId>.json`（含源文件路径/大小/修改时间戳，变化时自动重建），内存与磁盘双层缓存；`GET /api/library/fulltext?q=&limit=` 返回命中片段（前后各 42 字、章节、偏移）与按书汇总，单本最多 4 处、整体默认 60 处，并发 2 路解析；查询词不落盘。
  - 书库搜索栏新增「搜索全文」开关：输入关键词（防抖 320 ms）或提交后显示全文结果面板（命中总数/已检索本数、书名 + 章节 + 高亮片段），无结果时提示 PDF 暂不支持全文检索；点击命中通过 `booknest:open-reader` 的 `location` 直接打开阅读器并定位到对应章节与文本偏移（`openReader` 新增 `pendingLocation`，同书跳转即时生效）。
- **CBZ 漫画阅读**（2026-12-22，`src/reader-content.js`、`src/local-library.js`、`src/server.js`、`public/library.js`、`public/reader.js`、`public/reader.css`）：
  - 书库格式新增 CBZ（导入、格式校验、格式筛选与可读判断）；`readBookForReader` 将 CBZ 中 JPG / PNG / GIF / WebP / BMP / AVIF 按自然顺序排成页面章节（每页一个章节、最多 1500 页），页面图片由 `GET /api/library/comic/<id>/<index>` 按需读取并带缓存头；阅读器复用横向翻页、点击区域翻页、目录（第 N 页）与书签。
  - 漫画书籍禁用语音朗读与 AI 读书助手并给出说明；CBR 因缺少 RAR 解析依赖暂不支持。
- **OPDS 目录**（2026-12-22，`src/opds.js`、`src/server.js`、`public/opds.js`、`public/index.html`）：
  - 设置 → 诊断与本地数据新增「OPDS 目录」卡片：默认关闭，启用时生成 36 位十六进制口令，可复制 `http://127.0.0.1:3210/opds?token=<口令>`、重置口令（旧地址立即失效）与停用；配置保存在 `dataDir/opds.json`。
  - `GET /opds` 导航源（全部书籍 / 最近添加 / 按作者 / 按系列 + OpenSearch 搜索链接），`/opds/all`、`/opds/search` 书籍源（标题、作者、语言、格式/系列分类、封面与 `opds-spec.org/acquisition/open-access` 下载链接、分页 next/previous），`/opds/authors`、`/opds/series` 分面导航；支持 `?token=`、HTTP Basic（任意用户名 + 口令）与 Bearer 认证，未启用返回 404、未授权返回 401。
  - 仅监听 127.0.0.1（沿用现有本机服务绑定），跨设备访问需自行通过反向代理暴露。
- **测试**：新增 `test/backup.test.js`、`test/reading-assistant.test.js`、`test/fulltext.test.js`、`test/cbz.test.js`、`test/opds.test.js` 与 UI 回归 `scripts/check-backup.mjs`（`npm run test:backup`）、`scripts/check-fulltext.mjs`（`npm run test:fulltext`）、`scripts/check-cbz.mjs`（`npm run test:cbz`）、`scripts/check-opds.mjs`（`npm run test:opds`）；`scripts/check-reader-plus.mjs` 扩展覆盖 AI 读书助手（总结/连续提问带历史/失败提示/清空/选中文字问 AI/未配置提示与跳转）。`npm run check` 纳入全部新文件；`npm test` 511 项（510 通过 / 1 跳过），`test:backup`、`test:fulltext`、`test:cbz`、`test:opds`、`test:reader-plus`、`test:reader`、`test:p0`、`test:settings` 通过。未推进：CBR（缺 RAR 解析依赖）、Calibre 无线设备连接、KOSync 同步服务。

- **下载失败原因、自动重试与额度保护**（2026-12-22，`src/electron-transfer.js`、`desktop/site-engine.js`、`src/queue.js`、`public/app.js`、`public/style.css`）：
  - 内置 Chromium 下载抽为可测试模块 `src/electron-transfer.js`：修复 30 秒启动计时器在 `will-download` 开始后未清除、导致约 30 秒以上的大文件传输中途被误判「下载等待超时」的问题（该问题还会留下后台下载继续写盘）。现在下载开始后只保留 90 秒停滞计时（收到新字节即重置），中断或停滞时先调用 `DownloadItem.resume()` 续传同一文件（最多 3 次，退避 1/3/6 秒，不重新打开书籍页面或重新获取下载链接，避免重复占用每日下载额度）；失败、取消或超时会取消下载项并清理临时文件，避免后台残留传输。
  - 自动重试：内置引擎启动超时（`DOWNLOAD_START_TIMEOUT`）、未找到可用下载链接、书籍详情 5xx 等「开始传输前」的可重试错误由队列按 5/15/30 秒退避自动重试；一旦文件已开始传输（`transferStarted` 或已收到字节），队列不再自动重新获取下载链接，失败信息会说明「为避免重复占用每日下载额度，未自动重新获取下载链接；可稍后手动重试」。每日额度/请求限制仍触发自动暂停，不会通过重试消耗额度。
  - 失败原因展示：新失败任务会弹出带书名与原因的错误提示（首次载入已有失败记录时不刷屏）；折叠的书单摘要直接显示「失败原因：…」；书单提醒卡片显示首个失败任务原因；队列行与书单行失败状态使用警示色并显示「阶段 · 原因」。
  - 测试：新增 `test/electron-transfer.test.js`（8 项：长传输不被启动超时误判、启动超时分类、额度优先、中断续传不重新请求链接、续传耗尽清理临时文件、停滞续传、`updated(interrupted)` 续传、HTML 响应/不可点击/取消）；`test/queue.test.js` 增加启动超时自动重试、传输开始后不自动重试与额度提示、开始前失败仍自动重试 3 项；`scripts/check-queue-controls.mjs` 扩展覆盖书单摘要、提醒卡片与新失败提示展示原因。`npm test` 522 项（521 通过 / 1 跳过）。未在真实站点做大文件重新下载验证（避免消耗当日额度）。

## 书库网格卡片对齐与一致性（2026-12-22）

- **问题**：网格布局卡片此前把阅读徽标、收藏按钮、格式标签依次自动排版成多行，导致每张卡片多出一枚与封面右下角重复的收藏星标；书名为 2 行 / 1 行或按钮文案为「阅读 / 继续阅读」时，徽标与操作按钮上下错位、按钮换行不一致（有的 2 行、有的 3 行），卡片显得高低不齐。
- **卡片结构**（`public/library.js` 的 `gridCard()`）：改为固定的四个网格区域——封面、书名/作者、元信息行（阅读徽标 + 格式标签）、操作区；移除网格卡片上重复的独立收藏按钮（保留封面右下角星标）；每张网格卡片始终渲染 `.library-actions` 容器（无可用操作时也保留占位），使底部对齐不因缺少按钮而错位。
- **样式**（`public/style.css`）：`.library-grid-card` 使用 `grid-template-areas: "cover" "book" "meta" "actions"` 与 `auto minmax(0,1fr) auto auto` 行轨，元信息与操作区固定在卡片底部，同一行卡片无论标题行数或作者有无都保持同一基线；`.library-meta` 把阅读徽标与格式标签放在同一行两端对齐，徽标过长时截断而不换行；`.library-actions` 改为两列等宽网格——主按钮（阅读 / 继续阅读 / 转换后阅读，或有 `read` 动作时）独占整行，次级按钮（保存副本、发送到… / 打开文件）等宽两列，操作区设 `min-height` 保证不同操作数量的卡片高度一致；窄屏（≤640px）收紧徽标 / 标签 / 按钮字号与间距，保证「阅读中 100%」和按钮文案完整显示；多选模式隐藏元信息徽标与操作区，退出后恢复。
- **测试**：新增 `scripts/check-library-cards.mjs`（`npm run test:library-cards`）用路由模拟 5 张差异卡片（双行长书名、无作者、阅读中 100%、已读、文件缺失），在桌面与 390px 窄屏下断言：每张卡片只有一枚收藏按钮、卡片尺寸一致、徽标行与操作区顶端对齐、徽标与格式标签垂直居中且不重叠/不截断、主按钮占满整行且次级按钮等宽两列并填满、按钮文案不截断、不可用书籍保留统一占位、多选模式隐藏并恢复。`npm run check` 纳入新脚本；`test:p0`、`test:reader`、`test:ux`、`test:settings` 通过。

## 阅读器排版修正、脚注浮框与侧栏 AI 状态点（2026-12-22）

- **行距设置真正作用于正文段落**：`public/style.css` 的全局 `p { line-height: 1.8 }` 覆盖了阅读器继承的行距，导致点击「紧凑 / 标准 / 宽松」只改变外层变量与页高、正文段落始终固定 1.8。`public/reader.css` 的 `.reader-content p` 现在显式使用 `line-height: var(--reader-line-height)`，段落随行距设置重排。
- **首行缩进 2 / 4 字符开关**：阅读设置面板（`public/index.html`）新增「首行缩进」分组：关闭 / 2 字符 / 4 字符（按钮组互斥、`aria-pressed`）；`public/reader.js` 的 `READER_DEFAULTS` / `clampSettings` / `applySettings` 新增 `textIndent`（0/2/4），在 `#reader` 上写入 `--reader-text-indent: N em`，`reader.css` 的 `.reader-content p` 应用 `text-indent`；设置随现有阅读数据按书保存、重开恢复并参与 WebDAV 同步。`src/reader-state.js` 的 `READER_DEFAULTS` 与 `sanitizeReaderSettings` 同步校验（仅接受 0/2/4，非法值沿用此前有效值）。
- **脚注 / 尾注原地浮框**（`public/reader.js`、`public/reader.css`、`public/index.html`）：正文内的注释引用链接（如 `(17)` / 上标数字，`href="#..."` 指向同章或其它章节的注释目标）点击后不再跳转到章末，而是在引用位置附近弹出注释浮框（`#reader-footnote`，标题如「注释 (17)」，正文为去掉序号锚点与回链箭头后的注释内容）；浮框自动定位在引用上方/下方并限制在视口内，带指向引用的小箭头，长注释在框内滚动。点击别处、按 Esc、点关闭按钮或翻页/重排/切换面板时自动收起；关闭按钮收起后焦点归还引用链接；点击备注区的回链序号仍按原锚点跳回正文引用。检测逻辑在客户端按链接标记/上标 + 目标块以同序号开头或具注释容器/语义判断，兼容无 `epub:type="noteref"` 的 Calibre 等生成书籍，并支持跨章节注释目标查找。
- **侧栏 AI 快速入口常驻红点移除**：`public/settings.css` 删除 `#ai-quick-entry[data-configured="true"]::after` 圆点规则，`public/app.js` 不再给该按钮写入 `data-configured`；该点原本只是「AI 已配置」的静态标记，容易让用户误以为有待处理提醒。
- **测试**：`test/reader.test.js` 扩展首行缩进保存、默认值、非法值沿用与重载恢复；`test/reader-sync.test.js` 断言 `textIndent` 随 WebDAV 同步；`scripts/check-reader.mjs` 新增正文段落行距（20px × 2.1 = 42px）、2/4 字符缩进（40px/80px）及重开恢复，以及脚注引用原地浮框（位置不变、标题/正文、视口内贴近引用、Esc、点击别处不翻页、关闭按钮归还焦点、翻页自动收起）；`scripts/check-settings.mjs` 断言 AI 快速入口不再生成状态圆点。`npm test` 522 项（521 通过 / 1 跳过）、`npm run check`、`test:reader`、`test:settings` 通过。

## 批次 1：UX P2 收口、无障碍、视觉基线与实测验收（2026-12-22）

- **P2-1 移动端书桌摘要**：`#view-search` 顶部新增 `#desk-summary-toggle` 折叠条（≤640px 显示，含队列/额度/书库/在读的摘要文本，高约 40px）；默认折叠 `.desk-summary`，点击展开 2 列 4 芯片明细，展开状态存 `localStorage['booknest.deskSummaryExpanded']` 跨刷新保留；≥641px 保持原四列摘要布局。搜索输入框在 390×844 下上移到首屏靠上位置。
- **P2-2 toast 避让与反馈规范**：`public/shell.css` 在 ≥1360px 时将 `#toast` 居中于侧栏与右栏之间的内容区并扣除右栏宽度，`bottom` 保留安全区；`docs/DESIGN_SPEC.md` §6.3/§7.3 新增语义 token（`--radius-*`/`--space-1..6`/`--text-2xs..xl`/`--shadow-1/2`）与反馈层级规范（短反馈 toast / 持续状态 notice / 选择确认 dialog / 字段错误 `.field-error` / 忙态文字 / 设置 dirty 规则）。
- **P2-3 设置表单 dirty 与保存反馈**：`public/app.js` 新增 `guardFormDirty()` 等通用助手（`#settings-form`、`#account-form`、`#download-settings-form`、`#quota-recovery-form`）：未修改时提交按钮 disabled；修改后显示「有未保存更改」并持久保留草稿（切换分区/视图不丢）；保存成功后按钮回到 disabled 并短暂显示「已保存」（1.6s）；诊断页下载目录保存按钮同样初始禁用、修改后启用。
- **P2-4 搜索空输入内联提示**：搜索框下新增 `#search-query-error`（`role="alert"`），空提交时 `#query` 设 `aria-invalid="true"` + `aria-describedby="search-query-error"` 并聚焦，不再仅靠底部 toast；输入字符立即清除错误态。
- **P2-5 书库详情模态统一**：移除 ≥1160px 的 `show()` 非模态分支，详情对话框在所有宽度统一 `showModal()`（焦点 trap、背景不可聚焦、Esc 关闭）；封面与详情按钮带 `aria-expanded`/`aria-controls="library-book-dialog"`，打开/关闭同步；可自动转换的 MOBI/AZW3 同时纳入 200ms 单击延迟，保留双击直接进入转换阅读。
- **P2-6 主操作按钮文字进行态**：`task(button, fn, { busyText })` 支持临时替换按钮文字并锁定最小宽度避免抖动，结束仅恢复未变化的按钮文本；已接入站点/下载/quota/账号保存（正在保存…）、站点检测（检测中…）、额度读取（读取中…）、诊断目录与检查、WebDAV 测试/保存（测试中…/正在保存…）、AI API 保存/测试（正在保存…/正在测试…）与账号清除等；`aria-busy` 保持。
- **P2-7 空态行动按钮**：搜索空结果按生效筛选数量显示「清除全部筛选」+「修改搜索」；书库空态给「清除全部筛选（有筛选时）/去搜索书籍/导入书籍」；右栏队列与详情空态给「打开搜索」；主题书单空详情给「返回书单列表/重新读取」；原有队列空态保留「去搜索」。
- **P2-8 视觉 token 与对照页**：`public/theme.css` 定义并迁移语义 token（主组件圆角/阴影改用 `var(--radius-*)`/`var(--shadow-1/2)`）；`shell.css`/`settings.css` 胶囊圆角改用 `--radius-pill`；新增 `docs/components-preview.html`（明暗主题切换、按钮/输入错误态/卡片/徽标/空态/反馈条对照）。
- **无障碍走查**：新增 `scripts/check-a11y.mjs`（`npm run test:a11y`）断言地标语义、8 个主要视图可访问名称/图片 alt/重复 ID/对话框命名、书库详情与确认对话框焦点进入 + Esc 归还、阅读器键盘打开/焦点圈/方向键翻页/关闭回焦、搜索错误 aria 关联；`scripts/check-p2.mjs`（`npm run test:p2`）覆盖 P2 八项验收点。
- **视觉回归基线**：新增 `scripts/check-visual.mjs`（`npm run test:visual` / `npm run baseline:visual`），使用固定 1280×900、reduced-motion、固定路由数据采集 7 个场景 × 明暗 + 组件对照页共 14 张截图，基线入库 `docs/visual-baseline/`，PNG 像素差阈值 0.4%，失败时输出 `test-results/visual-current/`。
- **真实环境验收**：`npm run test:desktop` 与新增 `scripts/check-desktop-float.mjs`（`npm run test:desktop-float`，需 `env -u ELECTRON_RUN_AS_NODE` 运行）通过——验证 Electron 原生无边框可缩放浮窗（约 400px 手机宽、默认置顶/取消置顶、不透明度 0.9、独立浮窗布局不渲染主壳、关闭回主窗口），既有桌面脚本覆盖菜单/MCP/持久化/单实例/导航守卫/演示下载/书库批处理/提醒/退出/恢复等；目录选择器通过主进程 `dialog` mock 验证。真实账号登录输入/Cookie 桥接、真实 WebDAV/AI/阅星瞳设备与真实大文件并发下载仍列入手测清单（见 `docs/ACCEPTANCE_CHECKLIST.md`）。
- **文档与遗留**：README 同步本地定制说明（登录入口为应用内窗口/网页模式回退、内置名单不再在线更新、开发环境无需系统 Chrome、上游 Android 内容标注为历史）；`android/` 旧品牌客户端与 `scripts/check-android-login.mjs` 从当前树移出（保留在 Git 历史）。`npm test` 522 项通过；`npm run check`、`test:p2`、`test:a11y`、`test:visual`、`test:ux`、`test:settings`、`test:reader`、`test:p0`、`test:search`、`test:views`、`test:queue-controls`、`test:booklists`、`test:auto-convert`、`test:reader-plus`、`test:library-cards`、`test:renderer-overlap(直接 node)`、`test:desktop`、`test:desktop-float` 通过。既有 `check-ui` / `check-appearance` 中涉及旧版界面断言（详情菜单项、设置中的传书分区）未在本轮重写，属于历史脚本漂移。

## 批次 2：PDF 原版式增强与 CBR 漫画阅读（2026-12-22）

- **PDF 离线渲染（pdfjs-dist 6.5.438）**：`public/vendor/pdfjs/` 随应用附带 `pdf.min.mjs`、`pdf.worker.min.mjs`、CMaps、标准字体、wasm 解码器与 ICC 配置（约 4.9 MB，可用 `npm run vendor:pdfjs` 从 node_modules 重新同步）；服务端新增受白名单约束的 `/vendor/pdfjs/*` 静态路由，CSP 增加 `worker-src 'self'`、`script-src 'self' 'wasm-unsafe-eval'` 与 `font-src 'self' data:`。`public/pdf-reader.js` 负责画布渲染、DPR 清晰度、ResizeObserver 重排与目录解析（仅打开 PDF 时动态加载，不影响文字书启动）。
- **PDF 阅读能力**：目录/页码跳转（底部工具条上一页/下一页/页码输入/缩放，越界与非法输入校验，Esc 复原）、点击左右区域/键盘（←→/PageUp/PageDown/空格/Home/End）翻页、目录面板（仅 PDF 时标题改为「目录」并隐藏全文搜索框，章节随当前页高亮）、页级书签（标题取所在目录项，如「第二章 中文标题」，并可在面板中跳转）、阅读进度保存与恢复（`progress.chapter` 为页索引，重开回到上次页，书库徽标/继续阅读同步）、背景主题以 CSS 滤镜应用（羊皮纸/护眼/夜间反色/纯黑），损坏或加密 PDF 显示明确错误。
- **PDF 页面设置**：Aa 面板在 PDF 下隐藏字体/字号/行距/首行缩进，显示「PDF 页面设置」——单页/双页（封面单独、其后 2-3 / 4-5 成对，进度按跨页末页计算）、适宽/适页/100%、0°/90°/180°/270° 旋转；底部工具条 `− / 百分比 / +` 与快捷键 `+`、`-`、`0`（恢复适宽），缩放比例与布局/旋转偏好保存于 `localStorage['booknest.pdf.prefs']`。PDF 下禁用朗读、AI 助手、划线笔记等文字书功能并给出原因提示。
- **CBR 漫画阅读**：引入纯 JS/WASM 的 `node-unrar-js 2.0.2`（unrar 6.1.7，仅用于解压），`src/reader-content.js` 支持 CBR（RAR4/RAR5）识别、自然排序（1、2、10）与按页提取（JPG/PNG/GIF/WebP/BMP，过滤 `__MACOSX` 等非图片条目，加密/损坏压缩包给出明确提示）；`src/local-library.js` 格式识别、服务端漫画页路由、OPDS MIME（`application/vnd.comicbook-rar`）、书库格式筛选与前端可读格式同步加入 CBR；复用现有漫画阅读界面、目录与禁用朗读/助手约束。
- **测试**：新增 `test/pdf.test.js`（偏好校验/持久化、双页分组与边界、页码解析、缩放步进、PDF 夹具结构）、`test/cbr.test.js`（RAR4 夹具、自然排序、页提取、空图片与损坏包）、`scripts/check-pdf.mjs`（`npm run test:pdf`，覆盖渲染像素/视口内适页、翻页、页码校验、目录、夜间滤镜、缩放、双页、旋转、书签、进度恢复、书库联动与损坏 PDF）、`scripts/check-cbr.mjs`（`npm run test:cbr`）；新增 `test/fixtures/pdf.js` 与 `test/fixtures/rar.js` 夹具生成器。`npm test` 532 项（531 通过 / 1 跳过），`npm run check`、`test:pdf`、`test:cbr`、`test:reader`、`test:cbz`、`test:p0`、`test:a11y`、`test:visual`、`test:modules` 通过。未推进：漫画日漫 RTL/双页跨页/缩放拖拽、全部注释列表、生词本/查词历史、朗读后台续播、阅读统计周/月趋势（批次 2 加分项）。

## 批次 3：书库体检、同步完善与主题书单缓存（2026-12-22）

- **书库体检**：新增 `src/library-health.js` 与 `GET /api/library/health`，统计书名归一化后的重复/多格式组（同格式多本标记「同格式重复」）、失效文件（缺失/不可读）、可用书籍存储占用（按格式）与可清理缓存占用（`cover-cache` / `fulltext` / `import-uploads`）。书库工具栏新增「书库体检」对话框（`public/library-health.js`）：概览卡片、格式占用、缓存勾选与确认清理（仅删除白名单缓存目录，不动书库文件）、重复组明细、失效列表；失效文件可按原文件名在所选文件夹（最多 4 层、2 万个文件）批量重定位，`POST /api/library/health/relink` 复用格式校验并跳过已关联路径，桌面端可通过目录选择器选文件夹；本地手测/回归见 `test/library-health.test.js` 与 `npm run test:health`。
- **同步完善**：新增 `src/appearance.js`（主题、书库/搜索布局持久化并记录 `updatedAt`）；`src/library-shelves.js` 增加删除墓碑与 `mergeRemote`（同 id 取更新时间较新者，删除通过墓碑传播，支持重新创建后复活）；WebDAV 阅读同步远程文件扩展 `shelves` 与 `appearance` 字段并按更新时间合并，旧版远端文件保持兼容；书架保存/删除与外观切换后触发防抖自动同步。`readingSync` 增加书架数量与最近 10 条同步记录（时间、成功/失败、本地/远端是否有更新、错误原因），设置 → 同步新增可展开「同步记录」；手动同步失败后刷新状态为「上次同步失败：…」。新增 `test/appearance.test.js`、`test/prefs-sync.test.js` 与 `npm run test:prefs-sync`。未做：逐条冲突手动选择（目前按更新时间取新，并在记录中标注双向更新）。
- **主题书单增强**：`library.owned(books, { anyFormat })` 支持仅同格式归属判断；`/api/booklists/books` 与 `/api/booklists/download` 接受 `sameFormatOnly`，书单详情新增「仅同格式算已有」开关（偏好存 `localStorage['booknest.booklists.sameFormat']`），切换后即时重新标注并在下载时生效。新增 `src/booklist-cache.js`，主题书单搜索分页（TTL 10 分钟）与详情（TTL 30 分钟、最多 12 个书单）落盘到 `booklist-cache.json`，重启后详情/`statusOnly` 仍可用；详情面板新增「刷新书单」、搜索刷新按钮传 `refresh: true` 绕过缓存；强制刷新失败且有旧缓存时回退展示缓存并附带警告。新增 `test/booklist-cache.test.js`；`scripts/check-booklists.mjs` 增加开关与刷新断言。未做：收藏/我的书集接口、书单内其他排序参数、按页增量拉取。
- **测试**：`npm test` 542 项（541 通过 / 1 跳过）；`npm run check`、`test:health`、`test:prefs-sync`、`test:reader`、`test:p0`、`test:ux`、`test:settings`、`test:booklists`、`test:a11y`、`test:visual`（书库新增工具按钮已更新基线）通过。

## 1.2.0 发布后修复、NSIS 安装包与全量回归（2026-12-23）

- **阅读器返回键点不动（桌面端真实鼠标点击）**：阅读器或 `<dialog>` 模态层打开时，`public/shell.css` 取消底层顶栏、侧栏、品牌 Logo 与视图标题的 `app-region: drag`，把 `.reader-bar` 设为可拖动条并保持其中的按钮/输入框为 `no-drag`，避免系统把点击当标题栏拖动吞掉；`scripts/check-desktop.mjs` 增加 `body.reader-open` 下的拖拽区断言。
- **大体积 EPUB 打不开（《剑来》提示正文结构过于复杂）**：`src/read-epub-export.js` 为阅读模式增加宽松上限（章节 5000、正文节点 300 万、源文件 96 MB、插图 4000 张 / 96 MB、按魔数识别插图格式并跳过无法识别的资源）；`src/reader-content.js` 放宽阅读字节上限到 64 MB，新增 `registerReaderAssets/readerAsset/hasReaderAssets`（最多缓存 2 本书），章节 HTML 中的插图改为 `/api/reader/asset/:bookId/:name` 同源资源接口，不再把图片 base64 内联进正文响应；`src/server.js` 新增 `GET /api/reader/asset/...` 路由（路径白名单校验、缺缓存时按需重读该书、私有缓存 1 小时）。`test/reader.test.js` 同步断言资源接口与目录穿越拒绝。
- **偶发「无法连接本地服务」误报**：`src/server.js` 设置 `keepAliveTimeout = 65000`、`headersTimeout = 66000`，避免 Node 默认 5 秒空闲回收与 Chromium 连接池复用竞态；`public/app.js` 的 `api()` 对 GET 请求首次网络失败延迟 140ms 自动重试一次，仍失败才判定断线。
- **支持自选安装目录**：新增 `desktop/electron-builder.yml` 与 `package.json` 脚本 `desktop:nsis`（electron-builder 26.18.0，`out/nsis/BookNest-1.2.0-windows-x64-setup.exe`）：NSIS 安装向导 `oneClick: false`、`perMachine: false`、`allowElevation: true`、`allowToChangeInstallationDirectory: true`，可自选安装目录并创建桌面/开始菜单快捷方式；`files` 排除 `desktop/app-icon.ico|icns|tray.png` 以避免与 `extraResources` 重复；`scripts/check-desktop-artifacts.mjs` 支持识别 NSIS 安装包（校验版本、随包运行时资源与 `app.asar` 摘要，并做隔离冒烟）；旧的 Forge/Squirrel `desktop:make` 保留。
- **测试修复**：`test/backup.test.js` 清理钩子改为先关闭目录监听再带重试删除临时目录（消除 Windows 下偶发 ENOTEMPTY 钩子失败）；`scripts/check-reader-plus.mjs` 等待助手正文包含预期文本再断言（避免读取到「正在思考…」占位）；`scripts/check-ui.mjs` 与 `scripts/check-appearance.mjs` 更新为当前界面（书库详情模态、设置分类、右键菜单项、dirty 保存规则、演示实例立即完成/保留状态）；`scripts/check-page-actions.mjs`、`scripts/check-queue-performance.mjs` 同步修正过时断言。
- **验证**：全量回归详见 `docs/REGRESSION_2026-12-23.md`；`out/release-evidence/windows-x64-nsis/` 记录安装包校验值与冒烟结果；`/S /D=自定义目录` 静默安装后可正常启动并通过真实鼠标点击阅读器返回键验证。

## 1.2.0 发布后修复：书库删除、已入库判定与移动后重复入库（2026-12-23）

- **单本移出书库**：`public/library.js` 的右键菜单与详情对话框新增「移出书库…」（`public/library-tools.js` 导出 `openRemoveDialog`），统一确认框提示默认只移出记录、可选同时移入回收站；`public/icons.svg` 新增 `trash` 图标。`desktop/main.js` 的回收站处理逐本判断：可用文件移入回收站，已缺失文件直接移出记录，返回 `{ removed, trashed, missing }`，不再因所选中有缺失文件而整体失败；界面按移出 / 回收站 / 缺失 / 保留数量提示。
- **按名称关键词重合判断已入库**：新增 `src/library-match.js`（NFKC + 去空白标点符号的归一化、包含匹配、续作/系列保护、短书名需作者一致；作者明显不一致仅接受 4 字以上名称）。`src/local-library.js` 的 `matchBooks()` 增加二元片段索引的名称匹配（`matchedBy: 'name'`、`matchedTitle`），遵守同格式规则与 DEMO 占位书格式；`owned()` / `known()` / `findExisting()` 自动生效。主题书单返回 `ownedBy` / `ownedTitle`，`/api/booklists/download` 返回 `skippedByName` 并在提示中说明；已入库行显示匹配原因与「仍要下载」按钮，确认后带 `force: true` + `ids` 强制重新下载（`server.js` `addBooks` 的 `redownload`；`queue.js` 不复用库内文件/已完成任务；`provider.js` 与 `desktop/site-engine.js` 跳过「文件已存在，已跳过下载」）；重新下载完成的文件（可能带 `(2)` 序号）由 `sync()` 并回同一本书，不新增重复记录。
- **移动文件后重新导入自动关联**：`register()` 先按内容摘要匹配现有记录，再对「原文件已缺失」的条目按名称 + 同格式重新关联，保留编号、进度、标签、下载任务与元数据，记录 `relinkedAt` 并清除过期 WebDAV 摘要/封面标记；`library-import.js` 统计 `relinked`，界面提示「重新关联 N 本（文件位置已更新）」。启动时 `mergeMovedDuplicates()` 自动把「缺失的下载记录」并入同名称、同格式的可用条目，下载任务与版本记录一并合并（用户现有书库 48 本 → 44 本，消除 4 对重复）。
- **验证**：新增 `test/library-match.test.js`（6 项）；`npm test` 548 项（547 通过 / 1 跳过）；`test:booklists` 增加「仍要下载」UI 断言；`docs/FIXES_2026-12-23_LIBRARY.md` 记录问题、修复与验证；NSIS 安装包已重建（263,321,947 字节，SHA-256 `8595b78e…b96a14`）。

## 1.2.0 发布后修复：浮窗置顶在全屏游戏下失效（2026-12-23）

- **现象与原因**：浮窗只在打开/切换置顶时调用一次 `setAlwaysOnTop(true)`，Windows 下为普通 `HWND_TOPMOST`；游戏在激活、被点击或切换全屏时会把自己置顶或切到独占全屏表面，把浮窗压到下面且不再恢复。浮窗在任务栏/Alt+Tab 中与主窗口同名，难以辨认。
- **修复**：`desktop/main.js` 新增 `applyFloatWindowPinned()` / `keepFloatWindowOnTop()`：置顶期间每 650ms 重新 `setAlwaysOnTop(true, 'screen-saver')` + `moveTop()`（不抢焦点，跳过隐藏/最小化），并在 `blur` / `focus` / `show` / `restore` 时立即重抬、失焦 220ms 后再抬一次；取消置顶即停计时器并取消置顶，关闭浮窗清理状态；创建浮窗时调用 `setSkipTaskbar(false)`。`public/reader.js` 与 `public/floating.js` 将浮窗页标题改为「书名 · 浮窗阅读」/「浮窗阅读 · BookNest」；`public/index.html` 浮窗提示补充独占全屏说明。
- **验证**：使用置顶模拟游戏窗口做 Z 序测试，修复前游戏在上、修复后在打开/点击游戏/浮窗获焦时浮窗均在上，取消置顶后回落、重新置顶恢复；在打包后的 `BookNest.exe` 上复测通过。`npm run check`、`test:desktop-float`、`test:desktop`、`npm test`（548 项，547 通过 / 1 跳过）通过；修复 `test/booklist-cache.test.js` 的 TTL 时序偶发失败。详见 `docs/FIXES_2026-12-23_FLOAT.md`。

## 测试环境：避免无头 Edge 窗口出现在 Alt+Tab（2026-12-23）

- **现象**：Alt+Tab 中出现 `Download fixture`、`Pagination 101`、`测试书单` 及空白缩略图窗口。经排查全部来自自动化回归测试：`scripts/check-browser-stream.mjs`、`scripts/check-booklist-pagination.mjs`、`scripts/check-booklist.mjs` 的夹具页，以及 UI 回归打开的 BookNest 页面。
- **原因**：Edge 150+ 的 new headless 模式在 Windows 上仍创建隐藏的 Edge 窗口（标题带「和另外 N 个页面 - … Microsoft Edge」），Windows 11 Alt+Tab 会列出它们；安装版 BookNest 本身无此行为。
- **修复**：新增 `scripts/test-browser-path.mjs`，无头回归优先使用本地 `.local/ms-playwright/chromium_headless_shell-*`（不创建窗口）；`scripts/launch-browser.mjs` 默认接入，Provider/直接 `resolveBrowser` 脚本顶部调用 `preferHeadlessShell()`；`check-visual` 与 `check-a11y` 保留系统 Edge（`systemBrowser: true`）。未安装 headless shell 或显式设置 `BROWSER_PATH` 时自动回退系统浏览器。
- **验证**：监控 `check-p2` 与 `check-booklist-pagination` 运行时新增相关窗口 0 个；全部 UI/Provider 回归通过；`test:visual` 14 张基线 0.00%；`check-a11y` 通过；`npm test` 548 项（547 通过 / 1 跳过）。详见 `docs/FIXES_2026-12-23_ALT_TAB_WINDOWS.md`。

## 测试与已知限制

- 测试：`npm test`（462 项：461 通过 / 1 跳过，含 `test/booklist-search.test.js`、`test/themed-booklist-server.test.js`、`test/local-library.test.js` 的 `owned()` 断言、`test/reader.test.js` 的阅读内容解析与状态存储）；`npm run check`；`npm run test:booklists`（`scripts/check-booklists.mjs`：自建演示服务 + 无头浏览器覆盖主题书单完整 UI 流程）；`npm run test:settings`（`scripts/check-settings.mjs`：自建演示服务 + 无头浏览器覆盖设置中心 / AI 配置 / 书桌摘要 / 流水线）；`npm run test:ux`（`scripts/check-ux.mjs`：对比度、异常归一化、错误提示与断线重连回归）；`npm run test:reader`（`scripts/check-reader.mjs`：侧栏折叠、书库书名开关、分页阅读器与翻页交互、书签/目录/设置恢复、浮窗阅读）；`npm run test:modules`（`scripts/check-modules.mjs`：模块冒烟，见下）；`check-appearance` / `check-result-views` 需在演示实例上运行（3211 demo 或临时 demo 服务，`TEST_ORIGIN`）；其余 UI 回归脚本 `scripts/check-*.mjs` 使用 `scripts/launch-browser.mjs` 解析本机 Edge/Chrome（headless）。
- **已实测**（2026-12-22，使用真实账号与站点；站点地址与账号邮箱不在此记录）：
  - 登录与额度：自动登录 2.6s；额度读取 0/10。
  - **真实单本下载**：从主题书单《译文经典》选择最小 EPUB《存在主义是一种人道主义》（194 KB，序号 14）→ 一键入队 `added: 1, skippedLibrary: 0` → 内置引擎真实下载约 3.6 秒 → `downloads/books/译文经典/存在主义是一种人道主义(让-保罗·萨特 (Jean-Paul Sartre))-2012.epub`（199,012 字节，`PK` 头、含 `mimetype` / `application/epub+zip` / `META-INF/container.xml`）→ 书库 `total: 1`、`availability: available` → 额度变为 1/10。
  - **live 已入库剔除**：重新打开同一书单返回 `owned: 1, downloadable: 97`、该行 `owned: true, ownedFormat: EPUB`；仅对该书发起下载返回 `added: 0, skippedLibrary: 1`，队列任务数保持 1。
  - 主题书单：搜索 / 461 本读取（4 路并发约 8.9 秒，24 页，SSE 推送进度）/ 8 本读取；界面 1440 与 390 宽度无横向溢出、无控制台错误；剔除流程在演示实例与服务端集成测试中完整验证。
  - **模块冒烟（2026-12-22，`npm run test:modules` + live 只读探测）**：
    - AI 配置：本机模拟 OpenAI 兼容端点下 `POST /api/ai/settings` 保存（Key 密封、快照与响应不回显）→ `POST /api/ai/test` 返回 `{ ok: true }`，模拟服务收到 `/v1/chat/completions` 与 `Bearer` 鉴权。
    - WebDAV：模拟服务下保存配置 / 连接测试 / 列目录 / 对比全部通过。
    - 传书：`GET /api/transfers` 返回 kindle / weread / boox 三个目标；非法目标 400「请选择传书目标」。
    - MCP：由 `test/mcp-connection.test.js` 集成覆盖（启用、stdio 桥接探活、工具目录与权限、`/api/mcp/call` 鉴权）；live 只读探测返回 `available: true, enabled: false, ready: false`。
    - 格式转换：live `/api/conversions` 报告 `epubPdfAvailable: true, exportAvailable: true, available: true`；`pdfAvailable / kindleAvailable / epubAzw3Available` 均为 `false`（缺 `.local` 运行时）；接口非法参数返回 400。
    - 额度自动恢复：`test/quota-recovery.test.js` 通过；live `quotaAutoResume: false`（用户未开启），未做真实额度恢复。
    - 其余模块接口（`/api/webdav`、`/api/ai`、`/api/transfers`、`/api/jupiter/model`、`/api/conversions`）在 live 上均返回 200 与合理未配置状态。
  - 站点域名轮换：旧镜像域名自动跳转到新站点域名，已更新 live 站点设置并自动登录。
- **尚未实测**：
  - 批量/并发真实下载、失败重试与额度自动恢复（`quotaAutoResume`）真实链路。
  - 桌面窗口模式（`npm run desktop`）下的应用内登录窗口交互：已实测窗口标题/版本/登录窗口加载新站点/共享会话分区 Cookie；尚未覆盖登录后回传桥接（在登录窗口真实输入账号）、托盘与任务中关闭提示。
  - 外部服务真实链路：真实 WebDAV 服务器同步、真实 AI 服务商、真实本地格式转换（缺 `.local` 运行时：pdf-ocr 需 Python 3.11、kindle/epub3-kindle/llama 运行时）、传书真实发送（CalibreNo / Boox / 邮件 / 微信读书）、MCP 被外部 Agent 客户端接入。
  - 打包（`npm run desktop:make`）：缺 `.local` 运行时、未签名；`android/` 仍为旧品牌客户端，未纳入本次改造。
- 其他：书单缓存仅在内存；「仅同格式算已有」开关未提供；可访问性与视觉回归基线未建立。逐项计划见 `docs/NEXT_STEPS.md`，旧版 P0/P1 清单见 `docs/DESIGN_SPEC.md` §11。
