/**
 * Background Service Worker
 * Handles file downloads and Offscreen AI coordination.
 */

let offscreenTimer = null;
const HIBERNATE_MS = 5 * 60 * 1000; // 5 minutes

async function ensureOffscreen() {
    if (await chrome.offscreen.hasDocument()) {
        resetHibernateTimer();
        return;
    }
    await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['WORKERS'], // Worker logic for CPU/GPU heavy tasks
        justification: 'AI Image Inpainting via WebGPU'
    });
    console.log("[Gemini AI] Offscreen document created.");
    resetHibernateTimer();
}

function resetHibernateTimer() {
    if (offscreenTimer) clearTimeout(offscreenTimer);
    offscreenTimer = setTimeout(async () => {
        if (await chrome.offscreen.hasDocument()) {
            await chrome.offscreen.closeDocument();
            console.log("[Gemini AI] Offscreen document closed (Hibernation).");
        }
    }, HIBERNATE_MS);
}

// -----------------------------------------------------
// Dynamic Rules Setup
// -----------------------------------------------------
const updateRules = async () => {
    try {
        const extensionId = chrome.runtime.id;
        const adDomains = [
            "googleadservices.com", "googletagmanager.com", "doubleverify.com",
            "adnxs.com", "quantserve.com", "google-analytics.com"
        ];

        const rules = [
            // CORS Rule
            {
                "id": 1001,
                "priority": 10,
                "action": {
                    "type": "modifyHeaders",
                    "responseHeaders": [
                        { "header": "Access-Control-Allow-Origin", "operation": "set", "value": `chrome-extension://${extensionId}` },
                        { "header": "Access-Control-Allow-Credentials", "operation": "set", "value": "true" }
                    ]
                },
                "condition": { "urlFilter": "google", "resourceTypes": ["xmlhttprequest"] }
            },
            // Ad Blocking Rules
            ...adDomains.map((domain, index) => ({
                "id": 2001 + index,
                "priority": 20,
                "action": { "type": "block" },
                "condition": {
                    "urlFilter": domain,
                    "resourceTypes": ["xmlhttprequest", "sub_frame", "script", "stylesheet", "other"]
                }
            }))
        ];

        // Get existing dynamic rules to remove them properly
        const oldRules = await chrome.declarativeNetRequest.getDynamicRules();
        const oldRuleIds = oldRules.map(r => r.id);

        chrome.declarativeNetRequest.updateDynamicRules({
            removeRuleIds: oldRuleIds,
            addRules: rules
        });
        console.log("[Gemini AI] DNR Rules Updated (Ad-blocking + CORS).");
    } catch (e) {
        console.error("[Gemini AI] Rule Update Failed:", e);
    }
};

chrome.runtime.onInstalled.addListener(() => {
    updateRules();
});

