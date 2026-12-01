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
| `NODE_ENV` | yes | Set to `production`. Without it the error handler returns error details to visitors. |
| `PORT` | no | Listen port on `127.0.0.1`. Default `3000`. The Apache `ProxyPass` target must match. |
| `TURNSTILE_SITE_KEY` | yes | Cloudflare Turnstile site key served to the splash page. Startup fails without it. |
| `TURNSTILE_SECRET_KEY` | yes | Turnstile secret used for server-side verification. Startup fails without it. |
| `TURNSTILE_EXPECTED_HOSTNAME` | no | Hostname the Turnstile token must have been issued for. Default `sprintpoker.uk`. |
| `ROOM_CREATE_PER_IP_PER_HOUR` | no | Room creations allowed per client IP per hour. Integer 1 to 10000. Default `10`. |

`.env.example` lists them with placeholder values. Keep the real env file out of
git and treat the Turnstile secret as a secret.

The app no longer reads the `HUB_*` variables, `COOKIE_DOMAIN`,
`APP_SESSIONS_DB`, `APP_NAME` or `APP_BASE_URL`. Delete them from the production
env file once the new app is running: the unit has `Restart=on-failure`, so an
old app that crashed before the cutover would need them to come back.

Do not remove `HUB_API_KEY_POKER` from the **Hub's** env file: `suite/hub/config.js`
still `required()`s it, so the Hub would refuse to start. Drop it there only after
the Hub stops requiring it (a Hub-side follow-up).

Rooms live only in process memory, so a restart ends every live room. Restart
between sessions.

## Deploy runbook

Run these in order, one command at a time, in the same terminal on the
production box (`ssh ionos`). Confirm each result before the next step. The old
app, with its old code and static files, keeps serving untouched until step D1.
This refines the agreed order: the pull and `npm ci` move from A to the start of
D, because `public/` is served from disk and an early pull would put the new
front end in front of the old server for the whole Apache window.

### A. Env prep (old app keeps running)

1. Check that `sprintpoker.uk` is not proxied through Cloudflare (orange cloud).
   The app trusts one proxy hop (`trust proxy 1`); behind Cloudflare that hop is
   Apache's peer, a Cloudflare edge IP, so every visitor would share a few
   addresses and the per-IP room cap would collapse. Expected output: only
   `194.164.124.172`:

   ```bash
   dig +short sprintpoker.uk A
   ```

2. Discover the env file the unit reads. Look for the `EnvironmentFile=` line;
   that path is the env file for the rest of this runbook:

   ```bash
   systemctl cat scrumpoker
   ```

3. Edit that file (manual). Set `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` and
   `PORT=3000`. Leave the removed variables until after D. Keys come
   from the Cloudflare dashboard: create a Turnstile widget for hostname
   `sprintpoker.uk` first.

4. Check each key on its own without printing values. Each command must print `1`.
   Use the path from step 2 as `ENVFILE`:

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
must go too. Vhosts without their own `CustomLog` (Retro, and Signal on port
80) then have no access log. Every grep below uses `-R`, not `-r`: the entries in
`sites-enabled` and `conf-enabled` are symlinks, and `-r` skips them without a
word.

1. List every virtual host, then every one that proxies to the app, then every
   log destination, including piped and non-default ones:

   ```bash
   sudo apache2ctl -S
   ```

   ```bash
   sudo grep -Rln "127.0.0.1:3000" /etc/apache2/sites-enabled
   ```

   ```bash
   sudo grep -Rn "CustomLog\|TransferLog\|ErrorLog\|LogFormat" /etc/apache2/apache2.conf /etc/apache2/sites-enabled /etc/apache2/conf-enabled
   ```

   Note every vhost serving `sprintpoker.uk`, `www.sprintpoker.uk`,
   `scrum-poker.uk` or `www.scrum-poker.uk` on port 80 or 443 (steps 3 and 4
   edit each one), and every file or pipe target the last command shows (step C
   greps each one).

