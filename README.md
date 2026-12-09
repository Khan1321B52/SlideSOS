# SlideSOS — 课堂课件应急回答助手

**上课突然被老师点名？把 PDF / PPTX / PPT 课件拖进浏览器，SlideSOS 结合课件上下文与讲稿备注，生成「可直接照着念」的应急口头回答。**

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-black.svg)](LICENSE)
[![Formats](https://img.shields.io/badge/slides-PDF%20%7C%20PPTX%20%7C%20PPT-black.svg)](#核心功能)
[![Browsers](https://img.shields.io/badge/Chrome%20%7C%20Edge%20%7C%20Firefox-MV3%20%2F%20MV2-black.svg)](#安装指南推荐-chrome--edge)
[![Zero Backend](https://img.shields.io/badge/backend-no%20project%20server-black.svg)](#隐私与安全)

> **English Summary:** *SlideSOS* is a zero-backend browser extension (Chrome / Edge / Brave MV3 + Firefox MV2) built for surviving live classroom cold-calls. Drop in any `.pdf`, `.pptx`, or legacy `.ppt` slide deck to get instant **speak-out-loud emergency answers**, advance cold-call question predictions, flowchart/diagram visual region Q&A, full-deck + PPT speaker-notes context injection, and API-key-free shareable teacher prompt presets.

<p align="center">
  <img src="docs/slidesos-ppt-sos.png" alt="SlideSOS 打开 PPTX 流程图课件并在右侧实时生成可照着念的应急口头回答" width="880" />
</p>

---

## 为什么做 SlideSOS？

大学课堂上总有老师酷爱随机点名——而且每位老师的提问套路都不一样：

| 课堂高压场景 | SlideSOS 怎么救场 |
| --- | --- |
| **突然被点名，脑子一片空白** | 点顶栏红色闪电或按 `Shift + P` **「救急回答本页」**：直接输出 **【先说这句稳住】→【展开 2-3 点】→【老师追问怎么接】**，拿到话筒就能念出口 |
| **老师爱点名让人当场讲流程图 / 架构图** | 切到 **「图表 · 流程图 / 架构图拆解」** 预设，框选图表或一键抓当前页，按「总述 → 输入与关键节点 → 输出与意义 → 异常追问」口头输出 |
| **老师爱点名问 PPT 上没写答案的思考题** | 趁老师讲上一页时先点 **「预测点名题」**（搭配 **「留白 · 思考题 / 推导题救场」** 预设），提前扫出本页没写答案的问号与思考题并备好口头话术 |
| **课件是 `.pptx` 或老式 `.ppt`，不想反复转 PDF** | **纯前端零依赖原生解析 `.pptx` 与旧版 `.ppt`**，连老师藏在 PPT 里的 **讲稿备注（Speaker Notes）** 和 SmartArt 流程图文字都会自动注入 AI 上下文 |
| **想和室友 / 班级群共享某位老师的提示词** | 在 **设置 → 老师预设** 点 **「复制分享 JSON」** 发群里（**严格剥离你的 API Key 与接口地址**），同学粘贴即可一键导入 |

---

## 核心功能

- **原生支持 PDF / PPTX / PPT 三种课件格式**
  - **PDF**：基于 [PDF.js](https://github.com/mozilla/pdf.js) 渲染，支持在线 PDF 自动接管与本地拖放。
  - **PPTX**：纯浏览器本地解压解析（基于原生 `DecompressionStream`），还原页面文字、表格、SmartArt 流程图节点、内嵌高清图片，并自动提取 **老师讲稿备注（Speaker Notes）** 显示在每页下方并注入上下文。
  - 如果图形缺失或文字错位，Windows 用户可安装本地转换助手，打开 PPTX 或 PPT 后点击 **「用 PDF 版式查看」**，由本机 LibreOffice 排版并打开 PDF。也可在 PowerPoint 或 LibreOffice 手动导出，再点「打开已导出的 PDF」。普通幻灯片 PDF 通常不含讲稿备注。
  - **旧版 PPT（Office 97–2003）**：内置纯 JS OLE2 二进制解析器，兼容提取中文 UTF-16LE / 英文文字与内嵌 PNG/JPEG 图片。
- **简短的课堂口头回答**
  - 内置 4 套面向课堂场景的预设：**通用 · 点名救急回答**、**图表 · 流程图 / 架构图拆解**、**留白 · 思考题 / 推导题救场**、**专业课 · 文献精读**。
  - 侧栏顶部下拉框一键切换不同老师预设，支持完整增删改与无 Key JSON 分享。
- **零背快捷键、免强制框选**
  - **一键救急回答本页**（顶栏 ⚡ 按钮 / PPT 每页卡片顶部的「救急回答」/ 侧栏大按钮 / `Shift + P`）。
  - **一键预测点名题**（PPT 每页卡片顶部 / 侧栏快捷按钮）。
  - **划词即出浮条**：在 PDF 或 PPT 中划选任意术语，立刻弹出「翻译 / 救急回答」。
  - **框选图表 / 局部公式**（`Shift + S`）：在 PDF 和 PPT 上都能直接框选任意局部区域，松手点 **⚡**（或按 `Enter`）立刻出应急回答，或点 **✓** 发进侧栏自己补充老师的问题。
- **按课件长度提供上下文**
  - 自动模式下，提取文字不超过 6 万字符时提供整份课件文字（含 PPT 讲稿备注）；超过时只提供当前页及前后各 5 页，可能遗漏更远的相关内容。浏览器缓存只减少重复提取，每轮仍会发送上下文；输入 Token 是否按缓存计费取决于模型服务商。
- **主流国内大模型开箱即用 + 一键测试连接**
  - 内置 **DeepSeek、智谱 BigModel（`glm-4v-flash` 识图）、阿里百炼（`qwen-vl-max`）、Moonshot Kimi、硅基流动、OpenAI、OpenRouter、本地 Ollama（免 Key）**，支持在设置里直接点 **「测试连接」** 测通并看延迟。

---

## 安装指南（推荐 Chrome / Edge）

### 方式一：Chrome / Edge / Brave（推荐，30 秒搞定，免认证永久可用）

1. 在本仓库的 [Releases 页面](https://github.com/Khan1321B52/SlideSOS/releases) 下载 `slidesos-chromium.zip` 并解压到一个固定文件夹（不要解压后就删掉）。
2. 地址栏打开扩展管理页：
   - Chrome：`chrome://extensions`
   - Edge：`edge://extensions`
3. 打开右上角（或左侧）的 **「开发者模式 / Developer mode」**。
4. 点击 **「加载已解压的扩展程序 / Load unpacked」**，选中解压出来的文件夹（里面直接包含 `manifest.json`）。
5. *(可选)* 点进扩展「详情」，打开 **「允许访问文件网址 / Allow access to file URLs」**，之后把本地 PDF/PPT 直接拖进浏览器新标签页也会自动用 SlideSOS 打开。

### 方式二：Firefox

- **临时加载体验（正式版 Firefox 免签名，重启后需重新加载）**：
  1. 下载并解压 `slidesos-firefox.zip`。
  2. 地址栏打开 `about:debugging#/runtime/this-firefox` → 点击 **「临时载入附加组件」** → 选择解压目录里的 `manifest.json`。
- **永久安装（Firefox Developer Edition / Nightly）**：
  1. 在 `about:config` 中将 `xpinstall.signatures.required` 设为 `false`。
  2. 直接把 Release 里的 `slidesos-firefox.xpi` 拖进浏览器窗口确认添加即可。

> **提示**：由于 Firefox 正式版强制要求永久扩展经过 Mozilla 官方签名，普通用户更推荐使用上面的 **Chrome / Edge** 方式，30 秒即可免认证永久安装。

---

## Windows 可选安装：用 PDF 版式查看幻灯片

先安装包含 Impress 的桌面版 LibreOffice（默认安装位置），再从 [Releases](https://github.com/Khan1321B52/SlideSOS/releases) 下载并完整解压 `slidesos-windows-helper.zip`。在含 `install.ps1` 的文件夹打开 Windows PowerShell，按浏览器任选一条命令。Chrome / Edge 用户请把 `YOUR_EXTENSION_ID` 替换为 `chrome://extensions` 或 `edge://extensions` 中 SlideSOS 的实际 ID。

```powershell
.\install.ps1 -Browser Chrome -ExtensionId YOUR_EXTENSION_ID
.\install.ps1 -Browser Edge -ExtensionId YOUR_EXTENSION_ID
.\install.ps1 -Browser Firefox
```

安装仅针对当前 Windows 用户。打开 PPTX 或 PPT 后点击 **「用 PDF 版式查看」**，按提示允许扩展与本机程序通信。需要卸载时运行 `.\install.ps1 -Browser Chrome -Uninstall`，将浏览器名替换为实际使用的浏览器。详见[助手安装与排查](native/README.md)。

## 1 分钟配置 AI 模型

安装后点击浏览器工具栏的 **SlideSOS** 图标 → **「打开本地课件」**（或点右上角齿轮）：

| 推荐平台 | 默认模型 | 看图能力（流程图/PPT截图） | 推荐理由 |
| --- | --- | --- | --- |
| **智谱 BigModel** | `glm-4v-flash` | 支持原生识图 | 免费/极低价识图，流程图、架构图、公式与 PPT 截图首选 |
| **阿里百炼 DashScope** | `qwen-vl-max` | 支持原生识图 | 复杂英文图表、公式与大段专业课件识别极准 |
| **DeepSeek** | `deepseek-chat` | 纯文字（自动回退读文字） | 纯文字概念题、留白思考题与口头话术生成性价比极高 |
| **硅基流动 SiliconFlow** | `Qwen/Qwen2.5-VL-72B-Instruct` | 支持原生识图 | 一个 Key 切换多种开源视觉与推理模型 |
| **本地 Ollama** | `qwen2.5vl:7b` | 视本地模型而定 | 无需 API Key，断网/纯本地隐私复习 |

> 填完 API Key 后记得点右侧 **「测试连接」**，看到绿色「连接成功」再点保存。选用纯文本模型时无需关闭识图开关，接口不支持图片时会自动降级为发送提取的页内文本。

---

## 快捷操作一览

| 救场动作 | 页面点击入口 | 默认快捷键 |
| --- | --- | --- |
| 打开本地课件（PDF / PPTX / PPT） | 顶栏文件夹图标 / 弹窗大按钮 / 直接拖入窗口 | — |
| **🚨 一键救急回答本页** | 顶栏红色闪电 / PPT 页头按钮 / 侧栏主按钮 | `Shift + P` |
| **🎯 提前预测点名题** | PPT 页头按钮 / 侧栏快捷按钮 | — |
| **✂️ 框选流程图 / 局部题目** | 顶栏裁剪图标 / 侧栏快捷按钮 | `Shift + S` |
| 划词救急回答 | 划词浮条「救急回答」 | `Shift + E` |
| 划词翻译 | 划词浮条「翻译」 | 轻按并松开 `Shift` |
| 切换当前老师预设 | 侧栏顶部下拉框 | — |

> 所有快捷键均可在 **设置 → 快捷键与交互** 自定义。如某个网页 PDF 暂时想用浏览器原生阅读器，在网址后加 `#slidesos=off` 即可。

---

## 分享某位老师的预设到班级群

1. 打开 **设置 → 老师 / 课程预设**，新建或微调预设（例如「计算机网络 · 协议流程图与抓包分析」）。
2. 点击 **「复制分享 JSON（无 Key）」**，直接粘贴到微信群 / QQ 群。
3. 同学在自己的 **设置 → 老师 / 课程预设** 点 **「导入 JSON」** 粘贴确认，立刻获得同款救场提示词。

<p align="center">
  <img src="docs/slidesos-presets.png" alt="SlideSOS 老师预设管理与无 API Key 分享面板" width="760" />
</p>

---

## 隐私与安全

- 浏览器在本机解析课件、提取文字和裁剪画面。选择「用 PDF 版式查看」时，扩展将本次选中的课件通过 Native Messaging 发送给本机助手，由 LibreOffice 在临时目录中转换并返回 PDF。
- 划词翻译会将选中文字发送给 Google 翻译。AI 问答会把问题、对话记录和所选内容发往设置中的模型接口。自动上下文可能包含整份课件或附近页的文字及讲稿备注；启用识图时还会发送附带的截图。关闭课件上下文后，主动选取的内容仍随问题发送。
- 回答下方的「课件原文」列出能在对应页匹配的引文。点击页码可回到原页。匹配原文不代表回答正确。
- API Key 存在本机 `storage.local`，请求时用于向所配置的接口认证。分享预设不会导出 API Key 或 Base URL。不要把未授权的课件或敏感资料发送给云端服务。
- 网络地址权限用于打开在线课件、自动接管 PDF 以及连接自定义模型地址；本地文件地址权限用于支持打开 `file://` 课件。

---

<details>
<summary>开发者说明：从源码构建与本地调试</summary>

项目零第三方打包依赖（原生 ES Modules），只需 Python 3 即可打出 Chrome/Edge（MV3）与 Firefox（MV2）双端包：

```bash
python3 tools/build.py                 # 构建全部产物至 dist/
python3 -m http.server 8123            # 本地预览 http://127.0.0.1:8123/pdfjs/web/viewer.html?file=
```

推送 `v*` Git Tag 后会自动触发 `.github/workflows/release.yml` 构建并发布到 GitHub Releases。

</details>

---

## License & 致谢

本项目基于开源项目 [pdf-explainer](https://github.com/NeonAPI/pdf-explainer)（Apache-2.0）进行课堂应急场景二次开发，并扩展了原生 `.pptx` / `.ppt` 客户端解析与阅读器、可分享老师预设及应急口头回答工作流。

Licensed under the [Apache License, Version 2.0](LICENSE). Full attribution details are in [NOTICE](NOTICE).

The bundled [PDF.js](https://github.com/mozilla/pdf.js) (4.10.38) is distributed under the same license — see `pdfjs/LICENSE`.
