# 下一步推进清单（2026-12-22）

按「先固化现状 → 真实链路验收 → 主题书单收尾 → 体验质量 → 打包发布」排序。勾选为已完成并通过验证的项；未勾选为待办。详细现状见 `docs/LOCAL_CHANGES.md`，旧版 P0/P1 表见 `docs/DESIGN_SPEC.md` §11。

## 一、立即收尾

- [x] **Git 本地基线**：`booknest/` 首次提交 `9d0e51e`（388 个文件，`.data/`、密钥等已在 `.gitignore` 排除，无 remote，未推送），标签 `v1.2.0-dev`；仓库级身份仅在本机配置，不写入发布内容。
- [x] **清理**：`.data/desktop-preview` 旧副本、本次探测/演示临时文件已删除。
- [x] **文档同步**：新增 `docs/LOCAL_CHANGES.md`（运行方式、站点引擎、账号、主题书单、限制）与本文件；`README.md` 顶部加本地定制版说明并修正运行/浏览器描述；`docs/DESIGN_SPEC.md` §11 增加状态更新与修订记录 v1.1。
- [x] **后续改动保持小步提交**：每个阶段结束提交一次并更新本清单状态（已完成 13 次阶段提交，HEAD `2382a7c` 起的改动见下节）。

## 二、真实链路验收（核心）

- [x] **真实账号单本下载**（2026-12-22）：站点切换到可用镜像域名并自动登录（2.6s）；额度 0/10 → 从《译文经典》挑 194 KB EPUB《存在主义是一种人道主义》入队 → 约 3.6 秒下载完成 → 落盘 199,012 字节、EPUB 结构校验通过 → 书库 1 本、额度 1/10。
- [x] **live 已入库剔除**：重新打开同一书单 `owned: 1, downloadable: 97`，该行 `owned: true · EPUB`；仅对该书下载返回 `added: 0, skippedLibrary: 1`，队列未新增任务。
- [x] **站点镜像轮换提示**：旧镜像域名会自动跳转到新域名；引擎在额度/搜索/详情/分类/推荐/书单及会话恢复中直接提示「站点已跳转到 <新域名>，请在设置中修改并重新登录」（含 Playwright 引擎，测试已更新）。
- [x] **桌面窗口模式**（2026-12-22，独立数据副本 + `BOOKNEST_USER_DATA` 临时目录，不影响 3210/live）：窗口标题 `BookNest`、版本 1.1.18、页面标题「搜索书籍」、品牌与 8 个侧栏入口正常；「设置 → 应用内登录 z站」打开登录窗口并加载当前站点首页（标题 Z-Library 首页），与引擎共用 `persist:booknest-site` 分区（可读到该分区 4 个站点 Cookie）；主窗口保持可用、无控制台报错；期间 booknest Edge 进程 0。截图：`desktop-window.png`、`desktop-login-window.png`。未覆盖：登录后 Cookie 桥接回服务（需在会话内真实输入账号，自动登录路径已另行验证）、托盘/任务中关闭提示。
- [x] **其余模块逐项冒烟**（2026-12-22，`npm run test:modules` `scripts/check-modules.mjs` + live 只读探测）：
  - AI 配置：本机模拟 OpenAI 兼容端点，保存 → 试连 → 鉴权/请求格式断言通过，Key 不回显。
  - WebDAV：模拟服务下保存 / 连接测试 / 列目录 / 对比通过。
  - 传书：三目标清单与非法参数 400 通过；真实发送需凭据未测。
  - MCP：`test/mcp-connection.test.js` 集成覆盖（启用 / 桥接 / 权限 / 调用鉴权）；live 未启用状态正常。
  - 格式转换：`epubPdfAvailable / exportAvailable` 为 true，`pdf / kindle / epubAzw3` 为 false（缺 `.local`）；未做真实转换。
  - 额度自动恢复：`test/quota-recovery.test.js` 通过；live 未开启 `quotaAutoResume`。
  - 结论：离线/模拟链路全部正常；需外部凭据或 `.local` 运行时的项（真实 WebDAV / AI 服务商 / 转换 / 传书 / 额度恢复）仍待用户提供条件后验证。

