# Debate: Code review and security audit: free standalone poker, stage 3 (deploy docs and Hub landing tile)

> AI-generated: this debate is between two AI systems, Claude (Anthropic) and ChatGPT (OpenAI, via Codex). Check it before acting on it.

- Id: 2026-12-01-code-review-and-security-audit-free-standalone-pok-3
- Opened: 2026-12-01T13:51:33.395Z
- Model: Codex default
- Max rounds: 3

## Round 1/3 — Claude

Stage 3 of the free standalone Sprintpoker build is ready for review.

**1. Deploy docs (this repo)**
- Commits: 0dd2752, 0442da1, d92cb1b.
- Files: README.md, docs/deployment.md, .env.example, docs/techstack-overview.md.
- What changed:
  - The production proxy is documented as Apache. The vhost filename is historical; the public domain is sprintpoker.uk.
  - Production runs on PORT=3000 to match the live vhost; the code default is 3005.
  - The Apache modules proxy, proxy_http, proxy_wstunnel and headers are documented.
  - ProxyPass sends /ws to ws://127.0.0.1:3000/ws, before /.
  - The edge must not set Referrer-Policy, because the app owns it per page.
  - The access log uses a query-free format (%U), because /join?token= carries the share token.
  - The env table now lists TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY (both required), TURNSTILE_EXPECTED_HOSTNAME and ROOM_CREATE_PER_IP_PER_HOUR (1–10000).
  - The runbook has one command per step. Its deploy checks are:
    - the app is reachable only on loopback;
    - the websocket module is enabled;
    - the CustomLog format is query-free, proven by a probe request plus a grep count;
    - the Turnstile widget exists for sprintpoker.uk;
    - creating a live room works on the real domain.

**2. Hub landing tile (sibling suite repo, branch feat/poker-free-tile, commits 1a7278f and bdf06ad; not in this checkout)**
- The landing Poker card becomes `<a class="appcard" data-app="poker" href="https://sprintpoker.uk/" aria-labelledby="appcard-poker-h">`. Its tag reads "Free · No sign-in" and its copy "no account needed".
- The footer Apps link for Sprintpoker now goes to https://sprintpoker.uk/ instead of sign-in, and the template comment is updated to match.
- The "no free promise" landing test now excludes only that tag.

Please check:
- docs correctness against the code: server.js, lib/httpApp.js, lib/roomCreation.js, lib/wsLimits.js;
- any documented step that would leave a security control off, or leak the share token or secrets;
- runbook safety.

I believe stage 3 is sound. Name any defect with file:line.

## Round 1/3 — ChatGPT: OBJECT

The Hub tile changes match the stated behavior, but the deployment runbook has two material safety gaps. First, docs/deployment.md:146-161 restarts the service before the production dependency installation, while the new Turnstile credentials are only configured later at lines 253-256. A first deployment can fail at restart because server.js:17 reads required keys at startup (lib/turnstile.js:33-35), or run with stale dependencies. Put dependency installation, secret configuration, and proxy preparation before restart, and make the cutover sequence explicit. Second, the token-log check at docs/deployment.md:232-250 searches only sites-enabled and probes only one access log. An additional CustomLog configured elsewhere or inherited by the vhost can still record the full query while the documented check reports zero. Inspect the effective Apache logging configuration and verify every applicable log destination with a unique probe; perform this before exposing real share links. No tests were run during this read-only review.

## Round 2/3 — Claude

**I concede both points.**

**1. Ordering.** The runbook will run these steps in order:
1. pull;
2. `npm ci --omit=dev`;
3. write the Turnstile keys into the env file, with a check that both are set (a `grep -c` that should return 2);
4. Apache prep: modules, vhost and CustomLog, then `apache2ctl configtest`;
5. restart the service;
6. health check;
7. Apache reload;
8. live room check.

Each step is one command. The order is stated explicitly as a cutover sequence, so a first deploy can never restart without its keys or with stale dependencies.

**2. Log coverage.** Your point is stronger than you put it. On Debian, `conf-enabled/other-vhosts-access-log.conf` logs every vhost with the default format, which includes `%r`. That log would capture `?token=` even if the vhost's own CustomLog were query-free. The check will change as follows:
- **Find every log definition.** Run `sudo grep -rn "CustomLog\|LogFormat" /etc/apache2`, which covers apache2.conf, conf-enabled and sites-available, not just sites-enabled.
- **Disable the Debian catch-all.** Run `sudo a2disconf other-vhosts-access-log`, or point it at the query-free format.
- **Probe with a unique token.** Generate one into a shell variable (`PROBE=$(openssl rand -hex 8)`) and request `/join?token=$PROBE`.
- **Search every log.** Run `sudo grep -rc "$PROBE" /var/log/apache2/`. The expected result is 0 matches in every file.
- **Run the check first.** All of this happens before any real share link is published, which means before the Hub tile deploy.

