# BookNest（书巢）设计规范文档

> 文档状态：评审稿 v1.0 ｜ 日期：2026-12-21 ｜ 适用对象：设计、前端、测试、产品评审
> 依据来源：本仓库 `public/theme.css`、`public/motion.css`、`public/style.css`、`public/index.html`、`public/app.js`、`src/site-trust.js`、`src/renderer-assets.js`，以及本项目历次改造的已确认决策。

## 0. 文档说明

### 0.1 标注约定

| 标记 | 含义 |
|---|---|
| 【已确认】 | 用户明确拍板的设计决策 |
| 【已实现】 | 在源码中可查证（文件 + 选择器/行号可复核） |
| 【观察】 | 从源码直接读到的现状事实 |
| 【未提供】 | 没有设计输入或资料，不做推断、不编造 |
| 【待确认】 | 需要产品/设计/负责人拍板后才能落地 |

### 0.2 术语表（全文统一）

| 术语 | 定义 |
|---|---|
| 视图（View） | 主内容区的 6 个页面级容器（`.view`，`#view-*`） |
| 分区（Section） | 视图内的成组内容块（如 `.settings-group`、`.panel`） |
| 弹窗（Dialog） | 原生 `<dialog>` 元素实现的模态/非模态窗口（共 7 个） |
| 浮层（Popover） | 侧栏触发的浮出面板（书单提醒、MCP 活动） |
| 提示条（Notice） | 页内状态提示（`.notice`）与全局 Toast |
| 书源（Site） | 用户配置的电子书站点根地址（HTTPS origin） |
| 令牌（Token） | CSS 自定义属性，如 `--accent`、`--bn-radius` |
| 入场动画 | `hidden` 移除后触发的一次性进入动画（300ms） |
| 主题双态 | `light`（书香羊皮纸）与 `dark`（电影感书巢），由 `data-theme` 切换 |
| 底版 | 原始上游项目 `lyx5710317/zlibrary-no-public`（MIT） |

### 0.3 信息源边界

- 本文档只收录：**已落地实现**与**已确认决策**，以及明确标注的**未提供/待确认**项。
- 设计工具源文件（Figma/Sketch）、用户研究、品牌 VI 手册、量化验收指标：**【未提供】**。

---

## 1. 项目背景

- **来源**：BookNest 是在 MIT 许可的底版 `lyx5710317/zlibrary-no-public` 基础上改造而来的独立软件（见仓库 `LICENSE`、`THIRD_PARTY_NOTICES.md`，原版权声明按 MIT 要求保留）。【已确认】【已实现】
- **产品定位**（依据底版 README 与既有实现）：本地电子书书库与下载管理工具，提供搜索第三方站点、导入书单、下载队列、本地书库、WebDAV 同步、离线 PDF OCR、格式转换、Markdown/JSONL 导出、传书（Kindle / 微信读书 / BOOX / CalibreNo 交接）与本机 MCP 能力。【观察】
- **技术形态**：Electron 45 桌面壳 + 本地 HTTP 服务（`src/server.js`，默认 `127.0.0.1:3210`）+ 原生 HTML/CSS/ES Module 渲染层（无前端框架）；另含 Android Kotlin 客户端目录。【观察】
- **本轮改造范围**：品牌从 ZlibraryNo 换为 BookNest（书巢）；界面视觉从"通用蓝色工具风"重构为**双主题书香设计**；新增按钮与页面切换动效；默认书源留空由用户自配。【已确认】

---

## 2. 目标与范围

### 2.1 设计目标

| 目标 | 说明 | 状态 |
|---|---|---|
| G1 品牌一致性 | 全界面、窗口标题、MCP 标识、打包产品名统一为 BookNest | 【已实现】 |
| G2 双主题同精 | light 与 dark 均为独立设计，暗色不是机械反色 | 【已确认】【已实现】 |
| G3 书香气质 | 衬线标题 + 羊皮纸/墨色语义体系，贴合"书巢"定位 | 【已实现】 |
| G4 可访问 | 正文对比度 ≥ 4.5:1、焦点可见、尊重减少动效偏好 | 【已实现】 |
| G5 动效克制 | 统一时长与缓动，只做状态反馈与入场，不干扰效率 | 【已实现】 |
| G6 低风险分层 | 主题与动效各为独立 CSS 层，不改动原有布局与 JS 时序 | 【已确认】【已实现】 |

### 2.2 范围

**在范围内（本轮已交付）**
- 主题令牌层：`public/theme.css`（light / dark 双套 token + 组件视觉覆盖）
- 动效层：`public/motion.css`（按钮四态、视图入场、导航指示器、减少动效）
- 品牌资产：`public/brand-logo.svg`、`public/favicon.svg`；标语
- 资源白名单与页面引用：`src/renderer-assets.js`、`public/index.html`
- 最小 JS 改动：`public/app.js` 中 `task()` 与搜索按钮的 `aria-busy` 标记

**不在范围内（明确不做 / 未做）**
- 信息架构重排（视图与导航结构保持底版原样）【已确认】
- 后端业务逻辑、下载/OCR/MCP 功能实现
- Android 客户端界面视觉重设计（仅随文本替换改了包名/名称，未重新设计）——**【未提供】设计输入**
- 设计工具源文件（Figma 等）——**【未提供】**

