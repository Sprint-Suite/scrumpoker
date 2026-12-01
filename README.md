# Scrum Poker - Security and Production Notes

## Security changes applied

- Added/extended response security headers in `server.js`:
  - `Permissions-Policy`
  - `Referrer-Policy`
  - `X-Content-Type-Options`
  - `X-Frame-Options`
  - `Cross-Origin-Opener-Policy`
  - `Cross-Origin-Resource-Policy`
  - CSP now includes `form-action 'self'`
- Added WebSocket safety limits:
  - `maxPayload: 64 * 1024`
  - `perMessageDeflate: false`
- Removed private IP references from frontend comments.

## How it works

Sprintpoker is a free public tool with no sign-in.

1. A visitor opens the splash page, passes a Cloudflare Turnstile check and creates a room.
2. The room opens, and the creator receives a host key (saved in their browser).
3. The creator copies the share link (`/join?token=...`) and sends it to guests.
4. Guests open the link, pick a name and join. The host can promote a guest to Facilitator.

Rooms expire after 1 hour idle, 8 hours in total, or 10 minutes if nobody ever
claims them. Rooms live only in memory, so a restart ends them. Setup and
environment: `docs/deployment.md`.

## Production reverse proxy (Apache)

Apache terminates TLS and proxies to Node, which listens on `127.0.0.1` only.
Apache appends the client address to `X-Forwarded-For`, which the app trusts.
Only `sprintpoker.uk` reaches the app; every other hostname gets a 301 to it,
because the Turnstile check accepts that one hostname only.

```apache
<VirtualHost *:443>
    ServerName sprintpoker.uk
    # TLS directives from certbot / your CA. No ServerAlias here.

    ProxyPass /ws ws://127.0.0.1:3000/ws
    ProxyPassReverse /ws ws://127.0.0.1:3000/ws
    ProxyPass / http://127.0.0.1:3000/
    ProxyPassReverse / http://127.0.0.1:3000/

    # %U logs the path without the query string, so share tokens stay out of the log.
    LogFormat "%h %l %u %t \"%m %U %H\" %>s %b \"%{User-Agent}i\"" nologquery
    CustomLog ${APACHE_LOG_DIR}/sprintpoker-access.log nologquery
</VirtualHost>

# Repeat for scrum-poker.uk (ServerAlias www.scrum-poker.uk) with its own certificate.
<VirtualHost *:443>
    ServerName www.sprintpoker.uk
    # TLS directives for this name from certbot / your CA.

    Redirect permanent / https://sprintpoker.uk/
    # No backend here, so this is the only HSTS header on the response.
    Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"
    LogFormat "%h %l %u %t \"%m %U %H\" %>s %b \"%{User-Agent}i\"" nologquery
    CustomLog ${APACHE_LOG_DIR}/sprintpoker-access.log nologquery
</VirtualHost>

<VirtualHost *:80>
    ServerName sprintpoker.uk
    ServerAlias www.sprintpoker.uk scrum-poker.uk www.scrum-poker.uk

    Redirect permanent / https://sprintpoker.uk/
    LogFormat "%h %l %u %t \"%m %U %H\" %>s %b \"%{User-Agent}i\"" nologquery
    CustomLog ${APACHE_LOG_DIR}/sprintpoker-access.log nologquery
</VirtualHost>
```

`Redirect permanent` keeps the path and the query string, so an old
`/join?token=...` link still lands in its room.

The app sets every security header itself: CSP, HSTS, `X-Content-Type-Options`,
`X-Frame-Options`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`,
`Permissions-Policy` and `Referrer-Policy`. Do not add a `Header` rule for any of
them in the app vhost. On a proxied response `Header always set` adds a second copy instead of
replacing the app's, and the browser then ignores the doubled COOP and CORP
values. `Referrer-Policy` is per page (`strict-origin-when-cross-origin` on the
splash page, where Turnstile needs the origin referrer, and `no-referrer`
everywhere else), and the CSP allows `https://challenges.cloudflare.com`; an
edge rule would break both. The redirect-only alias vhosts on 443 set HSTS
themselves, since nothing behind them does. Runbook step D6 counts each header on a live
response.

Required Apache modules: `proxy`, `proxy_http`, `proxy_wstunnel`, `alias` and
`headers`.
Enabling them, disabling Debian's query-logging catch-all, and probing the logs
before the app restarts are covered step by step in the
[deploy runbook](docs/deployment.md#deploy-runbook).

The deployed vhost file is named
`scrum-poker.uk-le-ssl.conf` for historical reasons; the domain is `sprintpoker.uk`.

## Production runtime tweaks

- Run Node with a process manager (systemd or pm2) and automatic restart.
- Use `/health` after deployment to confirm `status`, active room count, app
  version, and deployed commit.
- Bind Node to localhost only when behind Apache (`127.0.0.1`, which the app already does).
- Use firewall rules to expose only `80/443` publicly.
- Keep dependencies updated (`npm audit` + planned patch windows).
- Re-run the scanner after deployment and keep exceptions documented.
- Deployment runbook: `docs/deployment.md`.

## Remaining accepted risks

- The frontend now uses local external JavaScript and CSS only.
- CSP does not allow `unsafe-eval` or `unsafe-inline`.
- Keep future UI work in external static assets unless there is a documented security exception.

## Design

This app uses the shared `theme-core` design system. The canonical source
lives in `/var/www/signal`; we pull it via `./scripts/sync-theme.sh`. To
update the theme here after a change in Signal:

    ./scripts/sync-theme.sh /var/www/signal
    git add public/css/theme-core.css public/illos/theme-illos.svg public/fonts
    git commit -m "Sync theme-core from Signal"

Scrum Poker-specific styles live in `public/css/theme-poker.css` and
`public/css/app.css`.

## License

This project is provided under a custom free-use license.

- Free to use at no charge.
- Copying, redistribution, modification, and resale are prohibited.
- The software is provided "as is" with no warranty or liability.
- Full legal text: `LICENSE`
- In-app: the licence opens as a popup; `/license` and `/licence` redirect to the Hub's licence page.
