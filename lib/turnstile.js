'use strict';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const OK = Object.freeze({ ok: true });
const REJECTED = Object.freeze({ ok: false, reason: 'rejected' });
const UNAVAILABLE = Object.freeze({ ok: false, reason: 'unavailable' });

// Fails closed: anything other than an explicit success for our hostname is a refusal.
function createTurnstileVerifier({ secret, expectedHostname, fetchImpl = fetch, timeoutMs = 5000 }) {
  if (!secret) throw new Error('Turnstile secret is required');
  if (!expectedHostname) throw new Error('Turnstile expectedHostname is required');
  return async function verify(token, remoteip) {
    const body = new URLSearchParams({ secret, response: String(token), remoteip: String(remoteip) });
    let result;
    try {
      const res = await fetchImpl(SITEVERIFY_URL, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return UNAVAILABLE;
      result = await res.json();
      if (result === null || typeof result !== 'object') return UNAVAILABLE;
    } catch {
      return UNAVAILABLE;
    }
    const valid = result.success === true && result.hostname === expectedHostname;
    return valid ? OK : REJECTED;
  };
}

function readTurnstileConfig(env) {
  for (const name of ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY']) {
    if (!env[name]) throw new Error(`${name} is required`);
  }
  return {
    siteKey: env.TURNSTILE_SITE_KEY,
    secret: env.TURNSTILE_SECRET_KEY,
    expectedHostname: env.TURNSTILE_EXPECTED_HOSTNAME || 'sprintpoker.uk',
  };
}

module.exports = { createTurnstileVerifier, readTurnstileConfig };