// -----------------------------------------------------
// Predictive Pre-warming: Listen for Gemini Generative API
// -----------------------------------------------------
chrome.webRequest?.onBeforeSendHeaders?.addListener(
    (details) => {
        // Detect Gemini image generation/chat activity
        if (details.url.includes("gemini.google.com/app")) {
            ensureOffscreen(); // Pre-warm on activity
        }
    },
    { urls: ["https://gemini.google.com/*"] }
);

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "download") {
        const filename = request.filename || `Gemini_Downloads/image_${Date.now()}.png`;
        const finalFilename = filename.startsWith('Gemini_Downloads/') ? filename : `Gemini_Downloads/${filename}`;

        chrome.downloads.download({
            url: request.url,
            filename: finalFilename,
            conflictAction: "uniquify"
        }, (id) => {
            if (chrome.runtime.lastError) {
                sendResponse({ success: false, error: chrome.runtime.lastError.message });
            } else {
                sendResponse({ success: true, id: id });
            }
        });
        return true;
    }

    if (request.action === "fetch_blob") {
        const urlObj = new URL(request.url);
        urlObj.searchParams.set("_cb", Date.now());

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
                reader.readAsDataURL(blob);
            })
            .catch(error => {
                sendResponse({ success: false, error: error.message || error.toString() });
            });
        return true;
    }

    // AI Storage Bridge (v2.1 Fix)
    if (request.action === "ai_get_blacklist") {
        chrome.storage.local.get(['webgpu_unstable'], (res) => {
            sendResponse({ isBlacklisted: res.webgpu_unstable === true });
        });
        return true;
    }
    if (request.action === "ai_set_blacklist") {
        chrome.storage.local.set({ webgpu_unstable: true }, () => {
            sendResponse({ success: true });
        });
        return true;
    }
    if (request.action === "ai_clear_blacklist") {
        chrome.storage.local.remove(['webgpu_unstable'], () => {
            sendResponse({ success: true });
        });
        return true;
    }

    if (request.action === "ai_remote_log") {
        console.log(`[Gemini AI:Remote] ${request.message}`);
        return false;
    }

    if (request.action === "process_ai_patch") {
        console.log("[Gemini AI] Patch request received (Aegis v2.3.12). Initializing...");
        ensureOffscreen().then(async () => {
            const sendWithRetry = async (retries = 60) => {
                // Adaptive delay (v2.3.7): wait longer as failures persist
                const delay = retries > 50 ? 2500 : (retries > 30 ? 4500 : 8000);

                return new Promise((resolve) => {
                    // Stage 1: Ping (Engine Core & Readiness Check)
                    chrome.runtime.sendMessage({ action: "ping" }, (pingRes) => {
                        const err = chrome.runtime.lastError;

                        // Bridge Failure
                        if (err || !pingRes) {
                            if (retries > 0) {
                                console.warn(`[Gemini AI] Aegis Sentinel: Core not responding (${err?.message || "Hanging"}). Backoff retry in ${delay}ms...`);
                                setTimeout(() => resolve(sendWithRetry(retries - 1)), delay);
                            } else {
                                resolve({ success: false, error: "Aegis Sentinel: Engine Flatlined" });
                            }
                            return;
                        }

                        // Readiness Gating (v2.3.6)
                        if (!pingRes.isReady) {
                            if (retries > 0) {
                                console.log(`[Gemini AI] Aegis Sentinel: Engine Warming (${retries} retries left)...`);
                                setTimeout(() => resolve(sendWithRetry(retries - 1)), delay);
                            } else {
                                resolve({ success: false, error: "Aegis Sentinel: Engine initialization timed out" });
                            }
                            return;
                        }

                        // Stage 2: Inference (Data Layer)
                        console.log(`[Gemini AI] Aegis Sentinel: Ready. Dispatching Inference... [Patch: ${request.patchBuffer?.length}b]`);
                        setTimeout(() => {
                            const inpaintMsg = Object.assign({}, request, { action: "ai_inpaint" });
                            chrome.runtime.sendMessage(inpaintMsg, (response) => {
                                const innerErr = chrome.runtime.lastError;

                                if (innerErr || !response || !response.success) {
                                    // Busy Handling: Mutex Lock encountered
                                    if (response?.error === "BUSY") {
                                        console.warn("[Gemini AI] Aegis Sentinel: Engine Busy. Quick retry in 1s...");
                                        setTimeout(() => resolve(sendWithRetry(retries)), 1000); // Don't consume retry count for busy
                                        return;
                                    }

                                    const msg = innerErr ? innerErr.message : (response ? response.error : "Unknown State");

                                    if (retries > 0) {
                                        console.warn(`[Gemini AI] Aegis Sentinel: Bridge/Inference Failure (${msg}). Retrying (${retries})...`);
                                        setTimeout(() => resolve(sendWithRetry(retries - 1)), delay + 1000);
                                    } else {
                                        console.error(`[Gemini AI] Aegis Sentinel: Recovery failed after exhausting attempts.`);
                                        resolve({ success: false, error: "AI Engine definitive failure: " + msg });
                                    }
                                    return;
                                }
                                resolve(response);
                            });
                        }, 1200);
                    });
                });
            };

            const globalTimeoutLimit = 240000; // 4 minutes
            const timeoutPromise = new Promise(r => setTimeout(() => r({ success: false, error: "Aegis Guard: Global Timeout (240s)" }), globalTimeoutLimit));
            const result = await Promise.race([sendWithRetry(), timeoutPromise]);
            sendResponse(result);
        }).catch(err => {
            console.error("[Gemini AI] Offscreen Aegis Error:", err);
            sendResponse({ success: false, error: "Aegis Guard Error: " + err.message });
        });
        return true;
    }

    if (request.action === "pre_warm") {
        ensureOffscreen().then(() => {
            chrome.runtime.sendMessage({ action: "warm_up" }, () => {
                if (chrome.runtime.lastError) { /* Silent fail for pre-warm */ }
            });
        });
        return true;
    }
});
