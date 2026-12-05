(function splash(window, document) {
    const guestSession = window.ScrumPokerGuestSession;
    const form = document.getElementById('create-room-form');
    const roomInput = document.getElementById('room-name-input');
    const nameInput = document.getElementById('host-name-input');
    const button = document.getElementById('create-room-button');
    const errorEl = document.getElementById('create-error');
    const storageNotice = document.getElementById('storage-notice');
    const continueButton = document.getElementById('storage-continue-button');
    const verifyNotice = document.getElementById('verify-unavailable');
    const reloadButton = document.getElementById('verify-reload-button');
    const buttonLabel = button.querySelector('.lp-btn-label');
    const IDLE_LABEL = buttonLabel.textContent;

    const ERROR_COPY = {
        rate_limited: "You've created a lot of rooms recently. Try again later.",
        capacity: 'Sprintpoker is very busy right now. Try again in a few minutes.',
        verify_failed: "Couldn't verify you're human — try again in a moment.",
        verify_unavailable: "Couldn't verify you're human — try again in a moment.",
        invalid_request: 'Enter a room name and your name.'
    };
    const FALLBACK_COPY = 'Something went wrong. Try again in a moment.';
    const TICK_COPY = "Tick the box to show you're human.";
    // Notice copy lives here, not in the HTML, so crawlers never read it as page text.
    const STORAGE_COPY = "Your browser blocked saving this room's host key. If you leave or refresh, you may need another facilitator to restore your Facilitator role.";
    const VERIFY_COPY = "Verification couldn't load. Check any content blocker for challenges.cloudflare.com, then reload.";

    let turnstileToken = null;
    let widget = null;
    let verifyBroken = false;
    let onContinue = null;

    function showError(message) {
        errorEl.textContent = message;
        errorEl.classList.remove('hidden');
    }

    function hideError() {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
    }

    function setPending(pending) {
        button.disabled = pending || verifyBroken;
        button.setAttribute('aria-busy', String(pending));
        buttonLabel.textContent = pending ? 'Creating room...' : IDLE_LABEL;
    }

    function showVerifyUnavailable() {
        verifyBroken = true;
        turnstileToken = null;
        button.disabled = true;
        document.getElementById('verify-unavailable-text').textContent = VERIFY_COPY;
        verifyNotice.classList.remove('hidden');
    }

    function receiveToken(token) {
        turnstileToken = token;
        if (errorEl.textContent === TICK_COPY) hideError();
    }

    function expireToken() {
        turnstileToken = null;
        showError(TICK_COPY);
    }

    function tokenReady() {
        if (verifyBroken) return false;
        if (!turnstileToken) showError(TICK_COPY);
        return Boolean(turnstileToken);
    }

    function showStorageNotice(next) {
        onContinue = next;
        document.getElementById('storage-notice-text').textContent = STORAGE_COPY;
        storageNotice.classList.remove('hidden');
        continueButton.focus();
    }

    function hideStorageNotice() {
        onContinue = null;
        storageNotice.classList.add('hidden');
    }

    function goToRoom(shareToken) {
        location.assign('/join?token=' + encodeURIComponent(shareToken));
    }

    // `warned`: the notice was already accepted before the room was created.
    function enterRoom({ shareToken, hostKey }, name, warned) {
        const hostSaved = guestSession.saveHost(guestSession.safeStorage('localStorage'), { token: shareToken, hostKey });
        guestSession.save(guestSession.safeStorage('sessionStorage'), { token: shareToken, name });
        if (hostSaved || warned) return goToRoom(shareToken);
        showStorageNotice(() => goToRoom(shareToken));
    }

    function failCreate(error) {
        setPending(false);
        turnstileToken = null;
        if (widget) widget.reset();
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

    async function submitRoom(roomName, name, warned = false) {
        hideError();
        setPending(true);
        try {
            const { ok, body } = await postRoom(roomName);
            if (ok) return enterRoom(body, name, warned);
            failCreate(body.error);
        } catch {
            failCreate(null);
        }
    }

    // A blocked host-key store is announced before the room exists, so no
    // room sits unclaimed behind the notice.
    function createRoom(event) {
        event.preventDefault();
        const roomName = roomInput.value.trim();
        const name = nameInput.value.trim();
        if (!roomName || !name) return showError(ERROR_COPY.invalid_request);
        if (!tokenReady()) return;
        if (guestSession.canStore(guestSession.safeStorage('localStorage'))) return submitRoom(roomName, name);
        hideError();
        showStorageNotice(() => {
            if (!tokenReady()) return;
            hideStorageNotice();
            submitRoom(roomName, name, true);
        });
    }

    form.addEventListener('submit', createRoom);
    continueButton.addEventListener('click', () => { if (onContinue) onContinue(); });
    reloadButton.addEventListener('click', () => location.reload());

    // Turnstile loads on the first interaction with the form, not on page load,
    // so a token is issued only to someone about to create a room (Cloudflare
    // flags a widget whose tokens are mostly never verified).
    function startVerify() {
        form.removeEventListener('focusin', startVerify);
        form.removeEventListener('pointerdown', startVerify);
        window.ScrumPokerTurnstile.mount('#turnstile-widget', {
            size: 'flexible',
            onToken: receiveToken,
            onExpired: expireToken,
            onUnavailable: showVerifyUnavailable
        }).then((mounted) => { widget = mounted; }).catch(showVerifyUnavailable);
    }
    form.addEventListener('focusin', startVerify);
    form.addEventListener('pointerdown', startVerify);
})(window, document);
