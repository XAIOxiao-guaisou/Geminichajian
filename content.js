/**
 * Content Script
 * Injected into Gemini page to intercept image URLs.
 */

(function () {
    'use strict';

    // Configuration
    const CONFIG = {
        MIN_SIZE: 200,            // Reduced to ensure we catch previews (high-res will be downloaded)
        DOMAINS: [
            'googleusercontent.com',
            'gemini.google.com'
        ]
    };

    // State
    const uploadedSet = new Set();
    const processingSet = new Set(); // Track images currently being processed
    let downloadCount = 0;

    // Helper: Clean URL (Removes size params to get Base ID)
    const cleanUrl = (url) => {
        try {
            // Google Image URLs usually end with "=sXXX" or "=wXXX-hXXX".
            // Stripping everything after '=' gets the base ID.
            return url.split('?')[0].split('=')[0];
        } catch (e) { return url; }
    };

    // Helper: Generate Filename
    const getFileName = (url, width, height) => {
        // Default to PNG for high-res google images
        let ext = 'png';

        // Try to detect extension if present in clean part (rare for Google URLs)
        const parts = url.split('/');
        const lastPart = parts[parts.length - 1];
        if (lastPart.includes('.')) {
            const possibleExt = lastPart.split('.').pop().toLowerCase();
            if (['jpg', 'jpeg', 'webp'].includes(possibleExt)) {
                ext = possibleExt;
            }
        }

        const timestamp = new Date().getTime();
        downloadCount++;

        return `Gemini_Image_${downloadCount.toString().padStart(3, '0')}_${width}x${height}_${timestamp}.${ext}`;
    };

    // -----------------------------------------------------
    // Helper: Safe Message Sender (Handles Extension Invalidation)
    // -----------------------------------------------------
    function safeSendMessage(message) {
        return new Promise((resolve, reject) => {
            if (!chrome.runtime?.id) {
                reject(new Error("Extension context invalid (Reloaded)"));
                return;
            }
            try {
                chrome.runtime.sendMessage(message, (response) => {
                    if (chrome.runtime.lastError) {
                        reject(new Error(chrome.runtime.lastError.message));
                    } else {
                        resolve(response);
                    }
                });
            } catch (e) {
                reject(new Error("Extension context lost"));
            }
        });
    }

    // -----------------------------------------------------
    // UI Helper: Download Prompt
    // -----------------------------------------------------
    // -----------------------------------------------------
    // AI Helpers (Path B: WebGPU)
    // -----------------------------------------------------

    // Pre-warm: Signal background on hover
    function preWarmEngine() {
        safeSendMessage({ action: "pre_warm" }).catch(() => { });
    }

    // Pre-process: ImageData -> Uint8Array (8-bit CHW format)
    // Sending Uint8 reduces IPC payload by 75% compared to Float32
    function preprocess(imageData) {
        const { data, width, height } = imageData;
        const uintData = new Uint8Array(width * height * 3);
        for (let i = 0; i < width * height; i++) {
            uintData[i] = data[i * 4];               // R
            uintData[i + width * height] = data[i * 4 + 1]; // G
            uintData[i + (width * height) * 2] = data[i * 4 + 2]; // B
        }
        return uintData;
    }

    // Post-process: Uint8Array [CHW] -> ImageData
    function postprocess(buffer, width, height) {
        const data = new Uint8Array(buffer);
        const imageData = new ImageData(width, height);
        for (let i = 0; i < width * height; i++) {
            imageData.data[i * 4] = data[i];                     // R
            imageData.data[i * 4 + 1] = data[i + width * height];   // G
            imageData.data[i * 4 + 2] = data[i + (width * height) * 2]; // B
            imageData.data[i * 4 + 3] = 255;                     // A
        }
        return imageData;
    }

    // 【修复】：计算绝对精准的相对坐标系遮罩
    function createMask(imgW, imgH, targetX, targetY, cutRight, cutBottom, patchSize) {
        const maskCanvas = document.createElement('canvas');
        maskCanvas.width = patchSize;
        maskCanvas.height = patchSize;
        const mctx = maskCanvas.getContext('2d');

        // 填充黑色（保留区）
        mctx.fillStyle = 'black';
        mctx.fillRect(0, 0, patchSize, patchSize);

        // 【核心修正】：推算水印在 512x512 补丁内的精准相对位置
        const maskX = (imgW - cutRight) - targetX;
        const maskY = (imgH - cutBottom) - targetY;

        // 填充白色（AI重绘区），并向外膨胀 4px 确保吃透水印边缘
        mctx.fillStyle = 'white';
        mctx.fillRect(maskX - 4, maskY - 4, cutRight + 8, cutBottom + 8);

        // 边缘柔化
        mctx.filter = 'blur(3px)';
        mctx.drawImage(maskCanvas, 0, 0);

        const maskData = mctx.getImageData(0, 0, patchSize, patchSize);
        const uintMask = new Uint8Array(patchSize * patchSize);
        for (let i = 0; i < patchSize * patchSize; i++) {
            uintMask[i] = maskData.data[i * 4];
        }
        return uintMask;
    }

    // 【修复】：真正的边缘径向渐变融合，消除方形硬边
    function applyRadialAlpha(ctx, width, height) {
        const grad = ctx.createRadialGradient(width / 2, height / 2, width * 0.35, width / 2, height / 2, width * 0.48);
        grad.addColorStop(0, 'rgba(0,0,0,1)');   // 中心区域 100% 保留 AI 生成内容
        grad.addColorStop(1, 'rgba(0,0,0,0)');   // 边缘区域过渡到透明，露出原图背景

        // 只保留梯度内的像素，实现边缘羽化
        ctx.globalCompositeOperation = 'destination-in';
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
        ctx.globalCompositeOperation = 'source-over';
    }

    function getOrCreateContainer() {
        let container = document.getElementById('gemini-downloader-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'gemini-downloader-container';
            container.style.cssText = `
                position: fixed;
                bottom: 20px;
                right: 20px;
                z-index: 99999;
                display: flex;
                flex-direction: column;
                gap: 15px;
                max-height: 80vh;
                overflow-y: auto;
                pointer-events: none; /* Let clicks pass through empty space */
            `;
            document.body.appendChild(container);
        }
        return container;
    }

    async function showDownloadPrompt(previewUrl, downloadUrl, filename) {
        const container = getOrCreateContainer();

        // Load saved defaults
        const defaults = await new Promise(resolve => {
            chrome.storage.sync.get({
                savedRatio: 'none',
                savedAnchor: 'center'
            }, resolve);
        });

        const card = document.createElement('div');
        card.style.cssText = `
            background: #1e1e1e;
            color: #e3e3e3;
            border: 1px solid #444;
            border-radius: 12px;
            padding: 12px;
            width: 320px;
            box-shadow: 0 8px 16px rgba(0,0,0,0.5);
            display: flex;
            flex-direction: column;
            gap: 10px;
            font-family: 'Google Sans', Roboto, sans-serif;
            pointer-events: auto; /* Re-enable clicks on card */
            animation: fadeIn 0.3s ease-out;
        `;

        // Add styles if not present
        if (!document.getElementById('gemini-dl-styles')) {
            const style = document.createElement('style');
            style.id = 'gemini-dl-styles';
            style.textContent = `
                @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
                @keyframes gemini-shimmer {
                    0% { background-position: -200% 0; }
                    100% { background-position: 200% 0; }
                }
                .gemini-dl-shimmer {
                    background: linear-gradient(90deg, #8ab4f8 25%, #aecbfa 50%, #8ab4f8 75%);
                    background-size: 200% 100%;
                    animation: gemini-shimmer 1.5s infinite linear;
                }
                .gemini-gpu-badge {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    font-size: 10px;
                    color: #34a853;
                    background: rgba(52, 168, 83, 0.1);
                    padding: 2px 6px;
                    border-radius: 4px;
                    margin-left: 8px;
                }
            `;
            document.head.appendChild(style);
        }

        const title = document.createElement('div');
        title.id = 'gemini-dl-title';
        title.style.cssText = "display: flex; align-items: center; font-size: 14px; font-weight: 500; color: #aaa; cursor: help;";
        title.textContent = "New Image Detected";

        // Secret Debug Toggle: Triple click title
        let clickCount = 0;
        title.onclick = () => {
            clickCount++;
            if (clickCount === 3) {
                window._geminiDebug = !window._geminiDebug;
                updateDebugUI();
                clickCount = 0;
            }
            setTimeout(() => clickCount = 0, 500);
        };

        const badge = document.createElement('span');
        badge.className = 'gemini-gpu-badge';

        const resetBtn = document.createElement('button');
        resetBtn.innerText = 'Reset AI';
        resetBtn.style.cssText = "display:none; margin-left:8px; font-size:10px; padding:2px 4px; border:1px solid #f44336; color:#f44336; background:transparent; border-radius:3px; cursor:pointer;";
        resetBtn.onclick = (e) => {
            e.stopPropagation();
            safeSendMessage({ action: "ai_clear_blacklist" }).then((res) => {
                resetBtn.innerText = 'Cleared!';
                setTimeout(() => {
                    resetBtn.innerText = 'Reset AI';
                    location.reload();
                }, 1000);
            }).catch(() => {
                resetBtn.innerText = 'Error (Reload Page)';
            });
        };

        function updateDebugUI() {
            if (window._geminiDebug) {
                badge.innerHTML = '● DEBUG MODE ON';
                badge.style.color = '#f4b400';
                resetBtn.style.display = 'inline-block';
            } else {
                badge.innerHTML = '● 100% Local AI (GPU)';
                badge.style.color = '#34a853';
                resetBtn.style.display = 'none';
            }
        }
        updateDebugUI();

        title.appendChild(badge);
        title.appendChild(resetBtn);

        const img = document.createElement('img');
        img.src = previewUrl;
        img.style.cssText = `
            width: 100%;
            height: auto;
            max-height: 200px;
            object-fit: contain;
            border-radius: 6px;
            background: #000;
            border: 1px solid #333;
        `;

        const btnGroup = document.createElement('div');
        btnGroup.style.cssText = "display: flex; gap: 10px; justify-content: space-between; align-items: stretch; margin-top: 10px;";

        // Left Column: Dismiss & Close All
        const leftColumn = document.createElement('div');
        leftColumn.style.cssText = "display: flex; flex-direction: column; gap: 4px; justify-content: center;";

        const btnCancel = document.createElement('button');
        btnCancel.textContent = "Dismiss";
        btnCancel.style.cssText = `
            padding: 4px 12px;
            border: none;
            background: transparent;
            color: #aaa;
            border-radius: 12px;
            cursor: pointer;
            font-size: 11px;
            transition: background 0.2s;
            text-align: center;
        `;
        btnCancel.onmouseover = () => btnCancel.style.background = '#333';
        btnCancel.onmouseout = () => btnCancel.style.background = 'transparent';
        btnCancel.onclick = () => closeCard();

        const btnCloseAll = document.createElement('button');
        btnCloseAll.textContent = "Close All";
        btnCloseAll.style.cssText = `
            padding: 4px 12px;
            border: none;
            background: transparent;
            color: #d93025;
            border-radius: 12px;
            cursor: pointer;
            font-size: 11px;
            transition: background 0.2s;
            text-align: center;
        `;
        btnCloseAll.onmouseover = () => btnCloseAll.style.background = '#3c4043';
        btnCloseAll.onmouseout = () => btnCloseAll.style.background = 'transparent';
        btnCloseAll.onclick = () => {
            document.dispatchEvent(new CustomEvent('GeminiCloseAll'));
        };

        leftColumn.appendChild(btnCancel);
        leftColumn.appendChild(btnCloseAll);

        // Right Group: Clean & Download (Vertical centering with left column)
        const rightGroup = document.createElement('div');
        rightGroup.style.cssText = "display: flex; gap: 10px; align-items: center;";

        const btnDownload = document.createElement('button');
        btnDownload.textContent = "Download";
        btnDownload.style.cssText = `
            padding: 8px 16px;
            border: none;
            background: #8ab4f8; /* Google Blueish */
            color: #202124;
            border-radius: 18px;
            cursor: pointer;
            font-size: 13px;
            font-weight: 600;
            transition: background 0.2s;
            height: 36px; /* Explicit height to match stack */
            display: flex; align-items: center;
        `;
        btnDownload.onmouseover = () => btnDownload.style.background = '#aecbfa';
        btnDownload.onmouseout = () => btnDownload.style.background = '#8ab4f8';
        btnDownload.onclick = async () => {
            const originalText = btnDownload.textContent;
            btnDownload.textContent = "Requesting...";
            btnDownload.style.opacity = "0.7";

            try {
                await safeSendMessage({
                    action: "download",
                    url: downloadUrl,
                    filename: filename
                });
                btnDownload.textContent = "Done";
                setTimeout(() => {
                    if (document.body.contains(card)) closeCard();
                }, 1000);
            } catch (e) {
                console.error("Download failed:", e);
                if (e.message.includes("Extension context") || e.message.includes("disconnected")) {
                    btnDownload.textContent = "请刷新页面";
                    btnDownload.style.background = "#d93025";
                    title.textContent = "Extension Updated - Please Refresh Page";
                    title.style.color = "#d93025";
                } else {
                    btnDownload.textContent = "Failed";
                    setTimeout(() => btnDownload.textContent = originalText, 2000);
                }
                btnDownload.style.opacity = "1";
            }
        };

        // Create UI Controls for Ratio and Anchor
        const controlGroup = document.createElement('div');
        controlGroup.style.cssText = "display: flex; flex-direction: column; gap: 8px; margin: 5px 0;";

        // 比例选择
        const ratioRow = document.createElement('div');
        ratioRow.style.cssText = "display: flex; gap: 5px; flex-wrap: wrap;";
        const ratios = [
            { label: '原图', val: 'none' },
            { label: '1:1', val: '1' },
            { label: '3:4', val: '0.75' },
            { label: '4:3', val: '1.33' },
            { label: '16:9', val: '1.7777' }
        ];
        let selectedRatio = defaults.savedRatio;

        // Helper to update active state
        const updateChips = (container, selectedVal) => {
            Array.from(container.children).forEach(c => {
                if (c.dataset.val === selectedVal) {
                    c.style.background = container === ratioRow ? '#1a73e8' : '#34a853';
                    c.style.color = '#fff';
                } else {
                    c.style.background = '#333';
                    c.style.color = '#aaa';
                }
            });
        };

        ratios.forEach(r => {
            const chip = document.createElement('span');
            chip.textContent = r.label;
            chip.dataset.val = r.val;
            chip.style.cssText = "padding: 4px 8px; background: #333; border-radius: 4px; cursor: pointer; font-size: 11px; color: #aaa; transition: 0.2s;";
            chip.onclick = () => {
                selectedRatio = r.val;
                updateChips(ratioRow, selectedRatio);
            };
            ratioRow.appendChild(chip);
        });
        updateChips(ratioRow, selectedRatio); // Init with default

        // 对齐方式选择
        const anchorRow = document.createElement('div');
        anchorRow.style.cssText = "display: flex; gap: 5px; flex-wrap: wrap;";
        const anchors = [
            { label: '居中', val: 'center' },
            { label: '顶', val: 'top' },
            { label: '底', val: 'bottom' },
            { label: '左', val: 'left' },
            { label: '右', val: 'right' }
        ];
        let selectedAnchor = defaults.savedAnchor;

        anchors.forEach(a => {
            const chip = document.createElement('span');
            chip.textContent = a.label;
            chip.dataset.val = a.val;
            chip.style.cssText = "padding: 4px 8px; background: #333; border-radius: 4px; cursor: pointer; font-size: 11px; color: #aaa; transition: 0.2s;";
            chip.onclick = () => {
                selectedAnchor = a.val;
                updateChips(anchorRow, selectedAnchor);
            };
            anchorRow.appendChild(chip);
        });
        updateChips(anchorRow, selectedAnchor); // Init with default

        // --- Sync Listener & Cleanup ---
        const onSettingsChanged = (e) => {
            if (e.detail.ratio) {
                selectedRatio = e.detail.ratio;
                updateChips(ratioRow, selectedRatio);
            }
            if (e.detail.anchor) {
                selectedAnchor = e.detail.anchor;
                updateChips(anchorRow, selectedAnchor);
            }
        };
        document.addEventListener('GeminiSettingsChanged', onSettingsChanged);

        const onCloseAll = () => closeCard();
        document.addEventListener('GeminiCloseAll', onCloseAll);

        const closeCard = () => {
            document.removeEventListener('GeminiSettingsChanged', onSettingsChanged);
            document.removeEventListener('GeminiCloseAll', onCloseAll);
            card.remove();
        };

        // --- Save Settings Button ---
        const btnSaveSettings = document.createElement('span');
        btnSaveSettings.textContent = "💾 设为默认";
        btnSaveSettings.title = "Save current ratio/anchor as default";
        btnSaveSettings.style.cssText = "margin-left: auto; cursor: pointer; font-size: 11px; color: #8ab4f8; padding: 4px; display: flex; align-items: center;";
        btnSaveSettings.onclick = (e) => {
            e.stopPropagation(); // prevent card click
            chrome.storage.sync.set({
                savedRatio: selectedRatio,
                savedAnchor: selectedAnchor
            }, () => {
                // Broadcast change to other cards
                document.dispatchEvent(new CustomEvent('GeminiSettingsChanged', {
                    detail: { ratio: selectedRatio, anchor: selectedAnchor }
                }));

                const originalText = btnSaveSettings.textContent;
                btnSaveSettings.textContent = "✅ 已保存";
                setTimeout(() => btnSaveSettings.textContent = "💾 设为默认", 1500);
            });
        };
        anchorRow.appendChild(btnSaveSettings);

        controlGroup.appendChild(ratioRow);
        controlGroup.appendChild(anchorRow);

        // Insert before buttons
        const btnClean = document.createElement('button');
        btnClean.textContent = "去水印保存";
        btnClean.style.cssText = `
            padding: 8px 16px;
            border: none;
            background: #34a853; /* Google Green */
            color: #fff;
            border-radius: 18px;
            cursor: pointer;
            font-size: 13px;
            font-weight: 600;
            transition: background 0.2s;
        `;
        btnClean.onmouseover = () => btnClean.style.background = '#46b966';
        btnClean.onmouseout = () => btnClean.style.background = '#34a853';

        btnClean.onclick = async () => {
            if (btnClean.disabled) return;
            const originalText = btnClean.textContent;
            btnClean.textContent = "AI 重建中...";
            btnClean.disabled = true;
            btnClean.classList.add('gemini-dl-shimmer'); // Use CSS shimmer

            let objectUrlToRevoke = null;

            try {
                // 1. 获取高清原图
                const response = await safeSendMessage({ action: "fetch_blob", url: downloadUrl });
                if (!response || !response.success) throw new Error(response ? response.error : "Fetch failed");

                const img = new Image();
                img.src = response.dataUrl;
                await new Promise((resolve, reject) => {
                    img.onload = resolve;
                    img.onerror = () => reject(new Error('Image parse failed'));
                });

                const settings = await new Promise(resolve => {
                    chrome.storage.sync.get({ cutRight: 83, cutBottom: 83 }, resolve);
                });

                const imgW = img.naturalWidth;
                const imgH = img.naturalHeight;

                // ==========================================
                // 阶段一：Alpha 解构与底层像素穿透还原
                // ==========================================
                const patchCanvas = document.createElement('canvas');
                patchCanvas.width = imgW;
                patchCanvas.height = imgH;
                const pctx = patchCanvas.getContext('2d', { willReadFrequently: true });

                // 绘制 100% 完整原图作为物理基底
                pctx.drawImage(img, 0, 0, imgW, imgH);

                const cw = settings.cutRight;
                const ch = settings.cutBottom;
                const targetX = imgW - cw;
                const targetY = imgH - ch;
                // 采样源：正上方一块干净的相同大小区域
                const sourceX = imgW - cw;
                const sourceY = Math.max(0, imgH - ch * 2);

                // --- 核心科技：三维混合穿透 ---

                // 步骤 1：物理白场剥离 (变暗穿透)
                // 过滤掉高亮度的星芒，强制让底层的暗部线条和阴影穿透显示出来
                pctx.globalCompositeOperation = 'darken';
                pctx.drawImage(patchCanvas, sourceX, sourceY, cw, ch, targetX, targetY, cw, ch);

                // 步骤 2：色域与温度锚定 (色相融合)
                // 对齐修复区域的色彩环境，防止因为变暗模式导致该区域出现死灰感
                pctx.globalCompositeOperation = 'color';
                pctx.drawImage(patchCanvas, sourceX, sourceY, cw, ch, targetX, targetY, cw, ch);

                // 步骤 3：高频细节反向补全 (正片叠底)
                // 将原图（带水印）以 25% 的透明度正片叠底压回去。
                // 奇迹发生点：正片叠底算法中，白色=透明。所以水印不会回来，但底层被洗白的纹理会重新变得清晰锐利！
                pctx.globalCompositeOperation = 'multiply';
                pctx.globalAlpha = 0.25;
                pctx.drawImage(img, targetX, targetY, cw, ch, targetX, targetY, cw, ch);

                // 重置混合通道
                pctx.globalCompositeOperation = 'source-over';
                pctx.globalAlpha = 1.0;

                // 步骤 4：接缝消隐 (高斯掩膜柔化)
                pctx.filter = 'blur(6px)';
                pctx.drawImage(patchCanvas, sourceX, sourceY + ch - 12, cw, 24, targetX, targetY - 12, cw, 24);
                pctx.filter = 'none';

                // ==========================================
                // 阶段二：构图重构 (基于 100% 完整画幅)
                // ==========================================
                let sourceRectX = 0, sourceRectY = 0, finalW = imgW, finalH = imgH;

                if (selectedRatio !== 'none') {
                    const targetR = parseFloat(selectedRatio);
                    if (selectedAnchor === 'center') {
                        // 绝对中心锁定 (因为没裁切，几何中心=视觉中心)
                        const origCX = imgW / 2;
                        const origCY = imgH / 2;
                        if (imgW / imgH > targetR) {
                            finalH = imgH; finalW = finalH * targetR;
                        } else {
                            finalW = imgW; finalH = finalW / targetR;
                        }
                        sourceRectX = origCX - (finalW / 2);
                        sourceRectY = origCY - (finalH / 2);
                    } else {
                        // 边缘靠齐
                        if (imgW / imgH > targetR) {
                            finalH = imgH; finalW = imgH * targetR;
                            if (selectedAnchor === 'right') sourceRectX = imgW - finalW;
                            else if (selectedAnchor === 'left') sourceRectX = 0;
                            else sourceRectX = (imgW - finalW) / 2;
                        } else {
                            finalW = imgW; finalH = imgW / targetR;
                            if (selectedAnchor === 'bottom') sourceRectY = imgH - finalH;
                            else if (selectedAnchor === 'top') sourceRectY = 0;
                            else sourceRectY = (imgH - finalH) / 2;
                        }
                    }
                }

                // ==========================================
                // 阶段三：输出与底层锐化
                // ==========================================
                const finalCanvas = document.createElement('canvas');
                finalCanvas.width = finalW;
                finalCanvas.height = finalH;
                const ctx = finalCanvas.getContext('2d', { willReadFrequently: true });

                // 从已执行 Alpha 穿透的全尺寸画布中提取最终画面
                ctx.drawImage(patchCanvas, sourceRectX, sourceRectY, finalW, finalH, 0, 0, finalW, finalH);

                // 执行 3x3 卷积矩阵锐化（让穿透还原的线条更加锋利）
                const imageData = ctx.getImageData(0, 0, finalW, finalH);
                const data = imageData.data;
                const outputBuffer = new Uint8ClampedArray(data);
                const kernel = [0, -0.5, 0, -0.5, 3, -0.5, 0, -0.5, 0];
                const idx = (x, y) => (y * Math.floor(finalW) + x) * 4;

                for (let y = 1; y < finalH - 1; y++) {
                    for (let x = 1; x < finalW - 1; x++) {
                        let r = 0, g = 0, b = 0;
                        for (let ky = -1; ky <= 1; ky++) {
                            for (let kx = -1; kx <= 1; kx++) {
                                const pIdx = idx(x + kx, y + ky);
                                const weight = kernel[(ky + 1) * 3 + (kx + 1)];
                                r += data[pIdx] * weight;
                                g += data[pIdx + 1] * weight;
                                b += data[pIdx + 2] * weight;
                            }
                        }
                        const cIdx = idx(x, y);
                        outputBuffer[cIdx] = r;
                        outputBuffer[cIdx + 1] = g;
                        outputBuffer[cIdx + 2] = b;
                    }
                }
                ctx.putImageData(new ImageData(outputBuffer, finalW, finalH), 0, 0);

                // 导出为高精 PNG
                finalCanvas.toBlob(async (blob) => {
                    if (blob) {
                        objectUrlToRevoke = URL.createObjectURL(blob);
                        let cleanFilename = "Penetrated_" + filename.replace(/\.[^/.]+$/, "") + ".png";
                        await safeSendMessage({ action: "download", url: objectUrlToRevoke, filename: cleanFilename });

                        btnClean.textContent = "✅ 已穿透还原";
                        btnClean.style.background = "#34a853";
                        setTimeout(() => {
                            btnClean.textContent = originalText;
                            btnClean.disabled = false;
                            btnClean.classList.remove('gemini-dl-shimmer');
                        }, 1500);
                    }
                }, 'image/png');

            } catch (e) {
                console.error(e);
                btnClean.textContent = "还原失败";
                btnClean.style.background = "#d93025";
                btnClean.classList.remove('gemini-dl-shimmer'); // Handle shimmer reset
                btnClean.disabled = false;
            } finally {
                if (objectUrlToRevoke) setTimeout(() => URL.revokeObjectURL(objectUrlToRevoke), 5000);
            }
        };

        // Final Assembly
        rightGroup.style.alignItems = 'stretch'; // Ensure buttons stretch to match stack height
        btnDownload.style.height = 'auto'; // Remove fixed height to allow stretch

        // Ensure Clean button also stretches and looks consistent
        btnClean.style.height = 'auto';
        btnClean.style.display = 'flex';
        btnClean.style.alignItems = 'center';

        rightGroup.appendChild(btnClean);
        rightGroup.appendChild(btnDownload);

        btnGroup.appendChild(leftColumn);
        btnGroup.appendChild(rightGroup);

        card.appendChild(title);
        card.appendChild(img);
        card.appendChild(controlGroup); // Add controls to card
        card.appendChild(btnGroup);
        // footerRow removed
        container.appendChild(card);
    }

    // Core Logic: Process Image URL
    async function processImage(url) {
        // Ignore blob and data URLs (usually user uploads or previews)
        if (url.startsWith('blob:') || url.startsWith('data:')) return;

        const cleaned = cleanUrl(url);

        // Strict De-duplication: Check both completed and processing sets
        if (uploadedSet.has(cleaned) || processingSet.has(cleaned)) return;

        // Lock this URL immediately
        processingSet.add(cleaned);

        if (!CONFIG.DOMAINS.some(d => url.includes(d))) {
            processingSet.delete(cleaned);
            return;
        }

        try {
            // Load image to check dimensions (using the PREVIEW url for speed)
            // We use a "fail-open" strategy: if validation fails/times out, we still prompt the user,
            // assuming it might be a valid image that just loaded slowly.
            let width = 0;
            let height = 0;

            try {
                const img = new Image();
                img.src = url;
                await new Promise((resolve, reject) => {
                    img.onload = () => {
                        width = img.naturalWidth;
                        height = img.naturalHeight;
                        resolve();
                    };
                    img.onerror = () => reject(new Error('Load Error'));
                    setTimeout(() => reject(new Error('timeout')), 10000); // 10s timeout
                });

                if (width < CONFIG.MIN_SIZE || height < CONFIG.MIN_SIZE) {
                    // Too small; release lock and return
                    uploadedSet.add(cleaned);
                    processingSet.delete(cleaned);
                    return;
                }
            } catch (validationErr) {
                console.warn(`[Gemini Ext] Image validation skipped/timed out: ${url}`, validationErr);
                // Proceed with width=0, height=0
            }

            // Mark as processed (permanently)
            uploadedSet.add(cleaned);
            processingSet.delete(cleaned);

            // Force High Resolution: Request 4096px
            const highResUrl = cleaned + "=s4096";
            const filename = getFileName(cleaned, width, height);

            console.log(`[Gemini Ext] Prompting for download: ${highResUrl}`);

            // Show UI Prompt
            await showDownloadPrompt(url, highResUrl, filename);

        } catch (e) {
            console.error(`[Gemini Ext] Critical failure in processImage: ${url}`, e);
            // On error, remove from processingSet
            processingSet.delete(cleaned);
        }
    }

    // -----------------------------------------------------
    // Interceptor 1: Override window.fetch (Network Hijack)
    // -----------------------------------------------------
    // We must inject this code directly into the page context because content scripts live in an isolated world.

    // Interceptor 1: Override window.fetch (Network Hijack)
    // -----------------------------------------------------
    // We inject a separate file to avoid CSP "unsafe-inline" errors.

    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('inject.js');
    script.onload = function () {
        this.remove();
    };
    (document.head || document.documentElement).appendChild(script);

    // Listen for events from the injected script
    document.addEventListener('GeminiImageInterceptor', (e) => {
        if (e.detail && e.detail.url) {
            processImage(e.detail.url);
        }
    });

    // --- Predictive Pre-warm Logic ---
    let lastPreWarmTime = 0;
    document.addEventListener('mouseover', (e) => {
        const now = Date.now();
        if (now - lastPreWarmTime < 10000) return; // 10s throttle

        // Check if hovering over a Gemini image or its container
        const target = e.target;
        const isGeminiImg = target.tagName === 'IMG' &&
            (target.src.includes('googleusercontent.com') || target.closest('.image-container'));

        if (isGeminiImg) {
            lastPreWarmTime = now;
            console.log("[Gemini AI] Predictive Pre-warm Triggered (Hover)");
            safeSendMessage({ action: "warm_up" }).catch(() => { });
        }
    }, true);

    // Initial check for existing images
    document.querySelectorAll('img').forEach(img => {
        if (img.src && img.src.includes('googleusercontent.com')) {
            processImage(img.src);
        }
    });

    // -----------------------------------------------------
    // Interceptor 2: MutationObserver (DOM Watcher)
    // -----------------------------------------------------
    const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            mutation.addedNodes.forEach(node => {
                if (node.nodeType === 1) { // Element
                    if (node.tagName === 'IMG') {
                        checkNode(node);
                    } else if (node.querySelectorAll) {
                        node.querySelectorAll('img').forEach(checkNode);
                    }
                }
            });
        }
    });

    function checkNode(img) {
        const src = img.src;
        // Strict filter: only http/https, ignore blob/data
        if (src && src.startsWith('http')) {
            // Add Pre-warm on hover
            if (!img.dataset.geminiWatched) {
                img.addEventListener('mouseover', preWarmEngine, { once: true });
                img.dataset.geminiWatched = "true";
            }
            processImage(src);
        }
    }

    // Start observing
    const targetNode = document.body || document.documentElement;
    if (targetNode) {
        observer.observe(targetNode, { childList: true, subtree: true });
    } else {
        // Fallback if even documentElement is somehow not ready (rare)
        window.addEventListener('DOMContentLoaded', () => {
            observer.observe(document.body, { childList: true, subtree: true });
        });
    }
    console.log("[Gemini Ext] Content script loaded and observing.");

})();