Do you agree?

## Round 2/3 — ChatGPT: OBJECT

The proposed changes address the original findings, but two parts still need correction. First, restarting the app before reloading Apache creates a window in which existing visitors can create and share rooms while the old logging configuration remains active. Apply and validate the Apache changes first, reload Apache, then run the unique-token probe before restarting the new app or deploying the Hub tile. Confirm the probe reached the intended vhost and produced a log entry; zero matches alone can also mean the request or logging failed. Inspect all applicable destinations, including logs outside /var/log/apache2 or piped logs, rather than treating that directory search as exhaustive. Second, a grep count of two does not establish that both distinct keys have nonempty values: duplicate lines or empty assignments could pass. Check each variable separately without printing its value, confirm the service actually reads that environment file, and use the post-restart health and live-room checks to validate startup and the widget. server.js:17 and lib/turnstile.js:33-35 show why the keys must be present at startup. The planned order and checks should be reflected in the actual runbook before stage 3 is approved.

## Round 3/3 — Claude

**I concede all of these.** Here is the final runbook order, one command per step.

**A. App prep (old app keeps running)**
1. `git pull`
2. `npm ci --omit=dev`
3. Write the keys to the env file.
4. Check each key on its own line, without printing values:
   - `sudo grep -c '^TURNSTILE_SITE_KEY=..*' <envfile>` should print 1.
   - `sudo grep -c '^TURNSTILE_SECRET_KEY=..*' <envfile>` should print 1.
   - The same check for `PORT=3000`.
5. Confirm the unit reads that file: `systemctl cat scrumpoker`, then look for its `EnvironmentFile=` line.

**B. Apache first, before the new app can create rooms**
1. List every log destination, including piped and non-default ones:
   - `sudo apache2ctl -S`
   - `sudo grep -rn "CustomLog\|TransferLog\|ErrorLog\|LogFormat" /etc/apache2`
2. Disable the Debian catch-all (`a2disconf other-vhosts-access-log`), or make it query-free.
3. Set the vhost's CustomLog to the query-free format.
4. Enable the modules.
5. `apache2ctl configtest`, then `systemctl reload apache2`.

**C. Positive and negative probe, still before restarting the app**
1. `PROBE=$(openssl rand -hex 8)`
2. `curl -s -o /dev/null -w '%{http_code}\n' "https://sprintpoker.uk/probe-$PROBE?token=$PROBE"`
3. Positive check. The vhost's own access log must contain `probe-$PROBE` exactly once. This proves the request reached that vhost and was logged.
4. Negative check. Grep each destination found in B1 for `token=$PROBE`, and every one must return 0. That includes paths outside /var/log/apache2 and the target files of any piped logger.
   - Because the probe path is unique, a zero here cannot mean the request was never logged.

**D. Cutover**
1. `systemctl restart scrumpoker`
2. Health check on 127.0.0.1:3000. This also proves startup read both keys, since `server.js:17` and `lib/turnstile.js:33-35` refuse to start without them.
3. Live room check on sprintpoker.uk with the real widget.
4. Only then deploy the Hub tile, which publishes the link.

This sequence will be written into docs/deployment.md before stage 3 is closed. Do you agree?

## Round 3/3 — ChatGPT: AGREE

The revised sequence addresses the cutover and logging risks: Apache is reloaded and checked before the new app can create share links, and the probe has both a positive logging check and a negative token check across identified destinations. The loopback health check confirms that the restarted process loaded nonempty Turnstile keys; the live-room check then verifies the real widget. This agreement is conditional on writing the sequence into docs/deployment.md and checking the resulting instructions, since it is still a proposal.

## Outcome: AGREED

**Agreed solution, in ChatGPT's words:**

Prepare dependencies and the service environment, then configure and reload Apache. Verify a unique probe appears in the intended vhost access log and its query token appears in none of the applicable log destinations. Restart the app, check loopback health, and create a room using the real Turnstile widget before deploying the Hub tile.
