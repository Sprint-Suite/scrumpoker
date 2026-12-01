"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const request = require("supertest");
const { createHttpApp } = require("../lib/httpApp");
const { makeSecurityHeaders, DEFAULT_CSP } = require("../middleware/securityHeaders");

function build() {
  return createHttpApp({
    publicDir: path.join(__dirname, "..", "public"),
    createRoom: (_req, res) => res.status(201).end(),
    turnstileSiteKey: "k",
    getRoomCount: () => 0,
    buildInfo: { version: "t", commit: "c" },
  });
}

// ── HTTP route response headers ───────────────────────────────────────────────

test("GET /health carries X-Frame-Options: DENY", async () => {
  const res = await request(build()).get("/health");
  assert.equal(res.headers["x-frame-options"], "DENY");
});

test("GET /health carries X-Content-Type-Options: nosniff", async () => {
  const res = await request(build()).get("/health");
  assert.equal(res.headers["x-content-type-options"], "nosniff");
});

test("Referrer-Policy is no-referrer on the room page, the API and static assets", async () => {
  for (const p of ["/health", "/join", "/join.html", "/js/splash.js", "/css/poker.css", "/api/config", "/ws", "/license"]) {
    const res = await request(build()).get(p);
    assert.equal(res.headers["referrer-policy"], "no-referrer", p);
  }
  const post = await request(build()).post("/api/rooms").send({});
  assert.equal(post.headers["referrer-policy"], "no-referrer", "POST /api/rooms");
});

test("the splash page keeps strict-origin-when-cross-origin for Turnstile", async () => {
  for (const p of ["/", "/index.html", "/index"]) {
    const res = await request(build()).get(p);
    assert.equal(res.status, 200, p);
    assert.equal(res.headers["referrer-policy"], "strict-origin-when-cross-origin", p);
  }
});

test("GET /health carries Strict-Transport-Security with max-age=31536000", async () => {
  const res = await request(build()).get("/health");
  assert.ok(
    res.headers["strict-transport-security"].includes("max-age=31536000"),
    "HSTS max-age present"
  );
  assert.ok(
    res.headers["strict-transport-security"].includes("includeSubDomains"),
    "HSTS includeSubDomains present"
  );
});

test("GET /health carries Permissions-Policy containing camera=()", async () => {
  const res = await request(build()).get("/health");
  assert.ok(
    res.headers["permissions-policy"].includes("camera=()"),
    `Permissions-Policy missing camera=(): ${res.headers["permissions-policy"]}`
  );
});

test("GET /health Permissions-Policy contains accelerometer=()", async () => {
  const res = await request(build()).get("/health");
  assert.ok(
    res.headers["permissions-policy"].includes("accelerometer=()"),
    `Permissions-Policy missing accelerometer=(): ${res.headers["permissions-policy"]}`
  );
});

test("GET /health Permissions-Policy contains gyroscope=()", async () => {
  const res = await request(build()).get("/health");
  assert.ok(
    res.headers["permissions-policy"].includes("gyroscope=()"),
    `Permissions-Policy missing gyroscope=(): ${res.headers["permissions-policy"]}`
  );
});

test("GET /health Permissions-Policy contains usb=()", async () => {
  const res = await request(build()).get("/health");
  assert.ok(
    res.headers["permissions-policy"].includes("usb=()"),
    `Permissions-Policy missing usb=(): ${res.headers["permissions-policy"]}`
  );
});

test("GET /health carries Content-Security-Policy with script-src 'self'", async () => {
  const res = await request(build()).get("/health");
  const csp = res.headers["content-security-policy"];
  assert.ok(csp.includes("script-src 'self'"), `CSP missing script-src 'self': ${csp}`);
});

test("GET /health CSP does NOT contain unsafe-inline in script-src", async () => {
  const res = await request(build()).get("/health");
  const csp = res.headers["content-security-policy"];
  // Isolate the script-src directive and confirm it doesn't contain unsafe-inline.
  const scriptSrcMatch = csp.match(/script-src([^;]*)/);
  assert.ok(scriptSrcMatch, "script-src directive not found in CSP");
  assert.ok(
    !scriptSrcMatch[1].includes("'unsafe-inline'"),
    `script-src must not contain 'unsafe-inline': ${scriptSrcMatch[0]}`
  );
});

test("GET /health CSP connect-src includes wss:", async () => {
  const res = await request(build()).get("/health");
  const csp = res.headers["content-security-policy"];
  assert.ok(
    csp.includes("wss:"),
    `CSP connect-src must include wss: for WebSocket support: ${csp}`
  );
});

test("GET /health CSP connect-src includes ws:", async () => {
  const res = await request(build()).get("/health");
  const csp = res.headers["content-security-policy"];
  assert.ok(
    csp.includes("ws:"),
    `CSP connect-src must include ws: for WebSocket support: ${csp}`
  );
});

test("CSP allows Turnstile in script-src and frame-src", async () => {
  const res = await request(build()).get("/health");
  const csp = res.headers["content-security-policy"];
  assert.match(csp, /script-src [^;]*https:\/\/challenges\.cloudflare\.com/);
  assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com/);
});

test("no COEP header", async () => {
  for (const p of ["/health", "/"]) {
    const res = await request(build()).get(p);
    assert.equal(res.headers["cross-origin-embedder-policy"], undefined, p);
  }
});

// ── Unit tests: makeSecurityHeaders middleware ────────────────────────────────

test("makeSecurityHeaders sets all 6 required headers via fake res", () => {
  const headers = {};
  const fakeRes = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
  };
  let nextCalled = false;
  // Middleware signature is (_req, res, next)
  makeSecurityHeaders()({}, fakeRes, () => { nextCalled = true; });

  assert.ok(nextCalled, "next() must be called");
  assert.ok(headers["content-security-policy"], "CSP header set");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.ok(headers["strict-transport-security"].includes("max-age=31536000"), "HSTS set");
  assert.ok(headers["permissions-policy"].includes("camera=()"), "Permissions-Policy set");
});

test("makeSecurityHeaders DEFAULT_CSP uses connect-src 'self' (not wss:)", () => {
  assert.ok(DEFAULT_CSP.includes("connect-src 'self'"), "DEFAULT_CSP has connect-src 'self'");
  // The default should NOT have wss: — that's the poker-specific delta
  const connectSrcMatch = DEFAULT_CSP.match(/connect-src([^;]*)/);
  assert.ok(connectSrcMatch, "connect-src present in DEFAULT_CSP");
  assert.ok(
    !connectSrcMatch[1].includes("wss:"),
    "DEFAULT_CSP connect-src must not pre-include wss: (delta applied in httpApp)"
  );
});

test("makeSecurityHeaders accepts custom CSP with wss: delta", () => {
  const wsCsp = DEFAULT_CSP.replace("connect-src 'self'", "connect-src 'self' wss: ws:");
  const headers = {};
  const fakeRes = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
  };
  makeSecurityHeaders({ contentSecurityPolicy: wsCsp })({}, fakeRes, () => {});
  const csp = headers["content-security-policy"];
  assert.ok(csp.includes("wss:"), "custom CSP with wss: is passed through");
  assert.ok(csp.includes("ws:"), "custom CSP with ws: is passed through");
});

test("HTML, static and API responses carry the identical Permissions-Policy", async () => {
  const values = new Set();
  for (const p of ["/", "/join", "/privacy", "/js/splash.js", "/api/config", "/health", "/nope"]) {
    const res = await request(build()).get(p);
    values.add(res.headers["permissions-policy"]);
  }
  assert.equal(values.size, 1, [...values].join(" | "));
  assert.ok([...values][0].includes("usb=()"));
});
