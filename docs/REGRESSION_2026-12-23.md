# BookNest 1.2.0 全量回归测试与修复报告（2026-12-23）

## 一、概览

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-23 |
| 基线版本 | 1.2.0（`package.json` / `package-lock.json`，Electron 45.4.1，Node 22.23.4，Windows x64） |
| 触发原因 | 用户反馈：阅读器返回键点不动、大体积 EPUB 打不开、偶发「无法连接本地服务」误报；并要求安装包改为可自选安装目录；随后要求修复所有已知问题并做全量回归 |
| 回归结论 | 全部修复已落地；`npm test` 542 项（541 通过 / 1 跳过 / 0 失败）；全部回归脚本与 NSIS 产物校验、隔离冒烟通过 |
| 发布安装包 | `out/nsis/BookNest-1.2.0-windows-x64-setup.exe`（NSIS 安装向导，可自选安装目录，263,316,716 字节，未签名，SHA-256 `5f4f8b5710555745154daed9683803ccd9c4bb85e959252bc5e35d9ad213b3a0`） |
| 产物证据 | `out/release-evidence/windows-x64-nsis/build-evidence.json`、`SHA256SUMS.txt` |

## 二、问题与修复明细

### 1. 桌面端阅读器返回键点击无法退出

- **位置**：`public/shell.css`（桌面窗口拖拽区规则）；回归断言 `scripts/check-desktop.mjs`
- **现象**：桌面安装版中打开阅读器后，真实鼠标点击左上角「返回」按钮无反应，阅读器不退出（早期自动化点击因不经过系统标题栏命中测试而未暴露）。
- **原因**：自绘无边框窗口的顶栏 / 侧栏 / 品牌区域设置了 `app-region: drag`；阅读器覆盖在壳层之上时底层拖拽区仍生效，系统把 `mousedown` 当作标题栏拖动吞掉，未派发给按钮。
- **修复**：
  - `body.reader-open` 或存在打开的 `<dialog>` 时，把 `.topbar`、`.sidebar`、`.brand`、视图标题等底层区域恢复为 `no-drag`；
  - 阅读器自身 `.reader-bar` 设为 `drag`（保留拖动窗口能力），其内按钮 / 链接 / 输入框保持 `no-drag`；
  - `scripts/check-desktop.mjs` 新增断言：阅读器打开时底层 `no-drag`、`.reader-bar` 为 `drag`、`#reader-close` 与 `#reader-toc-toggle` 为 `no-drag`。
- **验证**：`test:desktop` 通过；用 Python `user32` 向窗口发送真实系统鼠标点击（安装版与源码版、窗口置顶、正确主窗口句柄），点击后阅读器隐藏、标题回到「我的书库 · BookNest」。

### 2. 大体积 EPUB 打不开（《剑来》提示「正文结构过于复杂」）

- **位置**：`src/read-epub-export.js`、`src/reader-content.js`
- **现象**：书库中《剑来》等长篇 EPUB 双击后阅读器报错无法打开；批量审计 41 本已导入 EPUB 时多本失败。
- **原因**：
  - 阅读模式与导出共用严格上限：章节 4000、正文节点 30 万、源文件 48 MB、插图 600 张 / 32 MB；
  - 阅读器还把全部插图内联为 `data:` base64 放进章节 HTML，长篇小说 + 插图使响应体积急剧膨胀。
- **修复**：
  - 阅读模式放宽为：章节 5000、正文节点 300 万、源文件 96 MB、插图 4000 张 / 96 MB；`MAX_READER_BYTES` 40 MB → 64 MB、`MAX_CHAPTERS` 1200 → 5000；插图按文件魔数识别格式，无法识别的资源在阅读模式跳过，不再整本失败；
  - 插图改为同源资源接口 `GET /api/reader/asset/:bookId/:name`：`reader-content.js` 新增 `registerReaderAssets / readerAsset / hasReaderAssets`（LRU 缓存最多 2 本书）；`server.js` 新增路由，校验路径白名单、缺缓存时按需重读该书、返回 `Cache-Control: private, max-age=3600`；章节 HTML 中的 `src="./xxx"` 改写为资源 URL。
- **验证**：
  - 集成验证（真实书库数据副本）：《剑来》`GET /api/reader/book/:id` 返回 200，1247 章、约 2.2 秒；《雪中悍刀行》返回 200，插图接口返回 `200 image/jpeg 444,084 字节`，目录穿越请求 `..%2F` 返回 404；
  - `test/reader.test.js` 更新并通过：断言资源 URL 格式、资源内容 `image/jpeg`、非法名称拒绝；
  - `test:reader`、`test:reader-plus`、`test:fulltext` 通过。

