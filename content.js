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
    function getOrCreateContainer() {
        let host = document.getElementById('gemini-downloader-host');
        if (!host) {
            host = document.createElement('div');
            host.id = 'gemini-downloader-host';
            host.style.cssText = `
                position: fixed;
                bottom: 20px;
                right: 20px;
                z-index: 2147483647; /* Maximum z-index */
                pointer-events: none; /* Let clicks pass through empty space */
            `;
            document.body.appendChild(host);

            const shadow = host.attachShadow({ mode: 'open' });

            const style = document.createElement('style');
            style.textContent = `
                :host {
                    font-family: 'Google Sans', Roboto, Arial, sans-serif;
                }
                .container {
                    display: flex;
                    flex-direction: column;
                    gap: 15px;
                    max-height: 80vh;
                    overflow-y: auto;
                    padding: 10px;
                }
                .card {
                    background: rgba(30, 30, 30, 0.85);
                    backdrop-filter: blur(10px);
                    -webkit-backdrop-filter: blur(10px);
                    color: #e3e3e3;
                    border: 1px solid rgba(255, 255, 255, 0.1);
                    border-radius: 16px;
                    padding: 16px;
                    width: 320px;
                    box-shadow: 0 8px 32px rgba(0,0,0,0.3);
                    display: flex;
                    flex-direction: column;
                    gap: 12px;
                    pointer-events: auto;
                    animation: fadeIn 0.4s cubic-bezier(0.16, 1, 0.3, 1);
                    transition: transform 0.2s ease, box-shadow 0.2s ease;
                }
                .card:hover {
                    transform: translateY(-2px);
                    box-shadow: 0 12px 40px rgba(0,0,0,0.4);
                }
                @keyframes fadeIn {
                    from { opacity: 0; transform: translateY(20px); }
                    to { opacity: 1; transform: translateY(0); }
                }
                .title {
                    font-size: 14px;
                    font-weight: 500;
                    color: #e8eaed;
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                }
                .badge {
                    background: rgba(138, 180, 248, 0.2);
                    color: #8ab4f8;
                    padding: 2px 8px;
                    border-radius: 10px;
                    font-size: 11px;
                    font-weight: 600;
                }
                .preview-img {
                    width: 100%;
                    height: auto;
                    max-height: 200px;
                    object-fit: contain;
                    border-radius: 8px;
                    background: rgba(0,0,0,0.5);
                    border: 1px solid rgba(255,255,255,0.05);
                }
                .btn-group {
                    display: flex;
                    gap: 10px;
                    justify-content: space-between;
                    align-items: stretch;
                    margin-top: 8px;
                }
                .btn-column {
                    display: flex;
                    flex-direction: column;
                    gap: 6px;
                    justify-content: center;
                }
                .btn-row {
                    display: flex;
                    gap: 8px;
                    align-items: stretch;
                }
                button {
                    font-family: inherit;
                    cursor: pointer;
                    transition: all 0.2s ease;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                }
                button:active {
                    transform: scale(0.96);
                }
                button:disabled {
                    opacity: 0.5;
                    cursor: not-allowed;
                    transform: none;
                }
                .btn-text {
                    padding: 6px 12px;
                    border: none;
                    background: transparent;
                    color: #9aa0a6;
                    border-radius: 12px;
                    font-size: 12px;
                    font-weight: 500;
                }
                .btn-text:hover { background: rgba(255,255,255,0.1); color: #e8eaed; }
                .btn-text.danger:hover { background: rgba(217, 48, 37, 0.1); color: #f28b82; }

                .btn-primary {
                    padding: 8px 16px;
                    border: none;
                    background: #8ab4f8;
                    color: #202124;
                    border-radius: 18px;
                    font-size: 13px;
                    font-weight: 600;
                    height: auto;
                }
                .btn-primary:hover { background: #aecbfa; box-shadow: 0 0 12px rgba(138, 180, 248, 0.4); }

                .btn-success {
                    padding: 8px 16px;
                    border: none;
                    background: #81c995;
                    color: #202124;
                    border-radius: 18px;
                    font-size: 13px;
                    font-weight: 600;
                    height: auto;
                }
                .btn-success:hover { background: #a8dab5; box-shadow: 0 0 12px rgba(129, 201, 149, 0.4); }

                .control-group {
                    display: flex;
                    flex-direction: column;
                    gap: 8px;
                    background: rgba(0,0,0,0.2);
                    padding: 10px;
                    border-radius: 10px;
                }
                .control-row {
                    display: flex;
                    gap: 6px;
                    flex-wrap: wrap;
                    align-items: center;
                }
                .chip {
                    padding: 4px 10px;
                    background: rgba(255,255,255,0.1);
                    border: 1px solid transparent;
                    border-radius: 12px;
                    cursor: pointer;
                    font-size: 11px;
                    color: #bdc1c6;
                    transition: all 0.2s;
                    user-select: none;
                }
                .chip:hover {
                    background: rgba(255,255,255,0.15);
                }
                .chip.active-ratio {
                    background: rgba(138, 180, 248, 0.15);
                    color: #8ab4f8;
                    border-color: rgba(138, 180, 248, 0.5);
                }
                .chip.active-anchor {
                    background: rgba(129, 201, 149, 0.15);
                    color: #81c995;
                    border-color: rgba(129, 201, 149, 0.5);
                }
                .save-default {
                    margin-left: auto;
                    cursor: pointer;
                    font-size: 12px;
                    color: #8ab4f8;
                    padding: 4px 8px;
                    border-radius: 4px;
                    transition: background 0.2s;
                }
                .save-default:hover {
                    background: rgba(138, 180, 248, 0.1);
                }

                /* Custom Scrollbar for container */
                .container::-webkit-scrollbar { width: 6px; }
                .container::-webkit-scrollbar-track { background: transparent; }
                .container::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.2); border-radius: 3px; }
                .container::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.3); }
            `;
            shadow.appendChild(style);

            const container = document.createElement('div');
            container.className = 'container';
            shadow.appendChild(container);
        }
        return host.shadowRoot.querySelector('.container');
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
        card.className = 'card';

        const titleRow = document.createElement('div');
        titleRow.className = 'title';
        titleRow.innerHTML = `<span>Image Detected</span><span class="badge">Pro</span>`;

        const img = document.createElement('img');
        img.src = previewUrl;
        img.className = 'preview-img';

        const btnGroup = document.createElement('div');
        btnGroup.className = 'btn-group';

        // Left Column: Dismiss & Close All
        const leftColumn = document.createElement('div');
        leftColumn.className = 'btn-column';

        const btnCancel = document.createElement('button');
        btnCancel.textContent = "Dismiss";
        btnCancel.className = 'btn-text';
        btnCancel.onclick = () => closeCard();

        const btnCloseAll = document.createElement('button');
        btnCloseAll.textContent = "Close All";
        btnCloseAll.className = 'btn-text danger';
        btnCloseAll.onclick = () => {
            // Needs to dispatch on main document to notify all shadow DOMs
            document.dispatchEvent(new CustomEvent('GeminiCloseAll'));
        };

        leftColumn.appendChild(btnCancel);
        leftColumn.appendChild(btnCloseAll);

        // Right Group: Clean & Download
        const rightGroup = document.createElement('div');
        rightGroup.className = 'btn-row';

        const btnDownload = document.createElement('button');
        btnDownload.textContent = "Download";
        btnDownload.className = 'btn-primary';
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
        controlGroup.className = 'control-group';

        // 比例选择
        const ratioRow = document.createElement('div');
        ratioRow.className = 'control-row';
        const ratios = [
            { label: 'Original', val: 'none' },
            { label: '1:1', val: '1' },
            { label: '3:4', val: '0.75' },
            { label: '4:3', val: '1.33' },
            { label: '16:9', val: '1.7777' }
        ];
        let selectedRatio = defaults.savedRatio;

        // Helper to update active state
        const updateChips = (container, selectedVal, activeClass) => {
            Array.from(container.children).forEach(c => {
                if(c.classList.contains('chip')) {
                    if (c.dataset.val === selectedVal) {
                        c.classList.add(activeClass);
                    } else {
                        c.classList.remove(activeClass);
                    }
                }
            });
        };

        ratios.forEach(r => {
            const chip = document.createElement('span');
            chip.textContent = r.label;
            chip.dataset.val = r.val;
            chip.className = 'chip';
            chip.onclick = () => {
                selectedRatio = r.val;
                updateChips(ratioRow, selectedRatio, 'active-ratio');
            };
            ratioRow.appendChild(chip);
        });
        updateChips(ratioRow, selectedRatio, 'active-ratio'); // Init with default

        // 对齐方式选择
        const anchorRow = document.createElement('div');
        anchorRow.className = 'control-row';
        const anchors = [
            { label: 'Center', val: 'center' },
            { label: 'Top', val: 'top' },
            { label: 'Bottom', val: 'bottom' },
            { label: 'Left', val: 'left' },
            { label: 'Right', val: 'right' }
        ];
        let selectedAnchor = defaults.savedAnchor;

        anchors.forEach(a => {
            const chip = document.createElement('span');
            chip.textContent = a.label;
            chip.dataset.val = a.val;
            chip.className = 'chip';
            chip.onclick = () => {
                selectedAnchor = a.val;
                updateChips(anchorRow, selectedAnchor, 'active-anchor');
            };
            anchorRow.appendChild(chip);
        });
        updateChips(anchorRow, selectedAnchor, 'active-anchor'); // Init with default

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
        btnSaveSettings.textContent = "💾 Set Default";
        btnSaveSettings.title = "Save current ratio/anchor as default";
        btnSaveSettings.className = 'save-default';
        btnSaveSettings.onclick = (e) => {
            e.stopPropagation();
            chrome.storage.sync.set({
                savedRatio: selectedRatio,
                savedAnchor: selectedAnchor
            }, () => {
                document.dispatchEvent(new CustomEvent('GeminiSettingsChanged', {
                    detail: { ratio: selectedRatio, anchor: selectedAnchor }
                }));

                btnSaveSettings.textContent = "✅ Saved";
                setTimeout(() => btnSaveSettings.textContent = "💾 Set Default", 1500);
            });
        };
        anchorRow.appendChild(btnSaveSettings);

        controlGroup.appendChild(ratioRow);
        controlGroup.appendChild(anchorRow);

        // Insert before buttons
        const btnClean = document.createElement('button');
        btnClean.textContent = "Clean & Save";
        btnClean.className = 'btn-success';

        btnClean.onclick = async () => {
            const originalText = btnClean.textContent;
            btnClean.textContent = "Processing...";
            btnClean.disabled = true;

            let objectUrlToRevoke = null;

            try {
                // 1. 获取图片 blob
                const response = await safeSendMessage({ action: "fetch_blob", url: downloadUrl });
                if (!response || !response.success) throw new Error(response ? response.error : "Fetch failed");

                const img = new Image();
                img.src = response.dataUrl;
                await new Promise((resolve, reject) => {
                    img.onload = resolve;
                    img.onerror = () => reject(new Error('Image parse failed'));
                });

                // 2. 获取用户配置
                const settings = await new Promise(resolve => {
                    chrome.storage.sync.get({
                        cutRight: 83,
                        cutBottom: 83
                    }, resolve);
                });

                // --- 核心逻辑开始 ---
                const imgW = img.naturalWidth;
                const imgH = img.naturalHeight;

                // A. 执行基础去水印裁切（获取安全区域）
                const cleanW = imgW - settings.cutRight;
                const cleanH = imgH - settings.cutBottom;

                let sourceX = 0, sourceY = 0, finalW = cleanW, finalH = cleanH;

                // B. 比例恢复计算 (v1.4 New Logic)
                if (selectedRatio !== 'none') {
                    const targetR = parseFloat(selectedRatio);

                    if (selectedAnchor === 'center') {
                        // 【核心调优】：原始中心点持久化
                        // 目标：在 (cleanW, cleanH) 的区域内，找一个矩形，
                        // 使得该矩形的中心 尽可能接近 (imgW/2, imgH/2)
                        // 注意：imgW/imgH 是原图尺寸，去水印是切掉了右边和底边。
                        // 原始中心点:
                        const origCX = imgW / 2;
                        const origCY = imgH / 2;

                        // 计算中心点到“安全区边界”的最短距离
                        // 安全区 X 范围: [0, cleanW]
                        // 安全区 Y 范围: [0, cleanH]
                        // origCX 到 左边界(0) 距离: origCX
                        // origCX 到 右边界(cleanW) 距离: cleanW - origCX
                        // 注意：如果 cutRight 很大，origCX 可能还在 cleanW 外面... 但通常水印只占一小部分，origCX 应该在 safe area 内。
                        // 如果 origCX > cleanW，说明中心点甚至都被切掉了（水印太大），这时候“保中心”就没意义了，逻辑会回退到边缘。
                        // 我们假设 origCX < cleanW, origCY < cleanH.

                        const distToLeft = origCX;
                        const distToRight = cleanW - origCX;
                        const distToTop = origCY;
                        const distToBottom = cleanH - origCY;

                        // valid half width/height constrained by the closest edge
                        const maxHalfW = Math.min(distToLeft, distToRight);
                        const maxHalfH = Math.min(distToTop, distToBottom);

                        if (maxHalfW <= 0 || maxHalfH <= 0) {
                            // Fallback: 原始中心点不在安全区内，放弃保中心，退化为普通居中
                            if (cleanW / cleanH > targetR) {
                                finalH = cleanH; finalW = finalH * targetR; sourceX = (cleanW - finalW) / 2; sourceY = 0;
                            } else {
                                finalW = cleanW; finalH = finalW / targetR; sourceX = 0; sourceY = (cleanH - finalH) / 2;
                            }
                        } else {
                            // 在这个最大居中安全矩形 (2*maxHalfW, 2*maxHalfH) 内寻找最大 targetR 矩形
                            const maxBoxW = maxHalfW * 2;
                            const maxBoxH = maxHalfH * 2;

                            if (maxBoxW / maxBoxH > targetR) {
                                // 盒子太宽，高度受限，以高度为基准
                                finalH = maxBoxH;
                                finalW = finalH * targetR;
                            } else {
                                // 盒子太高，宽度受限，以宽度为基准
                                finalW = maxBoxW;
                                finalH = finalW / targetR;
                            }
                            // 算出 rect 宽高后，中心点依然是 (origCX, origCY)
                            sourceX = origCX - (finalW / 2);
                            sourceY = origCY - (finalH / 2);
                        }

                    } else {
                        // 【边缘对齐】：将裁切框拉到最大并贴边
                        // 这里是在 cleanW/cleanH 的范围内求最大内接
                        if (cleanW / cleanH > targetR) {
                            // 现有区域更宽，高度填满，宽度缩减
                            finalH = cleanH;
                            finalW = cleanH * targetR;

                            // X 轴对齐
                            if (selectedAnchor === 'right') sourceX = cleanW - finalW;
                            else if (selectedAnchor === 'left') sourceX = 0;
                            else sourceX = (cleanW - finalW) / 2; // default center x if using top/bottom anchor purely
                        } else {
                            // 现有区域更高，宽度填满，高度缩减
                            finalW = cleanW;
                            finalH = cleanW / targetR;

                            // Y 轴对齐
                            if (selectedAnchor === 'bottom') sourceY = cleanH - finalH;
                            else if (selectedAnchor === 'top') sourceY = 0;
                            else sourceY = (cleanH - finalH) / 2; // default center y
                        }
                    }
                }

                // 3. 创建画布
                const canvas = document.createElement('canvas');
                canvas.width = finalW;
                canvas.height = finalH;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });

                // 4. 绘制 (核心：从 safe 区域内精确提取)
                ctx.drawImage(img,
                    sourceX, sourceY, finalW, finalH, // 源：在去水印后的安全区内定位
                    0, 0, finalW, finalH             // 目标：铺满新画布
                );

                // 5. 锐化算法 (保持不变，但使用更新后的 finalW/H)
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

                // 6. 导出 PNG
                canvas.toBlob(async (blob) => {
                    if (blob) {
                        objectUrlToRevoke = URL.createObjectURL(blob);
                        let cleanFilename = "Clean_" + filename.replace(/\.[^/.]+$/, "") + ".png";
                        await safeSendMessage({ action: "download", url: objectUrlToRevoke, filename: cleanFilename });

                        btnClean.textContent = "✅ Exported";
                        setTimeout(() => {
                            btnClean.textContent = originalText;
                            btnClean.disabled = false;
                        }, 1500);
                    }
                }, 'image/png');

            } catch (e) {
                console.error(e);
                btnClean.textContent = "Failed";
                btnClean.disabled = false;
            } finally {
                if (objectUrlToRevoke) setTimeout(() => URL.revokeObjectURL(objectUrlToRevoke), 5000);
            }
        };

        // Final Assembly
        rightGroup.appendChild(btnClean);
        rightGroup.appendChild(btnDownload);

        btnGroup.appendChild(leftColumn);
        btnGroup.appendChild(rightGroup);

        card.appendChild(titleRow);
        card.appendChild(img);
        card.appendChild(controlGroup);
        card.appendChild(btnGroup);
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
