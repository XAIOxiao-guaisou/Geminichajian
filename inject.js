(function () {
    const originalFetch = window.fetch;
    const BLACKLIST = [
        'googleadservices.com',
        'google-analytics.com',
        'googletagmanager.com'
    ];

    window.fetch = async function (...args) {
        const url = (args[0] instanceof Request) ? args[0].url : args[0];
        const isStringUrl = typeof url === 'string';

        // 【核心修复】：前置判定。如果是黑名单域名，直接调用原版 fetch 并返回，
        // 不进入插件的拦截、克隆和事件分发逻辑。
        if (isStringUrl && BLACKLIST.some(domain => url.includes(domain))) {
            return originalFetch(...args);
        }

        // 1. 正常业务请求执行原版 fetch
        const response = await originalFetch(...args);

        // 2. 非阻塞式检查（仅处理潜在的图片请求）
        try {
            // 只有当响应成功且包含图片类型时，才分发事件
            if (response.ok && response.headers.get('content-type')?.includes('image/')) {
                setTimeout(() => {
                    document.dispatchEvent(new CustomEvent('GeminiImageInterceptor', { detail: { url } }));
                }, 0);
            }
        } catch (e) {
            // 保护应用稳定性
        }

        return response;
    };
})();
