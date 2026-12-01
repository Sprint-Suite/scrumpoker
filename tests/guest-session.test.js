"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function loadGuestSession(win = {}) {
  for (const file of ["reconnect.js", "guestSession.js"]) {
    new Function("window", fs.readFileSync(path.join(__dirname, "../public/js", file), "utf8"))(win);
  }
  return win.ScrumPokerGuestSession;
}
const { safeStorage, load, save, clear, saveHost, loadHostKey, canStore, createRetryWindow, createReconnector } = loadGuestSession();

function stubStorage() {
  const data = new Map();
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k)
  };
}
const KEY = "a".repeat(32);

test("save then load round-trips the name and key", () => {
  const storage = stubStorage();
  save(storage, { token: "t1", name: "Guest", rejoinKey: KEY });
  assert.deepEqual(load(storage, "t1"), { name: "Guest", rejoinKey: KEY });
});

test("load returns null for another token, bad JSON or nothing stored", () => {
  const storage = stubStorage();
  assert.equal(load(storage, "t1"), null);
  save(storage, { token: "t1", name: "Guest", rejoinKey: KEY });
  assert.equal(load(storage, "t2"), null);
  storage.setItem("scrumPokerGuest", "{not json");
  assert.equal(load(storage, "t1"), null);
});

test("clear removes the entry", () => {
  const storage = stubStorage();
  save(storage, { token: "t1", name: "Guest", rejoinKey: KEY });
  clear(storage);
  assert.equal(load(storage, "t1"), null);
});

test("saveHost/loadHostKey round-trip", () => {
  const storage = stubStorage();
  saveHost(storage, { token: "t1", hostKey: KEY });
  assert.equal(loadHostKey(storage, "t1"), KEY);
});

test("loadHostKey for an unknown token is null", () => {
  const storage = stubStorage();
  saveHost(storage, { token: "t1", hostKey: KEY });
  assert.equal(loadHostKey(storage, "t3"), null);
});

test("creating a second room keeps the first room's host key", () => {
  const storage = stubStorage();
  saveHost(storage, { token: "t1", hostKey: KEY });
  saveHost(storage, { token: "t2", hostKey: "b".repeat(32) });
  assert.equal(loadHostKey(storage, "t1"), KEY);
  assert.equal(loadHostKey(storage, "t2"), "b".repeat(32));
});

test("only the 5 most recent rooms are kept, oldest evicted", () => {
  const storage = stubStorage();
  for (let i = 1; i <= 6; i++) saveHost(storage, { token: `t${i}`, hostKey: `k${i}` });
  assert.equal(loadHostKey(storage, "t1"), null);
  for (let i = 2; i <= 6; i++) assert.equal(loadHostKey(storage, `t${i}`), `k${i}`);
  assert.equal(JSON.parse(storage.getItem("scrumPokerHost")).length, 5);
});

test("saving a room again moves it to newest instead of duplicating it", () => {
  const storage = stubStorage();
  for (let i = 1; i <= 5; i++) saveHost(storage, { token: `t${i}`, hostKey: `k${i}` });
  saveHost(storage, { token: "t1", hostKey: "k1" });
  saveHost(storage, { token: "t6", hostKey: "k6" });
  assert.equal(loadHostKey(storage, "t1"), "k1");
  assert.equal(loadHostKey(storage, "t2"), null);
  assert.equal(JSON.parse(storage.getItem("scrumPokerHost")).length, 5);
});

test("an old single-entry host record still loads and survives the next save", () => {
  const storage = stubStorage();
  storage.setItem("scrumPokerHost", JSON.stringify({ token: "old", hostKey: KEY }));
  assert.equal(loadHostKey(storage, "old"), KEY);
  saveHost(storage, { token: "new", hostKey: "b".repeat(32) });
  assert.equal(loadHostKey(storage, "old"), KEY);
  assert.equal(loadHostKey(storage, "new"), "b".repeat(32));
});

test("a corrupt host record is ignored and replaced on the next save", () => {
  const storage = stubStorage();
  storage.setItem("scrumPokerHost", "{not json");
  assert.equal(loadHostKey(storage, "t1"), null);
  assert.equal(saveHost(storage, { token: "t1", hostKey: KEY }), true);
  assert.equal(loadHostKey(storage, "t1"), KEY);
  storage.setItem("scrumPokerHost", JSON.stringify([null, 7, { token: "t2" }, { token: "t3", hostKey: KEY }]));
  assert.equal(loadHostKey(storage, "t2"), null);
  assert.equal(loadHostKey(storage, "t3"), KEY);
});

