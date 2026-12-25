# WingsGPT 2.0

轻量级纯静态 Web AI 对话终端，采用工业阅读风界面，支持 OpenAI 兼容接口（自填 API Key / BYOK）、浅色/深色双主题、流式 Markdown 输出、代码高亮与多模态附件上传。

## 在线访问

**[heyemily-ovo.github.io/WingsGPT](https://heyemily-ovo.github.io/WingsGPT)**

## 2.0 更新亮点

- **全新工业阅读风 UI**：参考 [`endfield-ui-skill`](https://github.com/hhikr/endfield-ui-skill) 设计规范全面重构，采用纸墨细线分区、切角可点击控件、`Saira` + `Noto Sans SC` 字体体系、流动等高线底纹与浅色/深色双主题一键切换。
- **自填 API Key（BYOK）与安全加固**：彻底移除源码硬编码密钥；引入 `DOMPurify` 清洗 Markdown 渲染防 XSS；所有 CDN 资源锁定版本并启用 SHA-384 SRI 校验。
- **流式与编辑体验升级**：支持随时停止生成（`AbortController`）、`requestAnimationFrame` 渲染节流、智能滚屏、代码块一键复制、消息复制 / 重新生成 / 编辑重发。
- **附件与本地存储优化**：支持点击选择、拖拽上传与 `Ctrl+V` 粘贴截图；图片前端自动压缩并消除重复存储；支持历史数据自动迁移、导出当前对话 Markdown 与全部记录 JSON。

## 快速开始

### 1. 运行方式

- **在线使用**：直接访问上方 GitHub Pages 链接。
- **本地预览**：推荐在项目目录启动任意静态服务（以完整加载背景等高线 SVG）：
  ```bash
  python -m http.server 8000
  ```
  然后浏览器打开 `http://localhost:8000`（也可直接双击打开 `index.html`）。

### 2. 配置 API Key

1. 点击左上角 **会话** 展开侧边栏，点击左下角的 **接口与数据设置**（未配置时也可直接点击欢迎页的 **立即配置**）。
2. 填入你的 **API Key**、OpenAI 兼容 **接口地址**（支持填写到 `/v1` 或完整的 `/v1/chat/completions`）和 **模型名称**，按需配置上下文条数与系统提示词。
3. 点击 **保存设置** 即可开始对话。密钥与聊天记录仅存于当前浏览器的 `localStorage`，不会上传至任何第三方中转服务。

## 常用交互与快捷键

| 操作 | 说明 |
| --- | --- |
| `Enter` | 发送消息（兼容中文输入法选词不误触） |
| `Shift + Enter` | 输入框内换行 |
| `Ctrl + V` | 在输入框直接粘贴剪贴板截图作为图片附件 |
| 拖拽文件到对话区 | 直接上传图片或代码/文本文件 |
| `Esc` | 关闭当前打开的弹窗或预览 |
| 顶部太阳 / 月亮图标 | 切换完整浅色 / 深色双主题并记住偏好 |

## 项目结构

```text
.
├── index.html                 # 页面结构、顶部命令栏、侧边栏、对话区与弹窗
├── style.css                  # 浅/深双主题样式、工业风组件与响应式布局
├── script.js                  # BYOK 设置、SSE 流式引擎、XSS 清洗、压缩上传与导出
├── assets/
│   ├── favicon.svg            # 网站 SVG 矢量图标与品牌徽记
│   ├── favicon-32.png         # 32x32 PNG 图标回退
│   ├── apple-touch-icon.png   # 180x180 iOS 主屏图标
│   └── contours/
│       ├── contour-a.svg      # 右上背景流动等高线
│       └── contour-b.svg      # 左下背景流动等高线
└── README.md
```

## 技术栈与依赖

- **核心**：纯静态 HTML / CSS / JavaScript（零构建工具、零框架）
- **字体**：Google Fonts `Saira`（可变宽度几何拉丁字体）+ `Noto Sans SC`（思源黑体）
- **前端库**（jsDelivr 锁定版本 + SRI）：
  - `marked@15.0.7`（Markdown 解析）
  - `dompurify@3.2.4`（HTML 安全净化）
  - `highlight.js@11.11.1`（代码语法高亮）
- **托管**：GitHub Pages
