module.exports = require('@playwright/test').defineConfig({
  testDir: './tests/e2e',
  // One server holds every room in memory and the creation cap is per IP, so
  // files run one at a time.
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  timeout: 30 * 1000,
  use: {
    baseURL: 'http://127.0.0.1:3066',
    headless: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node server.js',
    url: 'http://127.0.0.1:3066/health',
    reuseExistingServer: false,
    env: {
      PORT: '3066',
      // Cloudflare's always-pass test keys; its test secret reports hostname example.com.
      TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      TURNSTILE_EXPECTED_HOSTNAME: 'example.com',
      ROOM_CREATE_PER_IP_PER_HOUR: '1000',
    },
  },
});
