# Sprintpoker Deployment

This runbook documents the current deployment assumptions after moving the repository to GitHub.

## Repository Remotes

GitHub is the primary source of truth:

```bash
git remote -v
```

Expected primary remote:

```text
origin  git@github-scrumpoker:davidmjackson/scrumpoker.git
```

The previous Bitbucket remote may remain as a backup remote named `bitbucket`:

```text
bitbucket  git@bitbucket-scrumpoker-new:epicnerd/scrum-poker.git
```

Do not delete the Bitbucket remote until production deployment has been confirmed to pull from GitHub.

## SSH Key

This server uses a dedicated SSH host alias for the GitHub Scrum Poker repository:

```sshconfig
Host github-scrumpoker
  HostName github.com
  User git
  IdentityFile /home/davidj/.ssh/scrumpoker_github_ed25519
  IdentitiesOnly yes
```

The public key is configured as a GitHub deploy key for `davidmjackson/scrumpoker`. It needs write access for pushes from this server.

## Branches

Primary branch:

```text
main
```

Legacy branch retained from the original repository:

```text
master
```

Use feature branches for development work and merge to `main` after checks pass.

## The sibling `suite` checkout

`tests/theme-drift.test.js` reads the Instrument foundation from
`../suite/shared/theme`, so `suite` must be cloned alongside this repository:

```text
<parent>/scrumpoker
<parent>/suite
```

The app itself has no runtime dependency on `suite`; only the theme drift test
and CI do.

## Local Verification

Run these checks before pushing application changes:

```bash
npm ci
node --check server.js
node --check playwright.config.js
for file in lib/*.js; do node --check "$file"; done
for file in public/js/*.js; do node --check "$file"; done
for file in tests/*.test.js; do node --check "$file"; done
for file in tests/e2e/*.js; do node --check "$file"; done
git diff --check
npm test
npm run test:e2e
npm audit --omit=dev
```

If Playwright browsers are not installed locally, run:

```bash
npx playwright install chromium
```

## GitHub Actions

CI is defined in:

```text
.github/workflows/ci.yml
```

It checks out this repository and `davidmjackson/suite` as siblings under the
runner workspace, then runs:

- `npm ci`
- `npx playwright install --only-shell chromium` (browser cached by Playwright version)
- `node --check` on `server.js`, `playwright.config.js`, `lib/*.js`, `public/js/*.js`, `tests/*.test.js` and `tests/e2e/*.js`
- `npm test`
- `npm run test:e2e`
- `npm audit --omit=dev`

The suite checkout tracks its default branch, so a change to the Instrument
foundation can turn this repository's CI red, which is what
`tests/theme-drift.test.js` is for.

CI uses Node.js 24 and opts JavaScript actions into the Node 24 runtime with `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24=true`.

GitHub repository settings should make `main` the default branch and require CI to pass before merging.

## Production Deploy

On the production checkout, confirm the remote points to GitHub:

```bash
git remote -v
```

If production still points `origin` at Bitbucket, rename the old remote and add GitHub as `origin`:

```bash
git remote rename origin bitbucket
git remote add origin git@github-scrumpoker:davidmjackson/scrumpoker.git
git fetch origin
git switch main
git pull --ff-only origin main
```

For normal deployments after a PR has been merged to `main`, run the pull and commit confirmation as one command:

```bash
cd /var/www/scrumpoker && git fetch origin && git switch main && git pull --ff-only origin main && git rev-parse --short=12 HEAD
```

Confirm the printed commit matches the merged `main` commit you intend to deploy.

Then restart and check the service:

```bash
sudo systemctl restart scrumpoker
```

```bash
sudo systemctl status scrumpoker --no-pager
```

## Runtime

Install production dependencies:

```bash
npm ci --omit=dev
```

Run the app under systemd (`scrumpoker.service`). It listens on `127.0.0.1` only,
so the reverse proxy is the sole way in.

### Environment