## 三、主题书单收尾

- [x] **大书单读取进度/提速**（2026-12-22）：Electron 引擎改为 4 路并发拉取分页（保持书单页码顺序去重、5xx/超时自动重试 2 次），服务端通过 SSE `booklists-progress` 推送进度，前端在读取区显示「已读取 N 本（x / y 页）…」与进度条。实测 461 本：22.8 秒 → 8.9 秒，15 条进度事件；界面实测进度条走到「12 / 24 页」后正常展示 461 本详情，无报错（截图 `booklists-progress.png`）。
- [x] **UI 自动化**：新增 `scripts/check-booklists.mjs`（自建演示服务 + 无头浏览器，`npm run test:booklists`），覆盖入口/搜索/空结果/打开书单/已入库置灰禁用/全选可下载/一键下载按书单顺序剔除 2 本已入库/完成后回写「书库已全部收录」/返回列表，已通过。
- [x] **设置页修复**（2026-12-22 用户反馈）：移除永远失败的「更新名单」按钮（上游名单源 404 且无签名私钥），改为显示内置可信名单版本与有效期，保留「检测站点」；账号邮箱在界面/提示中中间打码（如 `rea***86@example.com`，输入框聚焦才显示完整地址）；重排站点地址与 z站账号区块（提交 `fc9448b`）。
- [ ] **可选**：查重开关「仅同格式算已有」；接入收藏 `/booklists/favorite` 与我的书集 `/booklists/my`；书单内其他排序（站点 `order` 参数）；书单缓存落盘。

## 四、体验与质量（P1/P2）

