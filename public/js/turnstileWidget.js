// Loads Cloudflare Turnstile and renders the widget explicitly. A blocked
// script, a hung script, a script that never defines window.turnstile, and a
// widget error report through onUnavailable; a failed mount rejects.
(function attachTurnstileWidget(window, document) {
    const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    const LOAD_TIMEOUT_MS = 10000;

    // Checks the API, not the name: an element with id "turnstile" would also be window.turnstile.
    function turnstileReady() {
        return typeof window.turnstile?.render === 'function';
    }

    function loadScript(onUnavailable) {
        return new Promise((resolve) => {
            const script = document.createElement('script');
            const timer = setTimeout(() => { if (!turnstileReady()) onUnavailable(); }, LOAD_TIMEOUT_MS);
            script.src = SCRIPT_SRC;
            script.async = true;
            script.onload = () => {
                clearTimeout(timer);
                if (turnstileReady()) resolve(window.turnstile);
                else onUnavailable();
            };
            script.onerror = () => {
                clearTimeout(timer);
                onUnavailable();
            };
            document.head.appendChild(script);
        });
    }

    async function fetchSiteKey() {
        const res = await fetch('/api/config');
        if (!res.ok) throw new Error('config unavailable');
        const { turnstileSiteKey } = await res.json();
        return turnstileSiteKey;
    }

    async function mount(selector, { size = 'normal', onToken, onExpired, onUnavailable }) {
        const [turnstile, sitekey] = await Promise.all([loadScript(onUnavailable), fetchSiteKey()]);
        const widgetId = turnstile.render(selector, {
            sitekey,
            size,
            callback: onToken,
            'expired-callback': onExpired,
            'error-callback': () => { onUnavailable(); return true; }
        });
        return { reset: () => turnstile.reset(widgetId) };
    }

    window.ScrumPokerTurnstile = { mount };
})(window, document);
