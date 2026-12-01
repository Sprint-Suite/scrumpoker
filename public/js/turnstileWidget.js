// Loads Cloudflare Turnstile and renders the widget explicitly. A blocked
// script, a script that never defines window.turnstile, and a widget error all
// report through onUnavailable.
(function attachTurnstileWidget(window, document) {
    const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    const LOAD_TIMEOUT_MS = 10000;

    function loadScript(onUnavailable) {
        return new Promise((resolve) => {
            const script = document.createElement('script');
            const timer = setTimeout(() => { if (!window.turnstile) onUnavailable(); }, LOAD_TIMEOUT_MS);
            script.src = SCRIPT_SRC;
            script.async = true;
            script.onload = () => {
                clearTimeout(timer);
                if (window.turnstile) resolve(window.turnstile);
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
        const { turnstileSiteKey } = await res.json();
        return turnstileSiteKey;
    }

    async function mount(selector, { onToken, onExpired, onUnavailable }) {
        const [turnstile, sitekey] = await Promise.all([loadScript(onUnavailable), fetchSiteKey()]);
        const widgetId = turnstile.render(selector, {
            sitekey,
            callback: onToken,
            'expired-callback': onExpired,
            'error-callback': () => { onUnavailable(); return true; }
        });
        return { reset: () => turnstile.reset(widgetId) };
    }

    window.ScrumPokerTurnstile = { mount };
})(window, document);