### 3. 偶发「无法连接本地服务」横幅误报

- **位置**：`src/server.js`（HTTP 服务参数）、`public/app.js`（`api()` 请求封装）
- **现象**：软件正常运行时偶发出现断线横幅提示「无法连接本地服务」，重试后恢复。
- **原因**：Node 默认 `keepAliveTimeout` 为 5 秒，而 Chromium 连接池会复用空闲连接；服务端刚回收套接字、前端复用到该连接时出现瞬时 `Failed to fetch`，被归一化为断线。
- **修复**：
  - 服务端设置 `keepAliveTimeout = 65000`、`headersTimeout = 66000`，避免 5 秒空闲回收与连接池复用竞态；
  - 前端 `api()` 对 GET 请求（幂等）首次网络失败等待 140ms 自动重试一次，仍失败才判定断线；超时 / 主动取消仍按原语义处理。
- **验证**：`test:ux` 通过（含断线横幅吸顶、重连恢复、离线拦截断言）；全量功能回归中未再出现误报。

### 4. 安装包需要自选安装目录而非自动安装

- **位置**：新增 `desktop/electron-builder.yml`、`package.json`（`desktop:nsis`）、`scripts/check-desktop-artifacts.mjs`
- **现象**：1.2.0 初版使用 Squirrel 一键安装，双击后自动装到 `%LOCALAPPDATA%\booknest_local_library`，无法选择目录。
- **修复**：
  - 新增 electron-builder NSIS 配置：`oneClick: false`、`perMachine: false`、`allowElevation: true`、`allowToChangeInstallationDirectory: true`、中文界面（2052）、安装完成可勾选运行、创建桌面 / 开始菜单快捷方式；`electronDist` 指向本地 `node_modules/electron/dist`；`extraResources` 打包 `skills`、`pdf-ocr`、`llama-runtime`、`kindle-runtime`、`epub3-kindle` 与 `app-icon.ico`；`files` 排除 `desktop/app-icon.ico|icns|tray.png`，避免与 `extraResources` 重复触发产物图标校验失败；
  - `check-desktop-artifacts.mjs` 支持识别 `BookNest-<version>-windows-<arch>-setup.exe`：跳过 Squirrel 清单检查，改为校验随包资源齐全、`app.asar` 摘要记录、版本标准化（Windows 资源 `1.2.0.0` 与 `1.2.0` 等价）并做隔离冒烟。
- **验证**：
  - `npm run desktop:nsis` 构建成功；`check-desktop-artifacts.mjs --smoke` 通过（版本 `1.2.0`、x64、应用与安装包均未签名、随包 6 项资源齐全、冒烟 PASS）；
  - `spawnSync(setup, ['/S', '/D=自定义目录'])` 静默安装到 `booknest/.local/nsis-final-test` 成功（`BookNest.exe`、`resources/app.asar`、卸载器等齐全）；用安装出的 `BookNest.exe` 启动，`app.getVersion()` 返回 `1.2.0`、`isPackaged=true`，窗口正常打开且真实鼠标点击阅读器返回键可退出；
  - 安装目录可自定义由 NSIS 配置保证；本报告如实说明：交互式向导中手动点击「浏览…」选目录未做自动化点击验证。

### 5. 回归中发现并修复的测试问题（不涉及产品行为变更或属预期 UI 演进）

| 位置 | 问题 | 修复 |
| --- | --- | --- |
| `test/backup.test.js` | `makeFixture` 先注册 `rm` 清理钩子、后注册 `libraryWatch.close()`；Windows 下偶发 `ENOTEMPTY: directory not empty` 导致 1 项失败（单独重跑通过） | 先关闭监听再带 `maxRetries: 10, retryDelay: 50` 删除临时目录，并保留根目录断言 |
| `scripts/check-reader-plus.mjs` | 等待助手气泡数量为 1 后立即读文本，偶发读到占位「正在思考…」而断言失败 | 改为等待助手正文包含「本章要点」后再断言 |
| `scripts/check-ui.mjs` | 旧版断言过时：右键菜单只期望「查看详情」；书库详情期望右侧并列面板；设置分类仍含「传书」；批次刚完成的设置保存被 409 保护拦截；演示下载瞬间完成时等待暂停按钮超时；演示实例状态跨运行保留导致 `browser-mode` 选同值不触发 dirty | 按当前界面与行为更新断言：完整菜单项列表；详情为 `:modal` 并位于视口内；设置分类为 6 组；设置保存在 409 操作窗口内重试至多 80 次；批次活跃时才验证暂停/继续，否则直接等待进度 100%；浏览器模式切换为与当前不同的值后再保存并断言 |
| `scripts/check-appearance.mjs` | 设置分类循环仍包含已改版的「传书」/「设置」 | 改为按 `data-settings` 分组按钮依次点击并等待 6 个分组标题 |
| `scripts/check-page-actions.mjs` | 仍断言详情对话框非模态（`:not(:modal)`） | 改为 `:modal` 并显式点关闭，等待隐藏 |
| `scripts/check-queue-performance.mjs` | 依赖旧 DOM 直接按文本查找新增队列标题 | 改为按 `role=heading` 精确查找 |

