# Gemini Image Downloader Pro

[English](#english) | [中文](#中文)

---

## <a name="english"></a> English

### Overview
Gemini Image Downloader Pro is a browser extension designed to automatically detect and download full-resolution images generated during your conversations with Google Gemini.

### Features
*   **Automatic Detection:** Intercepts image requests within the Gemini interface and presents a download prompt.
*   **Full-Resolution Downloads:** Uses clever network interception to retrieve the highest available resolution, avoiding low-quality previews.
*   **Clean & Save (Watermark Removal):** Allows users to crop out watermarks from the generated images. Features intelligent centering and edge-alignment based on user-selected aspect ratios (1:1, 3:4, 16:9, etc.).
*   **Modern UI:** A non-intrusive, floating UI rendered in an isolated Shadow DOM to ensure stability and avoid conflicts with Gemini's native styles.
*   **Customizable Defaults:** Allows you to save your preferred aspect ratio and alignment directly from the prompt.

### How It Works (Data Flow)
1.  **Network Interceptor (`inject.js`):** Injected directly into the page context, this script overrides `window.fetch` to intercept image requests without breaking normal page functionality. When an image is detected, it broadcasts an event.
2.  **DOM Observer (`content.js`):** Works in tandem with the interceptor by observing DOM mutations to catch any images that might load through standard HTML `<img>` tags.
3.  **UI & Processing (`content.js`):** When a new image is found, a prompt appears (encapsulated in a Shadow DOM). If you choose to download or clean the image, the extension calculates the appropriate cropping based on user settings and processes the image locally on an off-screen HTML5 Canvas.
4.  **CORS Bypass & Download (`background.js`):** To avoid Cross-Origin Resource Sharing (CORS) blocks when downloading the image blob, the background script dynamically modifies headers (using `chrome.declarativeNetRequest`) and fetches the image in a headless mode, converting it to a blob and passing it back to the content script for saving via the `chrome.downloads` API.
5.  **Settings (`options.html/js`):** A dedicated settings page allows you to fine-tune the pixel crop values for watermark removal.

---

## <a name="中文"></a> 中文

### 概览
Gemini Image Downloader Pro 是一款浏览器扩展，旨在自动检测并下载在与 Google Gemini 对话期间生成的高分辨率图像。

### 功能特色
*   **自动检测：** 拦截 Gemini 界面内的图像请求并提供下载提示。
*   **全分辨率下载：** 通过网络拦截获取最高可用分辨率，避免下载低质量的预览图。
*   **去水印保存：** 允许用户裁剪生成图像中的水印。基于用户选择的比例（1:1、3:4、16:9 等），支持智能居中和边缘对齐。
*   **现代化 UI：** 非侵入式的悬浮 UI，渲染在隔离的 Shadow DOM 中，确保稳定性并避免与 Gemini 的原生样式冲突。
*   **自定义默认值：** 允许直接在提示框中保存您首选的长宽比和对齐方式。

### 运行机制 (数据链路)
1.  **网络拦截器 (`inject.js`)：** 直接注入到页面上下文中，此脚本重写 `window.fetch` 以拦截图像请求，同时不影响正常的页面功能。当检测到图像时，它会广播一个事件。
2.  **DOM 观察者 (`content.js`)：** 与拦截器协同工作，通过观察 DOM 突变来捕获任何可能通过标准 HTML `<img>` 标签加载的图像。
3.  **UI 与处理 (`content.js`)：** 当发现新图像时，会出现一个提示框（封装在 Shadow DOM 中）。如果您选择下载或清理图像，扩展程序会根据用户设置计算适当的裁剪，并在离屏 HTML5 Canvas 上在本地处理图像。
4.  **绕过 CORS 与下载 (`background.js`)：** 为了避免在下载图像 Blob 时遇到跨域资源共享 (CORS) 拦截，后台脚本动态修改请求头（使用 `chrome.declarativeNetRequest`），并在无头模式下获取图像，将其转换为 Blob 并传回内容脚本，最后通过 `chrome.downloads` API 进行保存。
5.  **设置 (`options.html/js`)：** 专用的设置页面允许您微调用于去除水印的像素裁剪值。