2. Disable the Debian catch-all:

   ```bash
   sudo a2disconf other-vhosts-access-log
   ```

3. Edit the app vhost (manual). Each domain has its own pair of files in
   `/etc/apache2/sites-available/`: `sprintpoker.uk.conf` and
   `sprintpoker.uk-le-ssl.conf`, `scrum-poker.uk.conf` and
   `scrum-poker.uk-le-ssl.conf`. The app vhost is the 443 one for `sprintpoker.uk`:

   ```bash
   sudoedit /etc/apache2/sites-available/sprintpoker.uk-le-ssl.conf
   ```

   Its `ServerName` must be `sprintpoker.uk` with no `ServerAlias`, and it must
   contain these lines (`%U` is the path without the query string), with no other
   `CustomLog` using `%r` or `combined`:

   ```apache
   LogFormat "%h %l %u %t \"%m %U %H\" %>s %b \"%{User-Agent}i\"" nologquery
   CustomLog ${APACHE_LOG_DIR}/sprintpoker-access.log nologquery
   ProxyPass /ws ws://127.0.0.1:3000/ws
   ProxyPassReverse /ws ws://127.0.0.1:3000/ws
   ProxyPass / http://127.0.0.1:3000/
   ProxyPassReverse / http://127.0.0.1:3000/
   ```

   Delete any `Header` rule for `Strict-Transport-Security`,
   `X-Content-Type-Options`, `X-Frame-Options`, `Cross-Origin-Opener-Policy`,
   `Cross-Origin-Resource-Policy`, `Permissions-Policy`, `Referrer-Policy` or
   `Content-Security-Policy`. The app sends all of them, and an edge copy turns
   into a second header that silently disables COOP and CORP (step D6 checks).

   Apache appends the peer address to any client `X-Forwarded-For`, and the app
   trusts only the last entry (`trust proxy 1`). Do not add `ProxyAddHeaders Off`
   or a `RequestHeader` rule that overwrites or unsets it.

4. Redirect every other hostname (manual). The Turnstile check accepts only
   `sprintpoker.uk`, so `www.sprintpoker.uk`, `scrum-poker.uk` and
   `www.scrum-poker.uk` must not reach the app. In every other vhost step 1
   noted (the three aliases on 443, and all four names on 80), remove the
   `ProxyPass`, `ProxyPassReverse` and `RewriteRule`/`RewriteCond` lines, keep
   the TLS lines, and add exactly these. The other three files become redirect
   vhosts, keeping their `ServerAlias`. `www.sprintpoker.uk` on 443 is a
   `ServerAlias` of the app vhost: move it into a second `<VirtualHost *:443>`
   in the same file, with these lines and the same `sprintpoker.uk`
   certificate lines (that certificate covers both names):

   ```apache
   Redirect permanent / https://sprintpoker.uk/
   Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"
   LogFormat "%h %l %u %t \"%m %U %H\" %>s %b \"%{User-Agent}i\"" nologquery
   CustomLog ${APACHE_LOG_DIR}/sprintpoker-access.log nologquery
   ```

   `Redirect` keeps the path and query, so old `/join?token=...` links still work,
   and the query-free `CustomLog` keeps those tokens out of the log. These vhosts
   have no backend, so the HSTS line here is the only copy. Then the app
   must be proxied from one file only. Expected output: that single path:

   ```bash
   sudo grep -Rln "127.0.0.1:3000" /etc/apache2/sites-enabled
   ```

5. Enable the modules:

   ```bash
   sudo a2enmod proxy proxy_http proxy_wstunnel alias headers
   ```

6. Test, then reload:

   ```bash
   sudo apache2ctl configtest
   ```

   ```bash
   sudo systemctl reload apache2
   ```

7. Prove certificate renewal still works through the redirects:

   ```bash
   sudo certbot renew --dry-run
   ```

   A `rateLimited` "Service busy" failure is the staging server, not the
   config. Retry that one certificate with `--cert-name sprintpoker.uk`.