## 三、全量回归范围与结果

执行环境：Windows x64，Node 22.23.4，浏览器回归使用本机 Edge（`BROWSER_PATH`），演示实例 `http://127.0.0.1:3211`（`--demo`），桌面与浮窗回归使用 `env -u ELECTRON_RUN_AS_NODE`。

### 单元与集成测试

| 套件 | 结果 |
| --- | --- |
| `npm test` | 542 项：541 通过 / 1 跳过 / 0 失败 |
| `npm run check` | 通过（全部脚本语法检查） |
| `npm run test:release` | 通过 |

### 功能与界面回归脚本

| 套件 | 覆盖重点 | 结果 |
| --- | --- | --- |
| `test:reader` | 侧栏折叠/持久化、双击阅读、横向分页、目录、翻页、书签、行距/缩进、脚注浮框、批注、搜索、分类/收藏、浮窗阅读 | 通过 |
| `test:reader-plus` | 语音朗读、划词翻译/词典、AI 读书助手、阅读统计 | 通过 |
| `test:pdf` | 离线 PDF.js 渲染、CSP/Worker、翻页、目录、缩放、双页、旋转、夜间滤镜、书签与进度、错误处理 | 通过 |
| `test:cbr` / `test:cbz` | 漫画导入、自然排序、按页阅读、翻页、目录、禁用朗读/助手 | 通过 |
| `test:p0` | 标签/批量打标、智能书架、元数据编辑、笔记导出、文本锚点 | 通过 |
| `test:fulltext` | 全文索引与检索、命中高亮、跳转定位、取消勾选 | 通过 |
| `test:backup` | 备份导出/合并/覆盖恢复、诊断包脱敏、非法备份提示 | 通过 |
| `test:opds` | OPDS 启用/停用、口令与 Basic 认证、导航/搜索/下载 | 通过 |
| `test:health` | 书库体检概览、重复/同格式归组、缓存清理、失效重定位 | 通过 |
| `test:prefs-sync` | 外观偏好生效、同步状态、同步记录、远端载荷含书架与外观 | 通过 |
| `test:booklists` | 主题书单入口、搜索、已入库置灰、全选、下载剔除、完成回写 | 通过 |
| `test:auto-convert` | MOBI/AZW3 自动转换后阅读与缺少组件提示、自动入库设置 | 通过 |
| `test:settings` | 设置分区、主题预览卡、分区记忆、设置搜索、AI 子页签、书桌摘要、流水线、响应式 | 通过 |
| `test:ux` | 对比度、异常归一化、错误提示与焦点、断线吸顶与重连、首屏主题、设置搜索键盘、骨架与停止、字段校验、空态与重试、移动端热区 | 通过 |
| `test:p2` | 搜索/书库/右栏/书单空态、设置 dirty、toast 避让、模态与 focus trap、摘要折叠、语义 token | 通过 |
| `test:library-cards` | 书库卡片收藏去重、徽标与格式对齐、主/次操作布局、桌面与窄屏一致 | 通过 |
| `test:modules` | 模块冒烟 3 项 | 通过 |
| `test:a11y` | 地标、8 视图可访问名称/alt/重复 ID、对话框焦点、阅读器键盘、aria 关联 | 通过 |
| `test:visual` | 14 张视觉基线（阈值 0.4%），实际差异 0.00% | 通过 |
| `test:desktop` | 桌面菜单/MCP/主题与视图/单实例/导航守卫/演示下载/重定位/完成通知/退出/队列持久化/崩溃恢复；窗口控制与拖拽区（含阅读器打开态） | 通过 |
| `test:desktop-float` | 独立浮窗阅读窗口（无边框、置顶、透明度、独立布局、关闭回主窗） | 通过 |
| `test:search` / `test:queue-controls` / `test:adapter` / `test:quota` / `test:booklist` / `test:download` | 搜索页签与源、队列控制与取消保护、浏览器适配器、下载额度探测、书单读取与分页、串行/并行下载 | 通过 |
| `test:ui`（`check-ui.mjs`） | 搜索筛选、下载与取回、传书、转换、书单去重/候选/多记录/暂停恢复取消、设置保存、移动端布局、跨站拦截 | 通过（更新过时断言后） |
| `check-appearance.mjs` | 明暗主题强调色、交互对比度、进度填充、品牌、设置布局、重启持久化 | 通过（更新过时断言后） |
| `check-result-views.mjs` | 搜索结果卡片、网格密度、键盘登录、断线恢复、封面/网格/列表布局、批量操作、移动端 | 通过 |
| `check-booklist-ui.mjs` | 书单链接导入、选择控制、失败与进行中提示、自动刷新、移动端宽度 | 通过 |
| `check-renderer-overlap.mjs` / `check-site-navigation.mjs` | 渲染层并发交互、站内跳转与跨站隔离 | 通过 |
| `check-webdav.mjs` / `check-library-import-web.mjs` / `check-calibreno-handoff-ui.mjs` | WebDAV 偏好与双选/导入/上传/重试/暂停/恢复/取消、书库导入、CalibreNo 交接 | 通过 |
| `check-queue-performance.mjs` / `check-page-actions.mjs` | 队列大列表性能与重连、页面动作菜单与批量移除 | 通过 |