| Variable | Required | Meaning |
|---|---|---|
| `PORT` | no | Listen port on `127.0.0.1`. The code default is `3005` when unset; production sets `PORT=3000` to match the vhost. The Apache `ProxyPass` target must match. |
| `TURNSTILE_SITE_KEY` | yes | Cloudflare Turnstile site key served to the splash page. Startup fails without it. |
| `TURNSTILE_SECRET_KEY` | yes | Turnstile secret used for server-side verification. Startup fails without it. |
| `TURNSTILE_EXPECTED_HOSTNAME` | no | Hostname the Turnstile token must have been issued for. Default `sprintpoker.uk`. |
| `ROOM_CREATE_PER_IP_PER_HOUR` | no | Room creations allowed per client IP per hour. Integer 1 to 10000. Default `10`. |

`.env.example` lists them with placeholder values. Keep the real env file out of
git and treat the Turnstile secret as a secret.

The app no longer reads the `HUB_*` variables, `COOKIE_DOMAIN`,
`APP_SESSIONS_DB`, `APP_NAME` or `APP_BASE_URL`. Delete them from the production
env file.

Rooms live only in process memory, so a restart ends every live room. Restart
between sessions.

## Deploy-time checks

Run each of these, one at a time, on the production box and confirm the result
before moving on.

1. **The app is reachable only on loopback.** From the server:

   ```bash
   curl -fsS -w '\n' http://127.0.0.1:3000/health
   ```

   From any other machine, `http://194.164.124.172:3000/health` must refuse the
   connection.

2. **The vhost proxies `/` and `/ws` and appends `X-Forwarded-For`.** The live vhost
   file is `/etc/apache2/sites-available/scrum-poker.uk-le-ssl.conf`. The filename
   is historical; the public domain is `sprintpoker.uk`. Confirm it contains:

   ```apache
   ProxyPass /ws ws://127.0.0.1:3000/ws
   ProxyPassReverse /ws ws://127.0.0.1:3000/ws
   ProxyPass / http://127.0.0.1:3000/
   ProxyPassReverse / http://127.0.0.1:3000/
   ```

   The vhost needs `proxy`, `proxy_http`, `proxy_wstunnel` and `headers` enabled.
   Check the WebSocket module:

   ```bash
   apache2ctl -M | grep proxy_wstunnel
   ```

   mod_proxy appends the peer address to any client-supplied `X-Forwarded-For`,
   and the app trusts only the last entry (`trust proxy 1`). Do not add
   `ProxyAddHeaders Off` or a `RequestHeader` rule that overwrites or unsets it.

3. **Access logs record no query strings.** The share token travels in
   `/join?token=...`, and `%r` would write it to disk. In the vhost, define a
   format that uses `%U` (path only) and point `CustomLog` at it:

   ```apache
   LogFormat "%h %l %u %t \"%m %U %H\" %>s %b \"%{User-Agent}i\"" nologquery
   CustomLog ${APACHE_LOG_DIR}/sprintpoker-access.log nologquery
   ```

   Verify on the box, one command at a time. First list every `CustomLog` in use:

   ```bash
   grep -rn "CustomLog" /etc/apache2/sites-enabled/
   ```

   Then send a request carrying a probe token:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' "https://sprintpoker.uk/join?token=probe"
   ```

   Then count the probe in the access log (use the path from the `CustomLog` line;
   the expected count is `0`):

   ```bash
   sudo grep -c probe /var/log/apache2/sprintpoker-access.log
   ```

   Remove or re-point any other `CustomLog` in the vhost that still uses `%r` or
   the `combined` format.

4. **Turnstile widget exists (manual, Cloudflare dashboard; no command).** In the Cloudflare dashboard create a Turnstile widget
   for hostname `sprintpoker.uk`. Put its site key and secret in
   `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` in the service's env file.

5. **The real widget passes (manual browser check; no command).** After the restart, open `https://sprintpoker.uk/` in a
   browser, complete the challenge and create a room. Automated tests stub
   the verification and cannot prove this.

## Health Check

After restarting the app, verify the public health endpoint:

```bash
curl -fsS -w '\n' https://sprintpoker.uk/health
```

Expected response shape:

```json
{
  "status": "ok",
  "version": "1.0.0",
  "commit": "abc123def456",
  "uptime": 12.34,
  "rooms": 0
}
```

Service logs need sudo:

```bash
sudo journalctl -u scrumpoker -n 50 --no-pager
```

## Reverse Proxy

Production uses Apache, not Nginx. It terminates TLS and forwards HTTP and
WebSocket traffic to Node; see the directives in check 2 above. The example
vhost with mirrored security headers is in `README.md`.
