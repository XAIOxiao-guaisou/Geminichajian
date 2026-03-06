// Configure ORT (v2.3.12 - Aegis Nexus+)
const LIB_PATH = chrome.runtime.getURL('libs/');
ort.env.wasm.wasmPaths = LIB_PATH;
ort.env.wasm.proxy = true; // RE-ENABLED: Unblock main thread to prevent IPC timeouts
ort.env.wasm.numThreads = 1; // FORCED: Single-thread for absolute stability on WASM
console.log(`[Gemini AI] Infrastructure: Proxy=${ort.env.wasm.proxy}, Threads=${ort.env.wasm.numThreads}`);

// Remote logging helper to broadcast to background.js
function remoteLog(msg, data = "") {
    console.log(`[Gemini AI] ${msg}`, data);
    chrome.runtime.sendMessage({ action: "ai_remote_log", message: msg, timestamp: Date.now() });
}

let session = null;
let initPromise = null;
let isRebooting = false;
let isBusy = false; // Mutex for inference concurrency

async function initSession() {
    if (initPromise) {
        remoteLog("Joining existing initialization...");
        return initPromise;
    }

    initPromise = (async () => {
        try {
            remoteLog("Aegis Guard: Initializing Engine (v2.3.12)...");
            remoteLog(`Env: SharedArrayBuffer=${typeof SharedArrayBuffer !== 'undefined'}`);

            try {
                const head = await fetch(chrome.runtime.getURL('models/lama.onnx'), { method: 'HEAD' });
                remoteLog(`Model Check: ${head.status} (${head.headers.get('content-length')} bytes)`);
            } catch (fErr) {
                remoteLog("Model check skipped: " + fErr.message);
            }

            // 1. Storage-based Blacklist Check
            const storage = await chrome.storage.local.get(['webgpu_unstable']);
            if (storage.webgpu_unstable) {
                remoteLog("Hardware blacklisted. Falling back to WASM.");
                throw new Error("Blacklisted");
            }

            // 2. Hardware Capability Check
            if (!navigator.gpu) throw new Error("No WebGPU support detected");

            // 3. Primary Path: WebGPU
            remoteLog("Step 1: Attempting WebGPU Acceleration...");
            session = await ort.InferenceSession.create('models/lama.onnx', {
                executionProviders: ['webgpu'],
                preferredOutputLocation: 'gpu-buffer'
            });

            // 4. Runtime Verification
            try {
                await runDummy();
                remoteLog("Engine Ready (WebGPU).");
            } catch (kernelErr) {
                remoteLog("WebGPU Kernel Failure! Blacklisting & Rebooting...", kernelErr.message || kernelErr);
                isRebooting = true;
                await chrome.storage.local.set({ webgpu_unstable: true });
                location.reload();
                await new Promise(() => { });
            }
        } catch (e) {
            if (isRebooting) return;
            remoteLog("Primary path failure, entering WASM Fallback State...", e.message || e);

            if (session) {
                try { await session.release(); } catch (err) { }
                session = null;
            }

            try {
                // 2. WASM Path (Safe Mode, v2.3.11)
                remoteLog("Step 2: Starting WASM Session (Safe Mode, v2.3.11)...");

                if (ort.env.webgpu) ort.env.webgpu.enabled = false;
                ort.env.wasm.numThreads = 1;

                let heartbeat = setInterval(() => remoteLog("Heartbeat: Engine loading (WASM-Safe)..."), 10000);

                const wasmCreatePromise = ort.InferenceSession.create('models/lama.onnx', {
                    executionProviders: ['wasm'],
                    graphOptimizationLevel: 'disabled',
                    executionMode: 'sequential'
                });

                const wasmTimeoutPromise = new Promise((_, reject) =>
                    setTimeout(() => reject(new Error("WASM Session Creation Timeout (120s)")), 120000)
                );

                session = await Promise.race([wasmCreatePromise, wasmTimeoutPromise]);
                clearInterval(heartbeat);

                // MANDATORY WASM VERIFICATION (Aegis Zero Core)
                await runDummy();
                remoteLog("Step 2 COMPLETE: Engine Ready (WASM Safe-Check).");
            } catch (wasmErr) {
                remoteLog("Definitive Session Failure (v2.3.11): " + (wasmErr.message || wasmErr));
                initPromise = null;
                throw wasmErr;
            }
        }
    })();

    return initPromise;
}

async function runDummy() {
    remoteLog("Running dummy verification...");
    const dummyInput = new ort.Tensor('float32', new Float32Array(512 * 512 * 3), [1, 3, 512, 512]);
    const dummyMask = new ort.Tensor('float32', new Float32Array(512 * 512 * 1), [1, 1, 512, 512]);
    await session.run({ image: dummyInput, mask: dummyMask });
    remoteLog("Dummy verification success.");
}

