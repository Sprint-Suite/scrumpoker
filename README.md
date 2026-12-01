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
- Removed private IP references from frontend comments (`public/js/app.js`).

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

```apache
<VirtualHost *:443>
    ServerName sprintpoker.uk
    # TLS directives from certbot / your CA

    Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"
    Header always set X-Content-Type-Options "nosniff"
    Header always set X-Frame-Options "DENY"
    Header always set Cross-Origin-Opener-Policy "same-origin"
    Header always set Cross-Origin-Resource-Policy "same-origin"
    Header always set Permissions-Policy "geolocation=(), camera=(), microphone=(), payment=()"

    ProxyPass /ws ws://127.0.0.1:3000/ws
    ProxyPassReverse /ws ws://127.0.0.1:3000/ws
    ProxyPass / http://127.0.0.1:3000/
    ProxyPassReverse / http://127.0.0.1:3000/

    # %U logs the path without the query string, so share tokens stay out of the log.
    LogFormat "%h %l %u %t \"%m %U %H\" %>s %b \"%{User-Agent}i\"" nologquery
    CustomLog ${APACHE_LOG_DIR}/sprintpoker-access.log nologquery
</VirtualHost>
```

The app owns `Referrer-Policy`, per page: `no-referrer` everywhere except the
splash page, which sends `strict-origin-when-cross-origin` because Turnstile
needs the origin referrer. Do not set it at the edge; any `Header` rule for it
would override the app's value and break Turnstile. The app's CSP allows
`https://challenges.cloudflare.com` in `script-src` and `frame-src`; do not
replace it at the edge either.

Required Apache modules: `proxy`, `proxy_http`, `proxy_wstunnel` and `headers`.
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
- In-app license page: `/license` (also available at `/licence`)