### 2.3 成功衡量

- 功能性回归：`npm test` 438 项 → 437 通过 / 0 失败 / 1 跳过（本轮实测）。【已实现】
- 视觉/动效抽样：自写 Playwright（Edge）验证 10/10 通过。【已实现】
- **量化体验指标（任务完成耗时、首屏性能预算、CLS 等）：【未提供】**

---

## 3. 设计原则

综合既有设计技能（ui-design-system：少即是多、克制的奢华、系统性、情绪传达、细节决定品质）与本项目实际决策，确立以下原则：

| # | 原则 | 含义 | 落地证据 |
|---|---|---|---|
| P1 | **双主题对等** | light/dark 分别设计，均满足对比度；暗色不是简单反色 | `theme.css` 两套完整 token；暗色为深墨蓝黑 + 黄铜琥珀 |
| P2 | **内容优先** | 视觉为阅读与书库管理服务，克制阴影与装饰 | 卡片 `0 1px 2px` 轻阴影；标题用衬线建立层级 |
| P3 | **系统化** | 颜色/圆角/间距/动效全部走 token，不散落硬编码 | `--bn-*`、`--paper/--ink/--accent` 等 |
| P4 | **可访问默认** | 4.5:1 对比、可见焦点环、`prefers-reduced-motion`、触屏不粘滞 hover | 实测最低 5.01:1；`motion.css` 减少动效段 |
| P5 | **动效有意义** | 每个动画传达状态（按下/加载/进入/选中），统一时长与缓动 | 动效令牌表（§6.6） |
| P6 | **零网络依赖** | 字体用本地字体栈、图标用内联 SVG sprite，不联网 | `--bn-serif`/`--bn-sans` 本地栈；`icons.svg` |
| P7 | **低风险可逆** | 视觉改动以 CSS 覆盖层实现，不回写原 `style.css`，不动 JS 时序 | 加载顺序 `style.css → theme.css → motion.css` |

---

## 4. 信息架构

### 4.1 整体壳层（App Shell）

```
BookNest 桌面应用
├─ 侧栏 Sidebar（桌面固定左侧；≤640px 变为顶部横排）
│  ├─ 品牌区：logo（brand-logo.svg，454×122）+ 标语两行
│  ├─ 主导航（6 项）：搜索书籍 / 书单导入 / 下载管理 / 我的书库 / AI 配置 / 设置
│  └─ 侧栏备注区：账号状态按钮（待检查账号）、书单提醒（铃铛+未读数）、MCP 活动、应用菜单
├─ 主内容区 Main（6 个视图，同一时刻仅显示一个）
│  ├─ #view-search   搜索书籍
│  ├─ #view-booklist 书单导入
│  ├─ #view-queue    下载管理
│  ├─ #view-library  我的书库
│  ├─ #view-ai       AI 配置（4 个子页签）
│  └─ #view-settings 设置（8 个分区）
└─ 覆盖层
   ├─ Toast（role=status，aria-live=polite）
   ├─ 弹窗 ×7（原生 dialog）
   └─ 浮层 ×2（书单提醒 completion-notices、MCP 活动 mcp-activity-popover）
```

### 4.2 导航与视图映射

| 导航项 | 视图 ID | 关键内容 | 说明 |
|---|---|---|---|
| 搜索书籍 | `view-search` | 搜索页签栏、搜索行、筛选区、结果工具栏、结果区（封面/网格/列表）、分页 | 支持多搜索页签；切走时保存滚动位置 |
| 书单导入 | `view-booklist` | 网站链接导入、粘贴书目/导入文件（`text-import`）、书单匹配确认、书单操作按钮 | 支持读取/停止/暂停/继续/取消 |
| 下载管理 | `view-queue` | 总控面板 `#queue-control-panel`、统计、任务列表、书单下载记录、最近完成/失败复核 | 导航项带 `#queue-count` 计数徽标 |
| 我的书库 | `view-library` | 搜索与筛选、显示切换（封面/网格/列表）、书库结果、书籍详情/导入/转换/传书/CalibreNo 交接弹窗 | 复用库数据 |
| AI 配置 | `view-ai` | 子页签：PDF 默认处理方式 / 本地语义模型 / 自定义 API / MCP 连接 | 页签由 `aria-controls` 关联面板 |
| 设置 | `view-settings` | 分区：账号与站点、下载(含配额恢复)、传书、外观、同步、诊断与本地数据、关于 BookNest | 见 §5.6 |

### 4.3 弹窗清单（7 个）

| 弹窗 ID | 用途 |
|---|---|
| `library-book-dialog` | 书库书籍详情 |
| `library-action-dialog` | 书库条目操作确认 |
| `library-import-dialog` | 导入书籍 |
| `conversion-dialog` | 格式转换 / 导出（含 PDF 预览工作区） |
| `transfer-dialog` | 传书 |
| `calibreno-handoff-dialog` | CalibreNo 交接 |
| `search-book-dialog` | 搜索结果书籍详情 |