// Background maintenance
async function warmUp() {
    try {
        await initSession();
        remoteLog("Engine warm-up check: OK");
    } catch (e) {
        remoteLog("Engine warm-up failed: " + (e.message || e));
    }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "ping") {
        sendResponse({ success: true, timestamp: Date.now(), isReady: !!session });
        return false;
    }
    if (request.action === "ai_inpaint") {
        handleInpaint(request, sendResponse);
        return true;
    }
    if (request.action === "warm_up") {
        warmUp().then(() => sendResponse({ success: true }));
        return true;
    }
});

async function handleInpaint(request, sendResponse) {
    if (isBusy) {
        remoteLog("Engine BUSY. Rejecting concurrent request.");
        sendResponse({ success: false, error: "BUSY", isBusy: true });
        return;
    }

    try {
        isBusy = true;
        remoteLog("Inference requested (v2.3.12)...");
        await initSession();

        if (isRebooting) {
            remoteLog("(Handle) Reboot active, silencing.");
            isBusy = false;
            return;
        }

        if (!session) throw new Error("Session Lost after initialization");

        const { patchBuffer, maskBuffer, width, height } = request;

        // Robust buffer acquisition (v2.3.14): handle both TypedArray and plain Array (serialized objects)
        const patchData = Array.isArray(patchBuffer) ? new Uint8Array(patchBuffer) :
            (patchBuffer instanceof Uint8Array ? patchBuffer : new Uint8Array(patchBuffer?.buffer || patchBuffer || []));
        const maskData = Array.isArray(maskBuffer) ? new Uint8Array(maskBuffer) :
            (maskBuffer instanceof Uint8Array ? maskBuffer : new Uint8Array(maskBuffer?.buffer || maskBuffer || []));

        remoteLog(`Telemetry: Nexus+ Input [Patch: ${patchData.length}b, Mask: ${maskData.length}b] Size: ${width}x${height}`);

        // 1. De-normalization (Uint8 [0-255] -> Float32 [0.0-1.0])
        const float32Patch = new Float32Array(patchData.length);
        for (let i = 0; i < patchData.length; i++) {
            float32Patch[i] = patchData[i] / 255.0;
        }

        const float32Mask = new Float32Array(maskData.length);
        for (let i = 0; i < maskData.length; i++) {
            float32Mask[i] = maskData[i] / 255.0;
        }

        const imageTensor = new ort.Tensor('float32', float32Patch, [1, 3, height, width]);
        const maskTensor = new ort.Tensor('float32', float32Mask, [1, 1, height, width]);
        remoteLog("Telemetry: Nexus Tensors Ready. Running Inference...");

        const start = performance.now();
        const results = await session.run({ image: imageTensor, mask: maskTensor });
        const end = performance.now();

        // 【核心修正 1】：安全提取输出张量 (兼容不同导出的 ONNX 节点命名)
        const outputKey = Object.keys(results)[0];
        const float32Output = results[outputKey].data;

        // 【核心修正 2】：智能探测归一化状态，防止乘以 255 导致的纯白过曝
        let isPreNormalized = false;
        // 采样探测：如果发现任何值大于 1.5，说明模型已经输出了 0-255 的色值
        for (let i = 0; i < 1000; i++) {
            if (float32Output[i] > 1.5) {
                isPreNormalized = true;
                break;
            }
        }

        const uint8Output = new Uint8Array(float32Output.length);
        for (let i = 0; i < float32Output.length; i++) {
            let val = float32Output[i];
            if (Number.isNaN(val)) val = 0; // 防护 NaN 黑块
            if (!isPreNormalized) val = val * 255.0; // 仅在模型输出 0-1 时执行缩放
            uint8Output[i] = Math.max(0, Math.min(255, Math.round(val)));
        }

        const outputBuffer = uint8Output.buffer;

        // Provider detection (stable)
        let provider = 'wasm';
        if (session.handler && session.handler.constructor.name.toLowerCase().includes('webgpu')) provider = 'webgpu';

        remoteLog(`Telemetry: Success (${provider}) in ${(end - start).toFixed(1)}ms. Output: ${uint8Output.length}b (Uint8)`);
        sendResponse({ success: true, outputBuffer: Array.from(uint8Output), provider });
    } catch (e) {
        if (isRebooting) return;
        remoteLog("Fatal Inference Failure: " + (e.message || e));
        sendResponse({ success: false, error: e.message || "Internal Engine Error" });
    } finally {
        isBusy = false;
    }
}

// Auto-init on load
initSession();