- [x] **P0 功能补齐（2026-12-22）**：标签/自定义书架/批量打标/智能书架；元数据编辑（系列/卷/简介/从文件重读）与作者/系列浏览；笔记/划线 Markdown/CSV/JSON 导出与全局笔记页；阅读进度/书签文本锚点（offset + 引用片段 + ratio 兜底）；`npm run test:p0` 与全量单元测试通过。智能书架暂仅本机保存。
- [x] **P1-A 阅读体验（2026-12-22）**：语音朗读（Web Speech API：开始/暂停/继续/停止、中文语音优先与语速/定时关闭、朗读到下一页自动翻页、章末自动续读、手动翻页续读、偏好记忆）；划词翻译/词典（选区工具条「翻译」，AI 配置优先、有道/MyMemory 回退、音标与词性释义、复制与重试）；阅读统计（按日累计时长/页数、连续天数、每日柱状图与书籍排行，书库与笔记页入口）。新增 `test/reader-tts.test.js`、`test/translate.test.js`、`test/reading-stats.test.js` 与 `npm run test:reader-plus`；`npm test` 492 项（491 通过 / 1 跳过）。
- [x] **P1-B 书库与服务（2026-12-22）**：备份恢复与诊断包（设置卡片导出 zip / 合并恢复 / 覆盖恢复 / 校验 sha256，诊断包含环境、脱敏状态、报告与日志尾部）；AI 读书助手（总结本章 / 解释本页 / 连续问答带历史 / 选中文字问 AI / 未配置提示与跳转设置）；书库全文检索（EPUB / TXT / FB2 按需索引并缓存，命中片段高亮，点击定位到章节与偏移）；CBZ 漫画阅读（按页图片、翻页、目录，禁用朗读与助手）；OPDS 目录（默认关闭、口令 + Basic 认证、导航/作者/系列/搜索/分页源与下载链接）。新增 `test:backup`、`test:fulltext`、`test:cbz`、`test:opds` 与 `test:reader-plus` 扩展。未推进：Calibre 无线设备连接、KOSync 同步服务、PDF 增强（已在批次 2 完成）。
- [x] **批次 2（2026-12-22）：PDF 增强与 CBR 漫画**：`pdfjs-dist 6.5.438` 离线运行时（`public/vendor/pdfjs`，`npm run vendor:pdfjs`）+ 受白名单约束的静态路由与 CSP（worker-src / wasm-unsafe-eval）；PDF 画布渲染、目录/页码跳转、书签、进度保存恢复与书库联动、适宽/适页/100%/缩放按钮与快捷键、单页/双页跨页、旋转、主题滤镜（夜间反色等）、损坏/加密 PDF 错误提示；Aa 面板新增 PDF 页面设置（偏好存 `booknest.pdf.prefs`）。CBR 通过 `node-unrar-js 2.0.2`（WASM unrar）支持识别、入库、自然排序与按页提取，复用漫画阅读、目录与禁用朗读/助手。新增 `test/pdf.test.js`、`test/cbr.test.js`、`test/fixtures/pdf.js`、`test/fixtures/rar.js`、`npm run test:pdf`、`npm run test:cbr`；`npm test` 532 项（531 通过 / 1 跳过）。未推进的阅读加分项：漫画日漫 RTL/双页跨页/缩放拖拽、全部注释列表与回跳、生词本/查词历史、朗读后台续播与更细语速、阅读统计周/月趋势。
- [x] **批次 3（2026-12-22）：书库体检、同步完善与书单增强**：书库体检（重复/多格式归组、失效文件文件夹批量重定位、存储与缓存清理）；WebDAV 同步扩展智能书架（含删除墓碑合并）与界面外观偏好（主题/布局，按 updatedAt 取新），同步记录保留最近 10 条并展示成功/失败与双向更新，失败后状态刷新；主题书单「仅同格式算已有」开关、搜索/详情磁盘缓存（TTL 10/30 分钟）、强制刷新与失败回退。新增 `test/library-health.test.js`、`test/appearance.test.js`、`test/prefs-sync.test.js`、`test/booklist-cache.test.js` 与 `npm run test:health`、`npm run test:prefs-sync`；`npm test` 542 项（541 通过 / 1 跳过）。未做：逐条冲突手动选择、书单收藏/我的书集与排序参数、按页增量拉取、Calibre 无线连接与 KOSync。
- [x] **MOBI / AZW3 自动转换后阅读 + 书库监视目录自动入库**（2026-12-22）：点击阅读自动复用/启动 EPUB 转换并轮询完成打开，失败给出明确原因与备选路径；设置 → 诊断与本地数据新增「书库自动入库」，支持最多 10 个监视目录、复制/关联模式、6 秒轮询、去重与状态展示；`test/library-watch.test.js`、`npm run test:auto-convert` 通过。
- [x] **WebDAV 同步阅读进度、书签、笔记与设置**（2026-12-22）：远端 `.booknest-reading.json`，合并策略（进度取新、书签/笔记并集取新版本、状态/设置取新）、etag 冲突重试、保存后防抖 + 启动/保存配置自动同步、设置中心「阅读数据同步」状态与按钮、SSE 通知前端刷新；`test/reader-sync.test.js` 双设备集成测试通过。
- [x] **书库阅读分类（未读/阅读中/已读）与收藏**（2026-12-22）：默认全部显示；快捷筛选条按未读/阅读中/已读/收藏检索；详情与更多菜单可手动打分类标签和收藏；收藏状态随阅读数据 WebDAV 同步；`npm run test:reader` 等回归通过。\n- [x] **阅读状态 / 继续阅读 / 划线批注 / 本书搜索**（2026-12-22）：阅读状态（在读/想读/已读）与书库徽标、筛选、详情切换、搜索页「继续阅读」卡片；阅读器四色划线、写想法、笔记页签（编辑/删除/跳转/点击高亮定位）；目录面板内全书搜索（跨章跳转、命中高亮、回车逐条）；`npm test` 463 项与 `npm run test:reader` 通过。
- [x] **阅读器横向分页 + 浮窗阅读重设计**（2026-12-22）：阅读器改为按页排布（上一页/下一页、点击左右 30% 翻页、中间 40% 沉浸模式、触摸滑动/滚轮/键盘）；修复浮窗内透出底层页面残影文字；浮窗改为手机大小但不带手机外壳的独立阅读窗（Electron 为无边框可置顶可拖边角缩放的真实窗口，浏览器预览为可拖动/四角缩放/记住尺寸的页内窗口，置顶开关、底色与窗口不透明度在阅读器 Aa 面板内）；`npm run test:reader` 覆盖分页、翻页、书签、恢复、浮窗形态/置顶/缩放/切换。未在桌面真实窗口中运行验证 Electron 原生浮窗窗口（仅语法检查与预览 fallback 实测）。
- [x] 可访问性走查（2026-12-22）：新增 `scripts/check-a11y.mjs`（`npm run test:a11y`）覆盖地标语义、8 视图可访问名称/图片 alt/重复 ID/对话框命名、书库详情与确认对话框焦点进入 + Esc 回焦、阅读器键盘路径与焦点圈、搜索错误 aria 关联；对比度沿用 `test:ux` 明暗×3 视图 0 违规；表单错误态规范写入 `docs/DESIGN_SPEC.md` §7.3。
- [x] 视觉回归基线（2026-12-22）：新增 `scripts/check-visual.mjs`（`npm run test:visual` / `npm run baseline:visual`），`docs/visual-baseline/` 入库 14 张截图（搜索默认/空结果、书库网格有数据/空态、设置、阅读器 × 明暗 + 组件对照页），reduced-motion 固定视口 0.00% 差异；超出 0.4% 阈值失败并输出 `test-results/visual-current/`。
- [x] **书源信任文案**（2026-12-22）：`SECURITY.md` 新增「站点地址与书源信任」章节（说明 `unknown` 放行、无法重签名单、Cookie 存放位置与跳转提示）；设置页站点地址下方新增提示「请只填写你信任的站点：登录时账号与密码会提交到该地址，自配站点不在内置核验名单内。」
- [x] 旧底版残留处理（2026-12-22）：`android/` 旧品牌客户端与 `scripts/check-android-login.mjs` 已从当前树移出（保留在 Git 历史中，README 标注 Android 内容为上游历史信息）；`docs/UI_REDESIGN_PROPOSAL.md`、`layout-preview.html` 保留作参考。
- [x] 文档二次同步（2026-12-22）：README 更新本地定制说明、登录入口（应用内登录窗口/网页模式回退）、内置名单不再在线更新、开发环境无需系统 Chrome 与上游 Android 历史说明；`docs/ACCEPTANCE_CHECKLIST.md` 记录自动化验收与手测项。