8. Check each redirect. Every command must print
   `301 https://sprintpoker.uk/r-check?x=1`:

   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://www.sprintpoker.uk/r-check?x=1'
   ```

   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://scrum-poker.uk/r-check?x=1'
   ```

   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://www.scrum-poker.uk/r-check?x=1'
   ```

   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://sprintpoker.uk/r-check?x=1'
   ```

   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://www.sprintpoker.uk/r-check?x=1'
   ```

   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://scrum-poker.uk/r-check?x=1'
   ```

   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://www.scrum-poker.uk/r-check?x=1'
   ```

### C. Probe before restarting the app

1. Generate a one-off probe value:

   ```bash
   PROBE=$(openssl rand -hex 8)
   ```

2. Send it as both a path and a query token through every hostname, over HTTPS
   then HTTP. Each prints four status codes:

   ```bash
   for h in sprintpoker.uk www.sprintpoker.uk scrum-poker.uk www.scrum-poker.uk; do curl -s -o /dev/null -w '%{http_code}\n' "https://$h/probe-$PROBE?token=$PROBE"; done
   ```

   ```bash
   for h in sprintpoker.uk www.sprintpoker.uk scrum-poker.uk www.scrum-poker.uk; do curl -s -o /dev/null -w '%{http_code}\n' "http://$h/probe-$PROBE?token=$PROBE"; done
   ```

3. Positive check: the shared access log must contain the path once per request
   (expected `8`). This proves every one of those vhosts received the probe and
   logged it:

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

1. Pull the merged `main`:

   ```bash
   git -C /var/www/scrumpoker pull --ff-only origin main
   ```

2. Install production dependencies:

   ```bash
   npm ci --omit=dev --prefix /var/www/scrumpoker
   ```

3. Restart the app straight away:

   ```bash
   sudo systemctl restart scrumpoker
   ```

4. Check the service:

   ```bash
   sudo systemctl status scrumpoker --no-pager
   ```

5. Loopback health. The app refuses to start without both Turnstile keys, so a
   healthy answer also proves they were read. The app listens on `127.0.0.1` only;
   `http://194.164.124.172:3000/health` from another machine must refuse the
   connection:

   ```bash
   curl -fsS -w '\n' http://127.0.0.1:3000/health
   ```

6. Count each security header on a live response. The app owns them, so each
   command must print `1`. A `2` means an edge `Header` rule is still adding a
   copy (go back to B3); a `0` means the header is missing:

   ```bash
   curl -sS -D - -o /dev/null https://sprintpoker.uk/join | grep -ci '^strict-transport-security:'
   ```

   ```bash
   curl -sS -D - -o /dev/null https://sprintpoker.uk/join | grep -ci '^x-content-type-options:'
   ```

   ```bash
   curl -sS -D - -o /dev/null https://sprintpoker.uk/join | grep -ci '^x-frame-options:'
   ```

   ```bash
   curl -sS -D - -o /dev/null https://sprintpoker.uk/join | grep -ci '^cross-origin-opener-policy:'
   ```

   ```bash
   curl -sS -D - -o /dev/null https://sprintpoker.uk/join | grep -ci '^cross-origin-resource-policy:'
   ```

   ```bash
   curl -sS -D - -o /dev/null https://sprintpoker.uk/join | grep -ci '^permissions-policy:'
   ```

7. Manual browser check, no command: open `https://sprintpoker.uk/`, complete the
   real Turnstile challenge and create a room. The e2e suite uses Cloudflare's
   always-pass test keys against the real siteverify endpoint, so it proves the
   wiring but not the production keys or hostname.

8. Only then deploy the Hub tile, which publishes the link.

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
WebSocket traffic to Node. The directives are in runbook steps B3 and B4, and
example vhosts are in `README.md`. The app sends every security header itself;
the edge adds none.
