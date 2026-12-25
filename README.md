# WingsGPT 2.0

轻量级纯静态 Web AI 聊天助手，支持 OpenAI 兼容接口（自填 API Key / BYOK）、流式 Markdown 输出、代码高亮与多模态附件上传。

## 在线访问

**[heyemily-ovo.github.io/WingsGPT](https://heyemily-ovo.github.io/WingsGPT)**

## 快速开始

1. 直接用浏览器打开 `index.html`（或通过任意静态服务器托管，如 GitHub Pages）。
2. 点击页面右上角的 **⚙️ 设置**，填入你自己的 **API Key**、接口地址（默认 OpenAI 兼容地址）和模型名称。
3. API Key 和对话记录仅保存在当前浏览器的 `localStorage` 中，不会内置在源码里，也不会上传到第三方中转服务。

## 主要特性

- **工业阅读风界面**：参考 `endfield-ui-skill` 设计体系，采用纸墨细线分区、切角可点击控件、宽体几何英文（Saira）配思源黑体（Noto Sans SC）、等高线底纹与浅色/深色双主题一键切换。
- **安全与隐私**：移除前端硬编码密钥；引入 `DOMPurify` 清洗 Markdown 输出防止 XSS；CDN 资源锁定版本并启用 SRI 校验。
- **流式交互体验**：支持 SSE 实时流式输出、随时停止生成（`AbortController`）、`requestAnimationFrame` 渲染节流与智能自动滚屏。
- **富文本与代码**：支持 GFM Markdown、`highlight.js` 语法高亮、代码块一键复制、消息复制 / 重新生成 / 编辑重发。
- **多模态附件**：支持点击选择、拖拽上传和 `Ctrl+V` 粘贴截图；图片前端自动压缩以节省流量与本地存储空间；支持代码/文本文件在线预览与复制。
- **会话与数据管理**：多会话切换、重命名与删除，支持导出单次对话（Markdown）或全部记录（JSON），支持上下文条数与 System Prompt 配置。

## 技术栈

- 纯静态三件套：`index.html` / `style.css` / `script.js`（零构建工具、零框架）
- 前端依赖（jsDelivr 锁定版本 + SRI）：`marked@15.0.7`、`dompurify@3.2.4`、`highlight.js@11.11.1`
- 部署于 GitHub Pages