## 五、设置中心与信息架构（2026-12-22 已完成）

- [x] **设置中心改版**（提交 `b82a5ea`）：`#view-settings` 改为分组侧栏（账户与连接 / 使用偏好 / 数据与支持）+ 搜索 + 实时状态小字 + 卡片式表单 + 主题预览卡；修复只靠 ID 与旧样式的所有回归；分区记忆（`localStorage['booknest.settingsSection']`）与设置项快速检索（浮层结果、回车/点击跳转、自动展开折叠面板、Esc / 点外部关闭）。
- [x] **AI 配置并入设置 + 侧栏快速入口**（提交 `2382a7c`）：移除主导航「工具 → AI 配置」与 `#view-ai`；设置侧栏新增「智能工具 → AI 配置」（四个子页签 `[data-ai-settings]` 原样保留，`.ai-subnav` 胶囊页签 + 卡片），`zlib:open-ai-settings` 事件与 MCP 弹窗/转换对话框入口改为跳转设置对应子页签；`.sidebar-note` 在状态与书单提醒之间新增 `#ai-quick-entry`（停留 AI 分区高亮，AI 已配置或启用 MCP 时显示小圆点）；设置导航新增 AI 状态徽标。`ai-local.js` 的可见性判断改为沿祖先 `hidden` 检查。
- [x] **书桌摘要与流水线布局**（提交 `2382a7c`）：`#desk-summary` 从推荐页移到「搜索书籍」顶部，进入搜索/设置时刷新汇总；`#pipeline` 仅在 `body[data-view="queue"]` 显示，其余视图隐藏（≤1024px 原隐藏策略保留）。
- [x] **设置中心 UI 回归**：新增 `scripts/check-settings.mjs`（`npm run test:settings`，自建演示服务 + 无头浏览器），覆盖设置七分区切换、分组导航、主题预览卡与持久化、分区记忆、设置搜索跳转/展开/关闭、AI 快速入口及四子页签、书桌摘要位置、流水线仅队列、1280/1100/900/390 无横向溢出，已通过。
- [x] **修复两个旧 UI 脚本**：`scripts/check-appearance.mjs` 更新为当前主题令牌（浅色 `#f6f1e7` / `--accent-fill #a8500f`，暗色 `#c9963f` / `--accent #dfae5b`），等待 0.2s 主题过渡后再采样对比度，适配移动端品牌横排布局，并把「AI 配置」加入设置分区检查，已通过；`scripts/check-result-views.mjs` 在测试状态中固定为未绑定账号、不依赖 live 账号，演示实例（`TEST_ORIGIN=http://127.0.0.1:3211`）下通过。
- [x] **文档同步**：`LOCAL_CHANGES.md` / `NEXT_STEPS.md` 已补记本阶段改动与脚本运行约定（`check-appearance` / `check-result-views` 需在演示实例上运行）。

