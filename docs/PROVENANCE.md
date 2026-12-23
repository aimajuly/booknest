# 来源与署名

BookNest（书巢）本地定制版基于以下开源项目改造，保留原有版权声明与许可证文本：

| 来源 | 说明 | 许可证 |
| --- | --- | --- |
| [lyx5710317/zlibrary-no-public](https://github.com/lyx5710317/zlibrary-no-public)（ZlibraryNo，上游底版） | 桌面应用、书库、下载队列、格式转换、WebDAV、MCP 等基础实现 | [MIT](https://github.com/lyx5710317/zlibrary-no-public/blob/main/LICENSE)（见本仓库 `LICENSE`） |
| [lcyy052/Zlib-downloader-public](https://github.com/lcyy052/Zlib-downloader-public/tree/7ab047e6436e9f61d8597823987aa5a6f44ed1f9) | 早期下载引擎基线（`7ab047e`） | [MIT](https://github.com/lcyy052/Zlib-downloader-public/blob/7ab047e6436e9f61d8597823987aa5a6f44ed1f9/LICENSE) |

### 二次修改授权核对（2026-12-22）

- 上游仓库 `lyx5710317/zlibrary-no-public` 当前公开可见、未归档，GitHub 标注许可证为 **MIT**；其 `LICENSE` 与本仓库 `LICENSE` 一致（`Copyright (c) 2026 Z-Library Local Library contributors`）。
- `lcyy052/Zlib-downloader-public` 的 `7ab047e` 基线同为 **MIT**。
- MIT 许可证明确允许「use, copy, modify, merge, publish, distribute, sublicense, and/or sell」，条件是在副本或实质部分中保留版权声明与许可声明。本仓库已保留 `LICENSE`、在 `README.md` 与本文中标注来源，并保留第三方组件的许可与声明（`THIRD_PARTY_NOTICES.md` 及各随包许可文本），满足二次修改与再分发条件。
- 注意：MIT 仅覆盖代码。上游项目与网站内容、电子书、封面、商标及第三方服务的权利不随代码许可授予；本项目为非官方修改版，不代表上游或 Z-Library 官方。

`LICENSE` 保留上游版权声明与完整 MIT 许可文本；`THIRD_PARTY_NOTICES.md` 列出 Electron、PDF.js、pdfjs-dist、node-unrar-js、RapidOCR、PyInstaller、libmobi、Epub3-Kindle、llama.cpp 等第三方组件及其许可证。其中 libmobi（LGPL-3.0-or-later）、unrar（仅解压用途）等组件按各自许可证单独遵守，不因本项目 MIT 许可而改变。

## 本定制版的主要改动

- 品牌与界面：书巢 BookNest 双主题、分组侧栏、书桌摘要、任务流水线、设置中心改版与可访问性改进。
- 站点与下载：Electron 内置 Chromium 站点引擎（不依赖系统 Chrome/Edge）、应用内登录窗口、书源由用户自行填写、镜像域名跳转提示、下载失败原因与断点续传/重试（不重复占用当日额度）、主题书单与书单缓存。
- 阅读器：EPUB / TXT / FB2 / PDF / CBZ / CBR 阅读、横向分页、离线 PDF.js 查看器、语音朗读、划词翻译、AI 读书助手、脚注浮框、划线批注、本书搜索、阅读统计、浮窗阅读与阅读设置（行距、首行缩进 2/4 字符）。
- 书库与服务：标签/书架/智能书架、元数据编辑、全文检索、书库体检、备份恢复与诊断包、OPDS 目录、WebDAV 同步（阅读数据、书架与界面外观）、MOBI/AZW3 自动转换、监视目录自动入库。

## 个人数据说明

本仓库不包含站点地址、账号、密码、Cookie、API Key、签名证书或用户的个人书库数据。运行时的账号、会话、队列、书库与下载文件只保存在本机数据目录（默认 `.data/`），该目录及 `.local/`、`downloads/`、`out/`、`release/` 均不进入版本控制，也不会进入公开的源码导出包。