## 四、打包产物与安装验证

- 构建：`ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ CSC_IDENTITY_AUTO_DISCOVERY=false npm run desktop:nsis`
- 产物：`out/nsis/BookNest-1.2.0-windows-x64-setup.exe`，263,316,716 字节，SHA-256 `5f4f8b5710555745154daed9683803ccd9c4bb85e959252bc5e35d9ad213b3a0`；应用目录 `out/nsis/win-unpacked/BookNest.exe`（FileVersion `1.2.0`）
- 校验：`node scripts/check-desktop-artifacts.mjs --platform win32 --arch x64 --app out/nsis/win-unpacked/BookNest.exe --installer out/nsis/BookNest-1.2.0-windows-x64-setup.exe --output out/release-evidence/windows-x64-nsis --smoke`
  - 结果：通过；`demoSmoke: passed`、`appVersion: 1.2.0`、`signatures: { app: unsigned, installer: unsigned }`、`nsis.package` 与 `appArchiveSha256: a04ef88d7dfe293d2ac9f0174803200785d09cf6da69cd4a5a359b10db76f699`
- 自定义目录安装：`/S /D=D:\...\.local\nsis-final-test` 安装成功；启动安装出的 `BookNest.exe`（`isPackaged=true`、版本 `1.2.0`），真实鼠标点击阅读器返回键后 `#reader` 可见性变为 `false`，标题回到书库。

## 五、未覆盖项与限制

- macOS DMG 未在 macOS 主机验证（仍为 `npm run desktop:make -- --arch=arm64`）。
- 交互式 NSIS 向导中「浏览…选择目录」的手动点击未做自动化验证；已验证静默 `/D=` 指定任意目录安装与启动、以及构建配置 `allowToChangeInstallationDirectory: true`。
- 未重新执行依赖真实第三方账号/站点的联网下载、真实 WebDAV / AI 服务商 / 传书链路（本轮为本地夹具与隔离实例回归）。
- 旧版 Squirrel 安装（`%LOCALAPPDATA%\booknest_local_library`）与新 NSIS 安装目录互不冲突但会并存；发布说明已建议先卸载旧版。NSIS 静默安装到旧测试目录时若检测到残留 NSIS 卸载项会先运行旧卸载器（本次遇到旧测试目录残留导致卡住，清理注册表项后正常），正式用户全新安装不受影响。
- Windows 安装包仍未签名；SHA-256 见 `SHA256SUMS.txt`。

## 附：同日后续修复

本报告完成后，根据用户反馈继续修复了书库删除、已入库判定（名称关键词重合）与文件移动后重新导入重复入库问题，并重建了 NSIS 安装包；新增 `test/library-match.test.js` 6 项后 `npm test` 为 548 项（547 通过 / 1 跳过）。当前安装包为 263,321,947 字节、SHA-256 `8595b78ed307d6733fbb074139069fda0227ee9f94c4031122afb69553b96a14`。详见 [FIXES_2026-12-23_LIBRARY.md](FIXES_2026-12-23_LIBRARY.md)。
