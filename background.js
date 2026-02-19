/**
 * Background Service Worker
 * Handles file downloads to circumvent CORS and sandbox restrictions.
 */

// Dynamic Rules Setup for CORS
const updateRules = () => {
    const extensionId = chrome.runtime.id;
    chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [1001],
        addRules: [{
            "id": 1001,
            "priority": 1000,
            "action": {
                "type": "modifyHeaders",
                "responseHeaders": [
                    { "header": "Access-Control-Allow-Origin", "operation": "set", "value": `chrome-extension://${extensionId}` },
                    { "header": "Access-Control-Allow-Credentials", "operation": "set", "value": "true" }
                ]
            },
            "condition": {
                // 重点：匹配包含 google 的所有请求，确保 lh3 等子域也生效
                "urlFilter": "google",
                "resourceTypes": ["xmlhttprequest"]
            }
        }]
    });
};

chrome.runtime.onInstalled.addListener(() => {
    updateRules();
    console.log("Gemini Downloader: Rules updated");
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "download") {
        const filename = request.filename || `Gemini_Downloads/image_${Date.now()}.png`;
        const finalFilename = filename.startsWith('Gemini_Downloads/') ? filename : `Gemini_Downloads/${filename}`;

        chrome.downloads.download({
            url: request.url,
            filename: finalFilename,
            conflictAction: "uniquify",
            saveAs: false
        }, (id) => {
            if (chrome.runtime.lastError) {
                console.error(chrome.runtime.lastError);
                sendResponse({ success: false, error: chrome.runtime.lastError.message });
            } else {
                console.log(`Download started: ${id}`);
                sendResponse({ success: true, id: id });
            }
        });
        return true;
    }

    if (request.action === "fetch_blob") {
        const urlObj = new URL(request.url);
        urlObj.searchParams.set("_cb", Date.now());

        // 【核心修复】：移除 credentials，改用无头模式绕过 403 校验
        fetch(urlObj.toString(), {
            method: 'GET',
            mode: 'cors',
            cache: 'no-store'
        })
            .then(response => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.blob();
            })
            .then(blob => {
                const reader = new FileReader();
                reader.onloadend = () => {
                    sendResponse({ success: true, dataUrl: reader.result });
                };
                reader.onerror = () => {
                    sendResponse({ success: false, error: "Failed to read blob" });
                };
                reader.readAsDataURL(blob);
            })
            .catch(error => {
                console.error("Fetch blob failed:", error);
                sendResponse({ success: false, error: error.message || error.toString() });
            });
        return true; // Keep message channel open for async response
    }
});