---

## 5. 页面 / 模块说明

> 说明：视图骨架与交互逻辑沿用底版，本轮不改结构；以下"设计说明"标注本轮视觉/动效改造的落点。

### 5.1 搜索书籍（`#view-search`）
- **职责**：按书名/作者/ISBN 搜索站点，筛选并选择版本，提交下载。
- **关键区块**：`搜索页签栏`（`#search-tabs`、`#new-search-tab`）→ `搜索行`（`#query`、`#search-submit`、`#toggle-filters`）→ `筛选区`（`#search-filters`）→ `结果工具栏` → `结果区`（`#book-grid`，显示方式三态）→ `分页`。
- **空态**：未搜索时提示输入关键词；空结果为 `#search-empty`。
- **加载态**：搜索按钮文案切为"正在搜索…"并 `aria-busy`（本轮流式 spinner）。
- **设计说明**：标题衬线化；主按钮用书棕/琥珀强调；卡片 hover 轻阴影；入场动画 300ms。

### 5.2 书单导入（`#view-booklist`）
- **职责**：导入网站书单链接或粘贴书目文本，确认匹配结果后下载。
- **关键区块**：`网站链接`与`粘贴书目 / 导入文件`入口；操作按钮：读取书单、停止读取、暂停本书单、继续本书单、取消本书单；`网站下载闸门`（`#website-download-gate`，总队列暂停提示）。
- **设计说明**：`#text-import` 显示时带入场动画；按钮加载态 spinner。

### 5.3 下载管理（`#view-queue`）
- **职责**：总队列控制、并发与进度、书单批次记录、失败复核。
- **关键区块**：总控面板 `#queue-control-panel`（暂停/继续/清理等）、统计 `#queue-stats`、当前任务、最近完成、书单下载记录。
- **状态**：空队列提示；总队列暂停时面板切换警示色（`data-paused=true` / `data-tone`）。
- **设计说明**：主操作按钮强调色；卡片与列表面板统一 `--bn-radius` 12px 圆角与轻阴影。

### 5.4 我的书库（`#view-library`）
- **职责**：管理已导入书籍、转换、导出、传书。
- **关键区块**：搜索/筛选、显示切换（封面/网格/列表，`data-display`）、书库结果列表（`.library-row` / `.library-grid-card`）、书籍详情弹窗、导入与转换弹窗。
- **设计说明**：书封占位使用衬线体（`.library-cover-placeholder`）；卡片 hover 有抬升阴影与强调边；空态提示"下载或导入的书籍会显示在这里"。

### 5.5 AI 配置（`#view-ai`）
- **职责**：配置 PDF 默认处理方式、本地语义模型、自定义 API、MCP 连接。
- **关键区块**：4 个页签（`data-ai-settings`：preference/model/api/mcp）与对应面板（`ai-preference-pane`、`ai-model-pane`、`ai-api-pane`、`ai-mcp-pane`，均为 `.settings-group`）。
- **设计说明**：面板切换时带入场动画；标题与正文遵循 §6 排版。

### 5.6 设置（`#view-settings`）
分区（按页面出现顺序，来源于 `index.html`）：**账号与站点** → **下载**（含"当前队列等待额度"配额恢复选项）→ **传书** → **外观**（界面主题：浅色/暗色）→ **同步**（WebDAV 连接与同步策略）→ **诊断与本地数据** → **关于 BookNest**。
- **设计说明**：主题切换立即生效并持久化（`/api/appearance`）；分区切换带入场动画；危险操作按钮用 `--danger` 语义色。

---

## 6. 视觉规范

> 以下 token 均来自 `public/theme.css`（v1.0）。若与 `style.css` 原值重名，以 `theme.css` 为准（加载在后）。

### 6.1 色彩系统

**核心语义令牌（light — 书香羊皮纸）**

| Token | 值 | 用途 |
|---|---|---|
| `--bg` | `#f6f1e7` | 页面底色（羊皮纸） |
| `--paper` | `#fffdf8` | 卡片/面板表面 |
| `--field` | `#fffefb` | 输入框底色 |
| `--ink` | `#2b2620` | 正文（墨色） |
| `--muted` | `#6f6659` | 次要文字 |
| `--line` | `#e5dccb` | 分隔线/边框 |
| `--control-line` | `#d2c6b2` | 控件边框 |
| `--accent` | `#92400e` | 品牌强调（书棕） |
| `--accent-fill` | `#a8500f` | 主按钮填充 |
| `--accent-ink` | `#ffffff` | 主按钮文字 |
| `--accent-soft` | `#f7ead8` | 强调浅底 |
| `--accent-border` | `#d9b483` | 强调描边 |
| `--sidebar` | `#efe7d8` | 侧栏底色 |

**核心语义令牌（dark — 电影感书巢）**

