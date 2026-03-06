(function () {
    const originalFetch = window.fetch;
    const WHITELIST_HOSTS = [
        'gemini.google.com',
        'googleusercontent.com'
    ];

    const NOISE_HOSTS = [
        'googleadservices.com',
        'googletagmanager.com',
        'doubleverify.com',
        'adnxs.com',
        'quantserve.com',
        'analytics.google.com'
    ];

    window.fetch = function (input, init) {
        let url;
        try {
            url = (input instanceof Request) ? input.url : String(input);
            const urlObj = new URL(url, window.location.origin);
            const hostname = urlObj.hostname;

            // SURGICAL SKIP: If it's a known noise domain, don't even try to wrap it.
            // This ensures we are NOT in the CSP stack trace for these requests.
            if (NOISE_HOSTS.some(h => hostname.includes(h))) {
                return Reflect.apply(originalFetch, this, arguments);
            }

            const isTarget = WHITELIST_HOSTS.some(h =>
                hostname === h || hostname.endsWith('.' + h)
            );

            if (!isTarget) {
                return Reflect.apply(originalFetch, this, arguments);
            }
        } catch (e) {
            return Reflect.apply(originalFetch, this, arguments);
        }

        // Only for whitelisted Gemini domains do we continue to the .then() handler
        return Reflect.apply(originalFetch, this, arguments).then(res => {
            try {
                if (res.ok && res.headers.get('content-type')?.includes('image/')) {
                    document.dispatchEvent(new CustomEvent('GeminiImageInterceptor', { detail: { url } }));
                }
            } catch (e) { }
            return res;
        });
    };
})();
