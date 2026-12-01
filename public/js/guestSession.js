(function attachGuestSession(window) {
    const STORAGE_KEY = 'scrumPokerGuest';
    const HOST_KEY = 'scrumPokerHost';
    const PROBE_KEY = 'scrumPokerProbe';
    const MAX_HOST_ROOMS = 5;

    // Reading the storage global itself throws when site storage is blocked.
    function safeStorage(name) {
        try {
            return window[name];
        } catch {
            return null;
        }
    }

    function load(storage, token) {
        try {
            const entry = JSON.parse(storage.getItem(STORAGE_KEY));
            if (!entry || entry.token !== token || !entry.name) return null;
            return { name: entry.name, rejoinKey: entry.rejoinKey };
        } catch {
            return null;
        }
    }

    // Returns false when storage is unavailable: the guest then rejoins by hand.
    function save(storage, { token, name, rejoinKey }) {
        try {
            storage.setItem(STORAGE_KEY, JSON.stringify({ token, name, rejoinKey }));
            return true;
        } catch {
            return false;
        }
    }

    function clear(storage) {
        try {
            storage.removeItem(STORAGE_KEY);
        } catch { /* storage unavailable */ }
    }

    function isHostEntry(entry) {
        return Boolean(entry) && typeof entry.token === 'string' && typeof entry.hostKey === 'string' && entry.hostKey !== '';
    }

    // Oldest first. An older release stored a single {token, hostKey} object.
    function readHosts(storage) {
        try {
            const stored = JSON.parse(storage.getItem(HOST_KEY));
            return (Array.isArray(stored) ? stored : [stored]).filter(isHostEntry);
        } catch {
            return [];
        }
    }

    // Keeps the most recent rooms only.
    // Returns false when the write failed: a refresh then loses the host role.
    function saveHost(storage, { token, hostKey }) {
        try {
            const hosts = readHosts(storage).filter((entry) => entry.token !== token);
            hosts.push({ token, hostKey });
            storage.setItem(HOST_KEY, JSON.stringify(hosts.slice(-MAX_HOST_ROOMS)));
            return true;
        } catch {
            return false;
        }
    }

    function canStore(storage) {
        try {
            storage.setItem(PROBE_KEY, '1');
            storage.removeItem(PROBE_KEY);
            return true;
        } catch {
            return false;
        }
    }

    function loadHostKey(storage, token) {
        const entry = readHosts(storage).find((host) => host.token === token);
        return entry ? entry.hostKey : null;
    }

    // Measured with a monotonic clock: the wall clock can jump.
    function createRetryWindow({ windowMs = 120000, now = () => performance.now() } = {}) {
        let startedAt = null;
        return {
            start() { if (startedAt === null) startedAt = now(); },
            expired() { return startedAt !== null && now() - startedAt >= windowMs; },
            stop() { startedAt = null; }
        };
    }

    // Reconnects with backoff. A deadline armed by the first begin() gives up
    // even if a reopened socket never opens and never closes.
    function createReconnector(options) {
        const { reopen, onWait, onGiveUp, windowMs = 120000, now } = options;
        const setTimer = options.setTimer || ((fn, ms) => setTimeout(fn, ms));
        const clearTimer = options.clearTimer || ((id) => clearTimeout(id));
        const retry = createRetryWindow({ windowMs, now });
        const backoff = window.ScrumPokerReconnect.createBackoff({ baseMs: 1000, maxMs: 15000 });
        let active = false;
        let timer = null;
        let deadline = null;

        function stop() {
            active = false;
            retry.stop();
            backoff.reset();
            clearTimer(timer);
            clearTimer(deadline);
        }

        function giveUp() {
            if (!active) return;
            stop();
            onGiveUp();
        }

        function begin() {
            if (active) return;
            active = true;
            retry.start();
            deadline = setTimer(giveUp, windowMs);
        }

        function schedule() {
            if (!active) return;
            if (retry.expired()) return giveUp();
            onWait();
            clearTimer(timer);
            timer = setTimer(reopen, backoff.next());
        }

        return { begin, active: () => active, schedule, stop };
    }

    window.ScrumPokerGuestSession = { safeStorage, load, save, clear, saveHost, loadHostKey, canStore, createRetryWindow, createReconnector };
})(window);
