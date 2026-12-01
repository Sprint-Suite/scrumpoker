(function splash(window, document) {
    const guestSession = window.ScrumPokerGuestSession;
    const form = document.getElementById('create-room-form');
    const roomInput = document.getElementById('room-name-input');
    const nameInput = document.getElementById('host-name-input');
    const button = document.getElementById('create-room-button');
    const errorEl = document.getElementById('create-error');

    const ERROR_COPY = {
        rate_limited: "You've created a lot of rooms recently. Try again later.",
        capacity: 'Sprintpoker is very busy right now. Try again in a few minutes.',
        verify_failed: "Couldn't verify you're human — try again in a moment.",
        verify_unavailable: "Couldn't verify you're human — try again in a moment.",
        invalid_request: 'Enter a room name and your name.'
    };
    const FALLBACK_COPY = 'Something went wrong. Try again in a moment.';

    let turnstileToken = null;
    let widgetId = null;

    function showError(message) {
        errorEl.textContent = message;
        errorEl.classList.remove('hidden');
    }

    function hideError() {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
    }

    async function renderTurnstile() {
        if (!window.turnstile) return showError(FALLBACK_COPY);
        const res = await fetch('/api/config');
        const { turnstileSiteKey } = await res.json();
        widgetId = window.turnstile.render('#turnstile', {
            sitekey: turnstileSiteKey,
            callback: (token) => { turnstileToken = token; },
            'expired-callback': () => { turnstileToken = null; },
            'error-callback': () => { turnstileToken = null; }
        });
    }

    function enterRoom({ shareToken, hostKey }, name) {
        guestSession.saveHost(guestSession.safeStorage('localStorage'), { token: shareToken, hostKey });
        guestSession.save(guestSession.safeStorage('sessionStorage'), { token: shareToken, name });
        location.assign('/join?token=' + encodeURIComponent(shareToken));
    }

    function failCreate(error) {
        button.disabled = false;
        turnstileToken = null;
        if (window.turnstile && widgetId !== null) window.turnstile.reset(widgetId);
        showError(ERROR_COPY[error] || FALLBACK_COPY);
    }

    async function postRoom(roomName) {
        const res = await fetch('/api/rooms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roomName, turnstileToken })
        });
        const body = await res.json().catch(() => ({}));
        return { ok: res.status === 201, body };
    }

    async function createRoom(event) {
        event.preventDefault();
        const roomName = roomInput.value.trim();
        const name = nameInput.value.trim();
        if (!roomName || !name) return showError(ERROR_COPY.invalid_request);
        if (!turnstileToken) return showError("Tick the box to show you're human.");
        hideError();
        button.disabled = true;
        try {
            const { ok, body } = await postRoom(roomName);
            if (ok) return enterRoom(body, name);
            failCreate(body.error);
        } catch {
            failCreate(null);
        }
    }

    form.addEventListener('submit', createRoom);
    renderTurnstile().catch(() => showError(FALLBACK_COPY));
})(window, document);