| Token | 值 | 用途 |
|---|---|---|
| `--bg` | `#101216` | 页面底色（深墨蓝黑） |
| `--paper` | `#191c21` | 卡片/面板表面 |
| `--field` | `#14171b` | 输入框底色 |
| `--ink` | `#ece6da` | 正文（暖白） |
| `--muted` | `#a89f90` | 次要文字 |
| `--line` | `#2c3138` | 分隔线/边框 |
| `--control-line` | `#3d444c` | 控件边框 |
| `--accent` | `#dfae5b` | 品牌强调（黄铜琥珀） |
| `--accent-fill` | `#c9963f` | 主按钮填充 |
| `--accent-ink` | `#1a1409` | 主按钮文字 |
| `--accent-soft` | `#2e2415` | 强调浅底 |
| `--accent-border` | `#6b5227` | 强调描边 |
| `--sidebar` | `#14171b` | 侧栏底色 |

**状态色与辅助色**（两套主题各有定义，均在 `theme.css`）
- `--success` / `--success-bg` / `--success-border`
- `--warning` / `--warning-bg` / `--warning-border`
- `--danger` / `--danger-bg` / `--danger-border` / `--danger-ink`
- `--violet` / `--violet-bg`
- 封面专用：`--cover-base`（含 -1/-2/-3）、`--cover-spine`（含 -1/-2/-3）、`--cover-ink`、`--cover-sheen`、`--cover-detail`

**对比度实测**（WCAG AA 门槛 4.5:1）

| 组合 | Light | Dark |
|---|---|---|
| `--ink` on `--paper` | 14.75:1 | 13.74:1 |
| `--muted` on `--bg` | 5.01:1 | 7.17:1 |
| `--accent` on `--paper` | 6.97:1 | 8.41:1 |
| `--accent-ink` on `--accent-fill` | 5.50:1 | 6.90:1 |

### 6.2 字体与排版

- **标题族** `--bn-serif`：`"Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", Georgia, serif`
- **正文族** `--bn-sans`：`"PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif`
- **等宽** `--bn-mono`：`"SFMono-Regular", Consolas, "Liberation Mono", monospace`
- **字号阶梯**：`--bn-display: clamp(30px, 3.4vw, 40px)`；`--bn-headline: clamp(22px, 2.4vw, 27px)`；`--bn-title: 18px`；`--bn-body: 14px`；`--bn-caption: 12px`
- **字重**：标题 600、按钮 600、正文 400（既有 `style.css` 保留 650 等局部字重）
- **行高**：基础 1.5 左右（既有 body 14px）；标题 `letter-spacing: 0.01em`
- 标题统一使用衬线族（覆盖 `h1–h4` 与 `.panel-title`、弹窗标题、视图标题）。

### 6.3 间距、圆角、栅格

- **间距刻度**：`4 / 8 / 12 / 16 / 24 / 32 px`（`--bn-space-1…8`）。
- **圆角**：语义 token `--radius-sm` / `--radius-md` / `--radius-lg` / `--radius-pill`（映射 `--bn-radius-sm: 8px`、`--bn-radius: 12px`、`--bn-radius-lg: 18px`、`999px`），新组件统一引用语义 token；底版 `--ui-radius: 6px` 仅遗留兼容。
- **间距 / 字号 / 阴影**：`--space-1…6`（4/8/12/16/24/32px）、`--text-2xs…xl`（10/11/12/14/18/22px）、`--shadow-1/2`（对应 `--shadow-light/medium`）；主组件规则优先引用 token，对照样例见 `docs/components-preview.html`（支持 `?theme=light|dark`）。
- **断点（观察自 `style.css`）**：主断点 `1200 / 900 / 640`；另有 `641+`、`1160+`、`1030 / 800 / 740 / 480 / 470 / 420` 等局部断点。≤640px 侧栏转为顶部静态横排。

### 6.4 阴影与层次

| Token | Light | Dark | 用途 |
|---|---|---|---|
| `--shadow-light` | `#4a3a1f0d` | `#00000033` | 卡片静止轻阴影 |
| `--shadow-medium` | `#4a3a1f1a` | `#00000059` | hover 抬升 |
| `--shadow-deep` | `#4a3a1f30` | `#0000008c` | 弹窗/浮层 |

- 弹窗阴影：`0 24px 64px var(--shadow-deep)`；遮罩 `color-mix(in srgb, var(--bg) 72%, #000 28%)` + `backdrop-filter: blur(3px)`。
- 卡片：`1px solid var(--line)` + `0 1px 2px var(--shadow-light)`；hover 时 `0 6px 18px var(--shadow-medium)` + 边框变 `--accent-border`。

### 6.5 图标与品牌资产

- **品牌 logo**：`public/brand-logo.svg`（454×72；双开书 + 巢形弧线 + "BookNest"，不含副标语）。
- **favicon**：`public/favicon.svg`（蓝底圆角矩形 + 白色书本图形）。
- **图标库**：`public/icons.svg`（symbol sprite，通过 `<use href="/icons.svg#id">` 引用）；UI 中无 emoji 图标。
- **标语**：侧栏品牌区两行 —"看书，/ 从此做一个与文字为伍的人。"（`index.html` 品牌区）。
- **底版残留**：`public/brand-logo.png` 仍在目录中但已无引用；桌面打包图标（如 `desktop/app-icon.ico`）与 Android 图标**尚未替换为 BookNest 素材**——**【待确认】/待办**。