test("storage throwing → null, no exception", () => {
  const boom = () => { throw new Error("denied"); };
  const storage = { getItem: boom, setItem: boom, removeItem: boom };
  assert.doesNotThrow(() => saveHost(storage, { token: "t1", hostKey: KEY }));
  assert.equal(loadHostKey(storage, "t1"), null);
});

test("save and saveHost report whether the write succeeded", () => {
  const storage = stubStorage();
  assert.equal(save(storage, { token: "t1", name: "G" }), true);
  assert.equal(saveHost(storage, { token: "t1", hostKey: KEY }), true);
  const boom = () => { throw new Error("QuotaExceededError"); };
  const full = { getItem: boom, setItem: boom, removeItem: boom };
  assert.equal(save(full, { token: "t1", name: "G" }), false);
  assert.equal(saveHost(full, { token: "t1", hostKey: KEY }), false);
  assert.equal(save(null, { token: "t1", name: "G" }), false);
  assert.equal(saveHost(null, { token: "t1", hostKey: KEY }), false);
});

test("canStore probes with a test key and leaves nothing behind", () => {
  const storage = stubStorage();
  assert.equal(canStore(storage), true);
  assert.equal(storage.data.size, 0);
  const boom = () => { throw new Error("denied"); };
  assert.equal(canStore({ getItem: boom, setItem: boom, removeItem: boom }), false);
  assert.equal(canStore(null), false);
});

test("the retry window expires at exactly windowMs", () => {
  let t = 1000;
  const retry = createRetryWindow({ now: () => t });
  assert.equal(retry.expired(), false);
  retry.start();
  t = 1000 + 119999;
  assert.equal(retry.expired(), false);
  t = 1000 + 120000;
  assert.equal(retry.expired(), true);
});

test("a second start does not restart the window; stop clears it", () => {
  let t = 0;
  const retry = createRetryWindow({ now: () => t });
  retry.start();
  t = 100000;
  retry.start();
  t = 120000;
  assert.equal(retry.expired(), true);
  retry.stop();
  assert.equal(retry.expired(), false);
});

// A manual clock whose timers fire in order as it advances.
function fakeClock() {
  let t = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { timers.set(nextId, { fn, at: t + ms }); return nextId++; },
    clearTimer: (id) => timers.delete(id),
    pending: () => timers.size,
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = end;
    }
  };
}

function reconnectorWith(clock) {
  const calls = { reopen: 0, giveUp: 0 };
  const reconnector = createReconnector({
    reopen: () => { calls.reopen += 1; },
    onWait: () => {},
    onGiveUp: () => { calls.giveUp += 1; },
    ...clock
  });
  return { reconnector, calls };
}

test("a reopen that never settles still reaches give-up at the deadline, once", () => {
  const clock = fakeClock();
  const { reconnector, calls } = reconnectorWith(clock);
  reconnector.begin();
  reconnector.schedule();
  clock.advance(1500);
  assert.equal(calls.reopen, 1);
  clock.advance(118499);
  assert.equal(calls.giveUp, 0);
  clock.advance(1);
  assert.equal(calls.giveUp, 1);
  reconnector.schedule();
  clock.advance(500000);
  assert.equal(calls.giveUp, 1);
  assert.equal(reconnector.active(), false);
});

test("stop() cancels the deadline and the pending reopen", () => {
  const clock = fakeClock();
  const { reconnector, calls } = reconnectorWith(clock);
  reconnector.begin();
  reconnector.schedule();
  reconnector.stop();
  clock.advance(500000);
  assert.deepEqual(calls, { reopen: 0, giveUp: 0 });
});

test("repeated begin() and schedule() do not extend the deadline", () => {
  const clock = fakeClock();
  const { reconnector, calls } = reconnectorWith(clock);
  reconnector.begin();
  clock.advance(60000);
  reconnector.begin();
  assert.equal(clock.pending(), 1);
  reconnector.schedule();
  clock.advance(59999);
  assert.equal(calls.giveUp, 0);
  clock.advance(1);
  assert.equal(calls.giveUp, 1);
});

test("safeStorage returns the storage, or null when reading the global throws", () => {
  const storage = stubStorage();
  assert.equal(loadGuestSession({ localStorage: storage }).safeStorage("localStorage"), storage);
  const win = { get localStorage() { throw new Error("SecurityError"); } };
  const blocked = loadGuestSession(win);
  assert.equal(blocked.safeStorage("localStorage"), null);
  assert.equal(blocked.load(null, "t1"), null);
  assert.doesNotThrow(() => { blocked.save(null, { token: "t1", name: "G" }); blocked.clear(null); blocked.saveHost(null, { token: "t", hostKey: KEY }); });
  assert.equal(blocked.loadHostKey(null, "t"), null);
});
