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

For a normal deployment after a PR has merged to `main`, follow the
[deploy runbook](#deploy-runbook) below. The order matters: Apache is made safe
before the new app can create share links.

## Runtime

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

## Deploy runbook

Run these in order, one command at a time, in the same terminal on the
production box (`ssh ionos`). Confirm each result before the next step. The old
app keeps serving until step D1.

### A. App prep (old app keeps running)

1. Pull the merged `main`:

   ```bash
   git -C /var/www/scrumpoker pull --ff-only origin main
   ```

2. Install production dependencies:

   ```bash
   npm ci --omit=dev --prefix /var/www/scrumpoker
   ```

3. Discover the env file the unit reads. Look for the `EnvironmentFile=` line;
   that path is the env file for the rest of this runbook:

   ```bash
   systemctl cat scrumpoker
   ```

4. Edit that file (manual). Set `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` and
   `PORT=3000`, and delete the removed variables listed under Environment. Keys come
   from the Cloudflare dashboard: create a Turnstile widget for hostname
   `sprintpoker.uk` first.

5. Check each key on its own without printing values. Each command must print `1`.
   Use the path from step 3 as `ENVFILE`:

   ```bash
   sudo grep -c '^TURNSTILE_SITE_KEY=..*' ENVFILE
   ```

   ```bash
   sudo grep -c '^TURNSTILE_SECRET_KEY=..*' ENVFILE
   ```

   ```bash
   sudo grep -c '^PORT=3000$' ENVFILE
   ```

### B. Apache first, before the new app can create rooms

The share token travels in `/join?token=...`, so no log may record query strings.
Debian's `other-vhosts-access-log` conf writes `%r` (the full request line,
query included) for every virtual host that has no `CustomLog` of its own, so it
must go too.

1. List every log destination, including piped and non-default ones:

   ```bash
   sudo apache2ctl -S
   ```

   ```bash
   sudo grep -rn "CustomLog\|TransferLog\|ErrorLog\|LogFormat" /etc/apache2
   ```

   Note every file or pipe target these show; step C greps each one.

2. Disable the Debian catch-all:

   ```bash
   sudo a2disconf other-vhosts-access-log
   ```

3. Edit the vhost (manual) so its `CustomLog` uses a query-free format. The live
   file is `/etc/apache2/sites-available/scrum-poker.uk-le-ssl.conf`; the name is
   historical and the public domain is `sprintpoker.uk`:

   ```bash
   sudoedit /etc/apache2/sites-available/scrum-poker.uk-le-ssl.conf
   ```

   It must contain these lines (`%U` is the path without the query string), and
   no other `CustomLog` using `%r` or `combined`:

   ```apache
   LogFormat "%h %l %u %t \"%m %U %H\" %>s %b \"%{User-Agent}i\"" nologquery
   CustomLog ${APACHE_LOG_DIR}/sprintpoker-access.log nologquery
   ProxyPass /ws ws://127.0.0.1:3000/ws
   ProxyPassReverse /ws ws://127.0.0.1:3000/ws
   ProxyPass / http://127.0.0.1:3000/
   ProxyPassReverse / http://127.0.0.1:3000/
   ```

   Apache appends the peer address to any client `X-Forwarded-For`, and the app
   trusts only the last entry (`trust proxy 1`). Do not add `ProxyAddHeaders Off`
   or a `RequestHeader` rule that overwrites or unsets it. Do not set
   `Referrer-Policy` or the CSP at the edge; the app owns both.

4. Enable the modules:

   ```bash
   sudo a2enmod proxy proxy_http proxy_wstunnel headers
   ```

5. Test, then reload:

   ```bash
   sudo apache2ctl configtest
   ```

   ```bash
   sudo systemctl reload apache2
   ```

### C. Probe before restarting the app

1. Generate a one-off probe value:

   ```bash
   PROBE=$(openssl rand -hex 8)
   ```

2. Send it as both a path and a query token:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' "https://sprintpoker.uk/probe-$PROBE?token=$PROBE"
   ```

3. Positive check: the vhost's own access log must contain the path exactly once
   (expected `1`). This proves the request reached this vhost and was logged:

   ```bash
   sudo grep -c "probe-$PROBE" /var/log/apache2/sprintpoker-access.log
   ```

4. Negative check: every log destination found in B1 must not contain the token
   (expected `0` each). Include the default directory, and every path outside
   `/var/log/apache2` or the target file of a piped logger that B1 revealed:

   ```bash
   sudo grep -rc "token=$PROBE" /var/log/apache2
   ```

   Because the probe path is unique and step 3 proved it was logged, a `0` here
   cannot mean the request simply went unlogged. A non-zero count means a log
   still records queries: fix it before going further.

### D. Cutover

1. Restart the app:

   ```bash
   sudo systemctl restart scrumpoker
   ```

2. Check the service:

   ```bash
   sudo systemctl status scrumpoker --no-pager
   ```

3. Loopback health. The app refuses to start without both Turnstile keys, so a
   healthy answer also proves they were read. The app listens on `127.0.0.1` only;
   `http://194.164.124.172:3000/health` from another machine must refuse the
   connection:

   ```bash
   curl -fsS -w '\n' http://127.0.0.1:3000/health
   ```

4. Manual browser check, no command: open `https://sprintpoker.uk/`, complete the
   real Turnstile challenge and create a room. Automated tests stub the
   verification and cannot prove this.

5. Only then deploy the Hub tile, which publishes the link.

Service logs need sudo:

```bash
sudo journalctl -u scrumpoker -n 50 --no-pager
```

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

## Reverse Proxy

Production uses Apache, not Nginx. It terminates TLS and forwards HTTP and
WebSocket traffic to Node. The directives are in runbook step B3, and an example
vhost with mirrored security headers is in `README.md`.