### 6.6 动效令牌（`public/motion.css`）

| Token | 值 | 用途 |
|---|---|---|
| `--bn-motion-press` | `90ms` | 按下反馈 |
| `--bn-motion-fast` | `150ms` | hover / 状态色 |
| `--bn-motion-base` | `220ms` | 浮层 / 指示器 |
| `--bn-motion-enter` | `300ms` | 页面入场 |
| `--bn-ease-out` | `cubic-bezier(0.2, 0, 0, 1)` | 标准缓动 |
| `--bn-ease-spring` | `cubic-bezier(0.34, 1.4, 0.64, 1)` | 指示器弹出 |

CSS 加载顺序：`style.css → theme.css → motion.css`（均在 `index.html` 中顺序引入，并登记于 `src/renderer-assets.js`）。

---

## 7. 交互规则

### 7.1 导航与页面切换
- **切换方式**：点击 `.nav[data-view]` → `view(name)` 切换 6 个 `.view` 的 `hidden` 属性（同步），并更新 `.nav.active` 与 `aria-current="page"`。【已实现】
- **入场动画**：`.view:not([hidden])` 触发 `bn-view-enter`（opacity 0→1，`translateY(8px)`→`none`，300ms `--bn-ease-out`）。同一动画也用于 `.settings-group:not([hidden])` 与 `.text-import:not([hidden])`。【已实现】
- **导航指示条**：激活项左侧 3px 竖条，`bn-indicator-in`（opacity + `scaleY(0.2→1)`，220ms `--bn-ease-spring`）。【已实现】
- **不做退出动画（设计取舍）**：视图切换保持同步 `hidden` 语义（`app.js` 多处依赖 `.hidden` 判断当前视图；存在"点击后立即断言可见"的自动化检查），退出动画需异步延迟，故本轮**不做**。【已确认取舍】
- **滚动位置**：搜索视图切走保存、切回恢复；切到搜索页签时恢复各自 `scrollY`（底版逻辑，未改）。【观察】

### 7.2 按钮交互
| 状态 | 规则 | 作用域 |
|---|---|---|
| Hover | `translateY(-1px)` + `0 4px 14px var(--shadow-medium)`；主按钮再加 `0 6px 18px` 强调色 34% 混合阴影 | 仅 `@media (hover: hover) and (pointer: fine)`，触屏不粘滞 |
| Active（按下） | `translateY(0) scale(0.97)`，阴影收为 `--shadow-light`，时长 90ms | 所有按钮，含触屏 |
| Focus-visible | `outline: 2px solid var(--accent)`，`outline-offset: 2px` | 按钮 / 链接 / 输入 / `[tabindex]` |
| Disabled | `opacity: .45`，`cursor: not-allowed`，`transform: none !important`，无阴影 | `:disabled` 与 `[aria-disabled="true"]` |
| Loading | `[aria-busy="true"]`：`cursor: progress`、`pointer-events: none`、`opacity: .82`；`.button` 显示 `::before` 旋转指示（14px，0.7s linear infinite）；非 `.button` 用 `bn-busy-pulse`（0.9s alternate） | `task(button, fn)` 期间自动置位/清除；`#search-submit` 在 `searching` 时置位 |

- 触屏：按钮统一 `touch-action: manipulation`、`-webkit-tap-highlight-color: transparent`。
- 图标按钮（`.icon-button`）、文字按钮（`.text-button`）、导航按钮（`.nav`）均纳入同一过渡基线。

### 7.3 反馈与模态
- **Dialog**：原生 `<dialog>`，打开时遮罩淡入模糊；关闭由浏览器/既有 JS 控制。
- **Toast**：`#toast`（`role="status"` / 错误时 `alert`，`aria-live="polite" / "assertive"`），由既有 `toast()` 控制；宽屏（≥1360px）居中于侧栏与右栏之间的内容区并扣除右栏宽度，不遮挡右栏；底部保留 `env(safe-area-inset-bottom)`。
- **提示条**：`.notice`（左侧 3px 语义色条 + 圆角）。
- **状态点**：`.status-dot` 带 `0 0 0 3px var(--accent-soft)` 光环。
- **反馈方式规范（2026-12-22 固化）**：
  - 一次性短操作结果（复制、已保存、已取消）→ **toast**；成功 toast 自动消失，错误 toast 可关闭、悬停/聚焦暂停、关闭后归还焦点。
  - 与当前视图数据相关、需要持续可见的状态/错误 → **inline notice**（`notice(...)` / `.notice`）；字段校验错误 → **字段级 `.field-error`** + `aria-invalid` + `aria-describedby`。
  - 需要用户明确选择/破坏性操作 → **dialog**（`confirmAction` 或原生 `<dialog>`）。
  - 耗时操作 → 主按钮保持原宽度并显示文字进行态（如「正在保存…」「正在检测…」「测试中…」）+ `aria-busy`；完成后恢复原文案。
  - 设置表单：未修改时保存按钮禁用；修改后显示「有未保存更改」；保存成功禁用并短暂显示「已保存」；切换分区/视图时保留未保存草稿。

