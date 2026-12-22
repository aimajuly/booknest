# BookNest 验收清单（批次 1 · 2026-12-22）

本文件记录本轮（UX P2 + 无障碍 + 视觉基线 + 真实环境验收）实际验证过的项目与仍需人工/真机确认的项目。

## 1. 已自动化验证（本机，Windows，Node 22.23.4）

| 范围 | 命令 / 脚本 | 结果 |
|---|---|---|
| 语法检查 | `npm run check` | 通过（包含全部新增脚本） |
| 单元测试 | `npm test` | 522 项：521 通过 / 1 跳过 |
| UX 与对比度 | `npm run test:ux` | 通过：明暗×3 视图对比度 0 违规、错误 toast、断线重连、设置搜索键盘、字段校验、移动端 40px 热区等 |
| P2 打磨八项 | `npm run test:p2` | 通过：摘要折叠/持久化、toast 避让右栏、表单 dirty/草稿/忙态文字/已保存、搜索内联提示、空态行动按钮、书库详情模态与焦点圈、token/组件对照页 |
| 无障碍走查 | `npm run test:a11y` | 通过：地标、8 视图可访问名称/alt/重复 ID/对话框命名、书库详情与确认框焦点进入/Esc 回焦、阅读器键盘翻页与 Tab 焦点圈、搜索错误 aria 关联 |
| 视觉回归基线 | `npm run test:visual` | 通过：`docs/visual-baseline/` 14 张截图与基线差异 0.00%（阈值 0.4%）；更新基线用 `npm run baseline:visual` |
| 阅读器 | `npm run test:reader` / `test:reader-plus` | 通过：横向分页/翻页/目录/书签/划线/搜索/朗读/翻译/统计/助手/脚注浮框/行距缩进/浮窗 fallback |
| 书库与设置 | `test:p0` / `test:settings` / `test:library-cards` / `test:auto-convert` / `test:booklists` / `test:search` / `test:views` / `test:queue-controls` | 通过 |
| 并发重叠 | `node scripts/check-renderer-overlap.mjs` | 通过（已适配 dirty 保存按钮状态） |
| 桌面 Electron | `env -u ELECTRON_RUN_AS_NODE npm run test:desktop` | 通过：菜单、MCP 设置/活动、主题与视图持久化、单实例、导航守卫、演示下载、书库批处理、提醒、退出、队列恢复、渲染进程崩溃恢复；目录选择器通过主进程 `dialog` mock 验证 |
| 桌面原生浮窗 | `env -u ELECTRON_RUN_AS_NODE npm run test:desktop-float` | 通过：独立无边框可缩放窗口、默认 400px 手机宽、默认置顶并可切换、窗口不透明度 0.9、浮窗布局不渲染主侧栏/顶栏、关闭后主窗口可用 |

> 运行 Electron 脚本前需清除本环境中的 `ELECTRON_RUN_AS_NODE=1`（否则 Electron 以 Node 模式启动导致 `_electron.launch` 失败）。

## 2. 需要人工 / 真机 / 外部服务确认

以下项目受本机环境、账号或硬件限制，**尚未在真实链路中重新实测**，建议按需人工过一遍：

- [ ] **真实站点登录与 Cookie 桥接**：打开应用内登录窗口，手动输入账号并完成验证，确认登录会话写回主窗口与搜索/下载；避免使用真实下载额度做大文件测试。
- [ ] **真实 WebDAV 服务**：配置实际坚果云/Nextcloud 等地址测试连接、同步书库与阅读数据、密码修改后的重连。
- [ ] **真实 AI 服务**：配置真实 API Key 后执行划词翻译/读书助手；验证 AI 按钮忙态与未配置提示。
- [ ] **本地转换运行时**：补齐 `.local`（pdf-ocr 需 Python 3.11，本机为 3.13；kindle / epub3-kindle / llama 运行时）后验证 PDF OCR、MOBI/AZW3、EPUB→AZW3 与本地语义模型。
- [ ] **阅星瞳（Xteink）真机传书**：连接设备 Wi-Fi / 热点，验证 `/status`、`/edit` 上传、目录核对与 TXT 编码转换；无设备时为待确认。
- [ ] **Windows 托盘与关闭提示**：托盘图标、最小化到托盘、退出确认对话框的交互。
- [ ] **原生系统目录选择对话框**：`chooseDownloadDirectory` / `chooseWatchDirectory` 已在主进程 `dialog` mock 下通过；真实系统对话框的取消/权限拒绝路径未人工点选。
- [ ] **真实安装包**：`npm run desktop:make` 产出的安装/卸载（Squirrel）、产品名/图标/appId、未签名提示；当前 `.local` 未构建，打包暂缓。
- [ ] **屏幕阅读器与 200% 系统缩放**：自动化已覆盖键盘/焦点/语义与常见断点，建议用 Narrator / NVDA 抽查一次主流程。
- [ ] **真实大文件并发下载与额度自动恢复**：会消耗真实站点每日额度，需在明确额度可用时手测。

## 3. 已知非阻塞事项

- `scripts/check-ui.mjs` 与 `scripts/check-appearance.mjs` 为历史脚本，仍引用改版前的详情菜单项或设置中心「传书」分区，未在本轮重写；当前回归以 `test:p2/a11y/ux/settings/reader/...` 为准。
- 书库网格卡片、搜索/空态、设置、阅读器与组件对照页的视觉基线已入库；后续有意改变样式时需重新运行 `npm run baseline:visual` 并审阅 diff。
- 视觉基线依赖本机 Chromium 字体渲染，跨机器/跨操作系统首次对比可能需要按环境重新生成基线。