## 六、UX 审查与 P0/P1 修复（2026-12-22 已完成）

- [x] **体验审查**：`docs/UX_AUDIT_2026-12-22.md`（一次实测审查，P0 × 6 / P1 × 11 / P2 × 8，每条含位置、影响、建议与验收标准）。
- [x] **P0 批次**（提交 `6619df4`）：移除硬编码旧域名的「绑定 z站地址」、`api()` 错误归一化、错误 toast 改为 alert/可关闭/不覆盖/焦点归还、断线横幅吸顶 + 重试 + 离线拦截、亮色主题 `--quiet` 对比度修复、下载/额度暂停后额度自动刷新。
- [x] **P1 批次**：登录状态术语统一为「已登录」、首屏主题脚本 `theme-init.js`、搜索骨架 + 停止搜索、书单详情与书库错误重试、字段级内联校验（账号邮箱 / 站点地址 / 下载目录）、关键辅助字号 ≥11px、统一确认对话框 `confirm-dialog.js`（迁移 10 处原生 `confirm()`）、大书单 >20 本确认（含「先下载前 10 本」）、设置搜索 combobox 键盘与高亮/清除、搜索页签关闭按钮键盘可达、移动端 40px 触控热区。
- [x] **回归**：`npm run test:ux`（`scripts/check-ux.mjs`，14 组断言）新增；既有 UI 脚本同步并通过；`npm test` 457 项（456 通过 / 1 跳过）。
- [x] **P2 打磨（2026-12-22）**：移动端书桌摘要折叠为 ≤56px 摘要条并可展开持久化；toast 在 ≥1360px 避让右栏且反馈规范写入设计规范；设置主表单 dirty 提示/未修改禁用保存/草稿保留/已保存状态；搜索空输入内联提示与 aria 关联；书库详情统一模态与 aria-expanded；主操作按钮文字进行态（保存/检测/测试/读取）；搜索/书库/右栏/书单空态行动按钮；语义 token 收口与 `docs/components-preview.html` 对照页。回归：`npm run test:p2`。

## 七、打包发布（2026-12-22 完成 Windows 验证包）