### 7.4 主题切换
- 入口：设置 → 外观 → 界面主题（`input[name="appearance-theme"]`），切换后立即写入 `document.documentElement.dataset.theme` 并持久化到 `/api/appearance`。【已实现】
- 过渡：`body`、`.sidebar`、`.panel`、`.card`、`.button`、`input`、`select` 对颜色属性做 200ms 过渡（`--bn-dur`）。

### 7.5 减少动态效果与移动端
- `prefers-reduced-motion: reduce`：入场动画、导航指示器、脉冲、spinner 全部 `animation: none`；hover/active 位移一律禁用；`theme.css` 另含全局 `transition-duration: 0.01ms !important` 兜底。【已实现】
- 触屏 hover 不生效（见 §7.2），按下态仍生效；≤640px 侧栏改为顶部横排导航（底版规则，未改）。

---

## 8. 组件状态

| 组件 | Default | Hover | Active | Focus-visible | Disabled | Loading |
|---|---|---|---|---|---|---|
| `.button` / `.button.primary` | 边框 `--control-line`，主按钮 `--accent-fill` 填充 | 抬升 1px + 阴影（精确指针） | `scale(.97)` 90ms | 2px `--accent` 轮廓 | `opacity .45`、not-allowed、无位移 | `aria-busy="true"` → 旋转指示 + `pointer-events:none` |
| `.button.small` | 小号按钮 | 同上 | 同上 | 同上 | 同上 | 同上 |
| `.icon-button` | 透明底、`--muted` 色 | 背景 `--surface-hover` + 上浮 1px | `scale(.97)` | 轮廓 | 同上 | 脉冲（`aria-busy`） |
| `.text-button` | 无底、`--accent` 文本 | 下划线 + 上浮 1px | `scale(.97)` | 轮廓 | 同上 | 脉冲 |
| `.nav` | `--muted` 文本 | `--surface-hover` 底 + `translateX(2px)` | `scale(.97)` | 轮廓 | 同上 | — |
| 输入框 `input/select/textarea` | 边框 `--control-line`、圆角 8px | — | — | 边框 `--accent` + 轮廓 | `opacity` 由浏览器默认（未自定义） | — |
| 卡片 `.panel` / `.library-row` / `.library-grid-card` | `1px --line`、12px 圆角、轻阴影 | 阴影加重 + `--accent-border` 边 | — | — | — | — |
| 弹窗 `<dialog>` | 18px 圆角、深阴影、毛玻璃遮罩 | — | — | 原生 | — | — |
| 提示条 `.notice` | 左 3px 语义色条、8px 圆角 | — | — | — | — | — |
| 主题切换 | `light` / `dark` 由 `data-theme` 决定 | — | — | 原生 | — | — |

**未定义 / 待补**：
- 输入框错误态（`aria-invalid` 红框 + 错误文案位置）：**【未提供】统一规范**（现有错误多以 `.notice` / toast 呈现）→【待确认】
- 复选框/单选框/开关的视觉规范：沿用底版，本轮未重新定义（**【未提供】**）。
- 进度条 `progress` / 骨架屏：底版样式保留，本轮未涉及（**【未提供】**）。

---

## 9. 约束条件

### 9.1 技术与工程约束
- 无前端框架：原生 HTML + CSS + ES Module；新增样式只能通过新增文件 + `index.html` 引用 + `src/renderer-assets.js` 白名单登记生效。
- CSS 层叠顺序固定：`style.css → theme.css → motion.css`；覆盖需注意选择器优先级。
- 视图切换依赖 `hidden` 属性与 `[hidden]{display:none!important}`；入场动画 keyframe 结尾必须为 `transform: none`（避免长期建立 containing block 影响 `position: fixed` 子元素）。
- 字体为本地字体栈，**不引入网络字体**（离线可用）。
- 资源经本地 HTTP 服务提供并受白名单约束。

### 9.2 测试与验证现状
- 单元测试：`npm test` → 438 项，437 通过，1 跳过（本轮实测）。
- 语法检查：`npm run check` 通过。
- 浏览器自动化：`npm run test:ui` 等脚本**硬编码 Chrome 路径**，当前环境仅 Edge，**无法运行**（底版遗留问题，非本轮改动）；动效验证改用自写 Playwright + Edge 脚本（10/10 通过，临时脚本已清理）。
- 存在"点击后立即断言视图可见"的检查（如 `check-queue-controls.mjs`），是"不做退出动画"的硬约束来源之一。

### 9.3 平台与法律约束
- Windows x64 为第一优先平台（OCR / 本地模型 / Kindle 等内嵌 exe 仅 Windows 打包版提供）。
- MIT 合规：`LICENSE`、`THIRD_PARTY_NOTICES.md`、`public/qwen-model-LICENSE.txt` 的原作者版权声明**不得修改**。
- 外部资源标识（模型名 `qwen35-08b-zlibrary-pdf-reflow`、模型仓库 `zlibrary-no-models`）不得改动，否则下载 404。
- 书源安全模型已调整：`defaultSite = ''`（留空自配）；`requireVerified` 放行"格式合法、非撤销、非可疑"的自配站点（`unknown` 状态 `usable: true`）。**这是设计变更，需评审确认**（见 §10 Q1）。

### 9.4 未提供的约束信息
- 性能预算（首屏、动画帧率、CLS/LCP 目标）：**【未提供】**
- 设计评审流程与签字人：**【未提供】**
- 品牌视觉手册 / 色彩使用禁令：**【未提供】**
- 国际化与多语言规范：**【未提供】**

---

## 10. 待确认问题

| # | 问题 | 现状 | 影响 | 建议负责人 |
|---|---|---|---|---|
| Q1 | **书源信任模型**：放宽 `requireVerified` 允许自配站点的方案是否长期接受？是否需要"确认信任此站点"的显式交互与风险文案？ | 已实现放行（`site-trust.js`），已在对话中标注为设计变更 | 安全与体验权衡；涉及 `SECURITY.md` / README 表述 | 安全评审 + 产品 |
| Q2 | **应用图标资产**：桌面打包图标（`.ico`/`.icns`）、Android 启动图标仍是底版素材；`brand-logo.png` 是否删除 | 仅 UI 内 logo/favicon 已替换 | 安装包/任务栏/移动端品牌一致性 | 设计 + 桌面端 |
| Q3 | **默认主题策略**：当前默认 `light`（`<html data-theme="light">`），是否增加"跟随系统"选项或默认 `dark`？ | 仅 light/dark 两态 | 首次启动观感 | 产品 + 前端 |
| Q4 | **是否要页面退出动画**：当前仅入场动画（原因见 §7.1） | 未做 | 如坚持要，需要改造 `view()` 或引入 View Transitions，涉及测试断言风险 | 前端 + 测试 |
| Q5 | **字体策略**：本地字体栈在 Windows（SimSun/雅黑）与 macOS（Songti/PingFang）渲染差异较大，是否随包内置 Noto Serif SC 子集？ | 本地栈，零网络 | 跨平台一致性 vs 包体增大 | 设计 + 前端 |
| Q6 | **圆角收敛**：`--ui-radius: 6px` 与 `--bn-radius*`（8/12/18）并存，是否统一？ | 并存 | 视觉一致性 | 设计 |
| Q7 | **触控目标尺寸**：移动端是否强制按钮最小 44×44？ | 沿用底版尺寸（`--ui-control-height: 32px` 等） | 移动端可达性 | 设计 + 前端 |
| Q8 | **可访问性等级**：目前仅做了对比度实测，未做完整键盘路径、读屏、axe 扫描；目标等级（AA？）未明确 | 部分验证 | 合规与验收标准 | 产品 + 测试 |
| Q9 | **量化验收指标**：性能预算、动效时长上限、CLS 目标未提供 | 无 | 无法量化验收 | 产品 |
| Q10 | **Android 客户端**：是否纳入 BookNest 视觉体系重设计？ | 仅随文本替换改了包名/显示名 | 范围与工作量 | 产品 + Android |

---

## 11. 下一步推进建议

> **状态更新（2026-12-22）**：本表写于 UI 重构方案落地前，部分事项已完成或已改变前提——**已完成/已解决**：P0-4 品牌图标（`desktop/app-icon.ico|icns|png` 已重绘导出，`public/brand-logo.png` 已清理；Android 未纳入本次范围）；P1-1 脚本浏览器路径（新增 `scripts/launch-browser.mjs`，自动解析本机 Edge/Chrome）；UI 壳层（方案 B）与「主题书单」已落地；桌面端已改为 **Electron 内置 Chromium 站点引擎**（`desktop/site-engine.js`；`npm run preview` 后台预览不再拉起 Edge）。**仍待办**：P0-1 打包验收、P0-2 真实链路冒烟、P0-3 书源信任文案、P1-2/P1-3/P1-4（部分）。最新清单与状态以 `docs/NEXT_STEPS.md` 为准，改造详情见 `docs/LOCAL_CHANGES.md`。

> 排序依据：先解除"无法验证 / 可能阻断发布"的风险，再补可访问性与工程化，最后做锦上添花项。责任角色为建议值，具体人员【未提供】。

### P0（必须，先做）

| ID | 关键任务 | 依赖 | 风险点 | 建议责任角色 | 验收标准 |
|---|---|---|---|---|---|
| P0-1 | **Windows 打包与安装包验收**：`npm run desktop:make` 产出安装包；确认产品名 BookNest | 新品牌应用图标（见 P0-4，可在前先用占位） | 打包环境缺失/未签名；图标仍为底版素材 | 桌面端工程师 | 安装包装出并启动；窗口标题/产品名=`BookNest`；安装/卸载流程正常；录屏或截图存档 |
| P0-2 | **真实模式运行时冒烟**：自配站点 → 搜索 → 入队 → 下载 → 入库 → 导出；另逐项验证 WebDAV / OCR / 格式转换 / 传书 / MCP | 可用的测试站点与账号（用户提供）；Windows x64 | 站点防护/额度限制；内嵌 exe 未验证；自配站点校验新语义 | 测试工程师 + 后端工程师 | 每条链路有通过记录或缺陷单；书源自配（空默认→设置→检索）走通；无未处理异常 |
| P0-3 | **书源信任模型评审**：确认 Q1 结论，更新 `SECURITY.md` / README 的风险说明与使用边界文案 | 无 | 放宽校验引入钓鱼/仿冒站点；文档与实现不一致 | 安全评审 + 产品负责人 | 形成书面结论；如保留放行，给出用户侧风险提示文案与位置；文档同步 |
| P0-4 | **品牌图标资产替换**：桌面 `.ico`/`.icns`、Android 图标、清理无引用 `brand-logo.png` | 设计出图 | 多平台尺寸/圆角适配 | 设计师 + 桌面端工程师 | 所有打包/移动端图标为 BookNest 素材；仓库无未引用旧图残留 |