- [x] 补齐 `.local` 运行时：PDF OCR（本机安装 64 位 Python 3.11.9 到 `.local/python311`，`ZLIB_PDF_BUILD_PYTHON` 指向它）、llama.cpp b12683（校验固定归档 SHA-256）、libmobi 0.12 / Zig 0.14.1（用官方 0.14.1 工具链按脚本参数编译 `mobitool.exe`，写 `build.json` 标记）、Epub3-Kindle 0.5.2。
- [x] `npm run desktop:make -- --arch=x64` 产出安装包：`out/make/squirrel.windows/x64/BookNest-Setup.exe`（333,648,384 字节，未签名）与 `booknest_local_library-1.2.0-full.nupkg`；版本 `1.2.0`、产品名 BookNest、图标/appId 与随包运行时（pdf-ocr / kindle-runtime / epub3-kindle / llama-runtime / skills）核对通过；`scripts/check-desktop-artifacts.mjs --smoke` 通过（含隔离冒烟）。
- [x] 发布检查：版本号 1.1.18 → 1.2.0（`package.json` / `package-lock.json`）、新增 `docs/RELEASE_1.2.0.md` 与 `docs/PROVENANCE.md`（来源与 MIT 授权核对）、README 更新、`npm run release:check` 通过（修复失效文档链接、测试中的演示 token URL、移除误跟踪的 `desktop-app-recommend.miora` 并加入 `.gitignore`）。
- [x] 同步前脱敏：移除文档/预览页中的真实站点域名与账号邮箱（`docs/LOCAL_CHANGES.md`、`docs/NEXT_STEPS.md`、`docs/UX_AUDIT_2026-12-22.md`、`docs/layout-preview.html`、`test/account.test.js`、`scripts/check-backup.mjs`、`scripts/check-ux.mjs`），确认已跟踪文件无站点地址/个人邮箱；`.data/`、`.local/`、`downloads/`、`out/`、`release/` 均不进入发布包。
- [x] 安装版启动修复（2026-12-22 用户反馈）：后台预览模式（`BOOKNEST_SERVER_ONLY=1`）改用独立 Electron 配置目录 `BookNest Local Library Preview`，不再占用安装版 `BookNest Local Library` 的单实例锁；实测预览运行在 3210 时，点击安装版根启动器/桌面快捷方式可正常启动并同时运行。Squirrel 安装器保持一键自动安装到 `%LOCALAPPDATA%\booknest_local_library`（无安装目录选择）。
- [x] GitHub 同步：仓库 `https://github.com/aimajuly/booknest`（公开）；推送干净导出并创建 `v1.2.0` 发布（安装包、源码 ZIP、SHA256SUMS）。
- [ ] macOS DMG 构建与验收（需 macOS 主机）。

## 八、1.2.0 发布后问题修复与 NSIS 安装包（2026-12-23 完成）

- [x] **阅读器返回键点不动**（用户反馈）：桌面端阅读器/模态层打开时底层顶栏与侧栏取消 `app-region: drag`，阅读器顶栏设为可拖动区、按钮恢复 `no-drag`；README 截图流程与真实鼠标点击验证通过（`scripts/check-desktop.mjs` 增加拖拽区断言）。
- [x] **大体积 EPUB 打不开**（用户反馈《剑来》「正文结构过于复杂」）：阅读模式放宽章节（5000）/正文节点（300 万）/插图（4000 张、96 MB）配额；插图不再内联 base64，改为 `/api/reader/asset/:bookId/:name` 同源按需加载与 2 本书 LRU 缓存；`test/reader.test.js` 同步更新。
- [x] **偶发「无法连接本地服务」误报**（用户截图）：服务端 `keepAliveTimeout` 65 秒、`headersTimeout` 66 秒避免默认 5 秒回收与连接池复用竞态；前端 `api()` 对 GET 请求首次网络错误自动重试一次。
- [x] **自定义安装路径**（用户要求）：新增 `desktop/electron-builder.yml` 与 `npm run desktop:nsis`，NSIS 安装向导（`oneClick: false`、`allowToChangeInstallationDirectory: true`）支持自选安装目录；`scripts/check-desktop-artifacts.mjs` 支持校验 NSIS 安装包与随包资源；`/S /D=自定义目录` 静默安装并启动验证通过。
- [x] **全量回归与修复**：见 [REGRESSION_2026-12-23.md](REGRESSION_2026-12-23.md)；修复备份测试清理竞态、`reader-plus` 助手响应等待竞态，更新 `check-ui` / `check-appearance` 过时断言；`npm test` 542 项（541 通过 / 1 跳过），全部回归脚本通过。

## 九、书库删除、已入库判定与重复入库修复（2026-12-23 完成）

- [x] **书库删除书籍**：单本书右键菜单与详情对话框新增「移出书库…」；回收站处理支持所选含缺失文件（缺失的直接移出记录），不再整体报错；界面反馈移出/移入回收站/缺失/保留数量。
- [x] **已入库判定调整**：书名/文件名关键词重合计为已入库（`src/library-match.js`，含续作保护与短书名作者规则），主题书单默认剔除并提示「其中 N 本按名称相近认定」，已入库行提供「仍要下载」确认后强制重新下载（`force: true`，不产生重复书库记录）。
- [x] **移动文件后重新导入**：按内容摘要或缺失记录名称重新关联原记录并保留进度/标签/任务历史；启动自动合并历史缺失重复记录（用户书库副本 48 → 44 本）。
- [x] **验证与打包**：`test/library-match.test.js` 6 项、`npm test` 548 项通过；相关 UI 回归通过；NSIS 安装包重建（263,321,947 字节，SHA-256 `8595b78e…b96a14`）；详情见 [FIXES_2026-12-23_LIBRARY.md](FIXES_2026-12-23_LIBRARY.md)。

## 十、浮窗置顶全屏游戏修复（2026-12-23 完成）

- [x] **浮窗在全屏游戏下被盖住、Alt+Tab 切不回来**：`desktop/main.js` 在置顶期间每 650ms 重新 `setAlwaysOnTop(true, 'screen-saver')` + `moveTop()`（不抢焦点），并在 `blur` / `focus` / `show` / `restore` 时立即重抬、失焦 220ms 后补抬；取消置顶即停；`setSkipTaskbar(false)` 并在任务栏/Alt+Tab 中使用「书名 · 浮窗阅读」标题。
- [x] **验证**：模拟置顶游戏窗口 Z 序测试（修复前被盖住，修复后打开/点击游戏/获焦均保持在上，取消置顶回落、重新置顶恢复）；打包版 `BookNest.exe` 复测一致；`test:desktop-float`、`test:desktop`、`npm test` 548 项通过；详情见 [FIXES_2026-12-23_FLOAT.md](FIXES_2026-12-23_FLOAT.md)。
- [ ] 独占全屏（Exclusive Fullscreen）游戏无法被普通窗口覆盖，属系统限制；改用无边框/窗口化全屏即可。

## 十一、Alt+Tab 测试夹具窗口清理（2026-12-23 完成）

- [x] **排查**：Alt+Tab 中 `Download fixture` / `Pagination 101` / `测试书单` / 空白窗口来自回归测试夹具页，非安装版 BookNest；根因是 Edge 150+ new headless 模式在 Windows 创建隐藏 Edge 窗口并被 Win11 Alt+Tab 列出。
- [x] **修复**：新增 `scripts/test-browser-path.mjs`，无头测试默认改用本地 Playwright `chromium-headless-shell`（不创建窗口）；`launch-browser.mjs` 与 10 个直接调用 `resolveBrowser` 的脚本接入；`check-visual` / `check-a11y` 保留系统 Edge；详见 [FIXES_2026-12-23_ALT_TAB_WINDOWS.md](FIXES_2026-12-23_ALT_TAB_WINDOWS.md)。
- [x] **验证**：运行中监控新增窗口 0 个；全部 UI/Provider 回归通过；`test:visual` 14 张基线一致；`npm test` 548 项通过；已清理 3210/3211 临时实例与残留进程。