### P1（高优先级，紧随其后）

| ID | 关键任务 | 依赖 | 风险点 | 建议责任角色 | 验收标准 |
|---|---|---|---|---|---|
| P1-1 | **修复 UI 自动化脚本浏览器路径**：`check-*.mjs` 支持 Edge 或环境变量配置 | 无 | 修复后暴露既有失败项 | 测试工程师 | `npm run test:ui` 等可在仅 Edge 的环境跑通；用法写入文档 |
| P1-2 | **可访问性审计与补全**：键盘走查（6 视图 + 弹窗）、焦点陷阱、`aria-\*`、axe 自动扫描 | 页面稳定 | 现有 `aria` 标注不全；dialog 焦点管理 | 前端工程师 + 测试工程师 | 仅键盘可完成主要流程；0 critical 违规；对比度维持 AA；问题清单关闭或排期 |
| P1-3 | **视觉回归基线**：6 视图 × 2 主题 × 关键状态截图入库，接入 CI/手工对比 | P1-1 | 截图波动（字体/滚动条） | 测试工程师 | 基线截图入库，PR 可 diff；关键状态覆盖空态/有数据态 |
| P1-4 | **字体方案落地**：评估 Q5，若引入随包字体需做子集化与首屏无闪烁（`font-display`） | 设计决策 | 包体增大、加载闪烁、许可审查 | 设计 + 前端 | 三平台（Win/macOS/移动 Web）截图评审通过；首屏无布局跳动 |

### P2（中优先级，择机）

| ID | 关键任务 | 依赖 | 风险点 | 建议责任角色 | 验收标准 |
|---|---|---|---|---|---|
| P2-1 | **动效深化 PoC（可选）**：评估"退出动画"替代方案（如 View Transitions）与入场 stagger | P1-3 | 与"即时可见"测试断言冲突；浏览器兼容 | 前端工程师 | PoC 在保留同步 `hidden` 语义下可跑；给出取舍建议与回滚方案 |
| P2-2 | **Android 客户端视觉对齐**（如 Q10 确认纳入） | 图标资产（P0-4） | 范围大、构建环境未验收 | Android 工程师 + 设计 | 包名/应用名/图标/配色对齐；构建与安装通过 |
| P2-3 | **文档与品牌收尾**：README 品牌文案统一、设计文档入库评审、变更记录 | 无 | 文档与实现漂移 | 产品/文档 + 前端 | 评审签字版本；README/设计文档与实现一致 |
| P2-4 | **表单错误态规范**（补 §8 缺口）：`aria-invalid`、错误文案位置与提示方式 | 设计决策 | 与既有 `.notice`/toast 行为冲突 | 设计 + 前端 | 规范文档 + 至少一个表单落地示例 |

### 关键路径与依赖关系

```
用户确认 Q1（书源信任） ──▶ P0-3 评审结论 ──▶ 文档同步
P0-4 图标资产 ──▶ P0-1 打包验收
P0-2 运行时冒烟（依赖测试账号/站点，可与 P0-1 并行）
P1-1 脚本修复 ──▶ P1-3 视觉基线 ──▶ P2-1 动效 PoC
Q5 字体决策 ──▶ P1-4 字体落地
Q10 范围决策 ──▶ P2-2 Android 对齐
```

### 首要风险（Top 3）
1. **运行时从未真实验证**（下载/OCR/MCP/WebDAV/打包）——静态与单测全绿不等于真实链路可用；必须 P0-2 实机冒烟。
2. **书源信任模型被放宽**——安全语义变化，若无明确确认与提示文案，可能被误用（Q1 / P0-3）。
3. **UI 自动化脚本不可运行**——环境只有 Edge 而脚本硬编码 Chrome，视觉/交互回归缺少自动防线（P1-1 → P1-3）。

---

## 12. 修订记录

| 版本 | 日期 | 变更内容 | 作者 |
|---|---|---|---|
| v1.0 | 2026-12-21 | 首版：汇总品牌改造、双主题视觉、动效与现状约束，整理待确认项与推进建议 | — |
| v1.1 | 2026-12-22 | §11 增加状态更新：登记 Electron 内置引擎、主题书单、图标替换与脚本修复的完成情况；后续清单移交 `docs/NEXT_STEPS.md`，改造详情见 `docs/LOCAL_CHANGES.md` | — |
