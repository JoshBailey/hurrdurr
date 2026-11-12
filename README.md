# Herdr Mobile

An Android-first PWA for controlling **Pi sessions in Herdr** over a private
Tailscale network. It provides structured Pi history rather than mirroring the
whole terminal.

## MVP capabilities

- Discover live Pi panes and search arbitrary Pi history.
- Render Markdown/GFM, highlighted code, collapsible tool calls/results, diffs,
  and session model/token/cost totals.
- Send prompts while Pi is idle or done; abort a turn without closing Pi.
- Review blocked terminal dialogs and send a small allowlist of approval keys.
- Create a Pi session in an immediate child of `~/projects`.
- Resume any historical Pi JSONL session in a new Herdr Core terminal.
- Close a live Herdr pane after confirmation.
- Install as a PWA over Tailscale Serve HTTPS.

## Deliberate limits

- **Every device on the tailnet is trusted. There is no application login.**
  Never expose this service with Tailscale Funnel or a public reverse proxy.
- Pi only. Other Herdr agent kinds are not displayed.
- Existing interactive sessions update at persisted message/tool boundaries,
  not token by token.
- Approval and question dialogs use a terminal fallback because Herdr does not
  expose them as typed Pi objects.
- Panes without a unique `herdr:pi` session-path mapping show an explicit
  warning. The backend never guesses a transcript from cwd or timestamps.
- Prompts are rejected while working, blocked, or unknown; there is no steering
  or follow-up queue in this version.
- The service worker precaches only the application shell. `/api/` responses and
  transcripts are never cached by Workbox.

## Requirements

- Node.js 22 or newer
- Herdr Core 0.1.20 or a compatible newer release
- Pi 1.5.2 session format (the npm package is pinned)
- Tailscale with HTTPS certificates enabled
- systemd user services for the supplied deployment unit

## Development

```bash
npm ci
npm run icons
npm run dev
```

The Vite UI is at `http://127.0.0.1:5173`; its `/api` requests proxy to the
backend at `127.0.0.1:8787`.

Useful checks:

```bash
npm run typecheck
npm test
npm run format:check
npm run build
```

Environment variables are documented in `.env.example`. The backend does not
load `.env` automatically; export variables or use the systemd unit.

## Production on this machine

Build and install the user service:

```bash
npm ci
npm run icons
npm run build
mkdir -p ~/.config/systemd/user
cp systemd/herdr-pwa.service ~/.config/systemd/user/herdr-pwa.service
systemctl --user daemon-reload
systemctl --user enable --now herdr-pwa.service
```

The unit starts at login and restarts on failure. It does not enable lingering,
so it is not intended to start before login.

Expose the loopback backend privately:

```bash
sudo tailscale serve --bg --yes --https=443 http://127.0.0.1:8787
tailscale serve status
```

Then open **https://openclaw.tailaf15ae.ts.net/** on the Android phone and use
Chrome's **Add to Home screen / Install app** action.

Operate the service:

```bash
systemctl --user status herdr-pwa
journalctl --user -u herdr-pwa -f
systemctl --user restart herdr-pwa
```

After code changes:

```bash
npm ci
npm run build
systemctl --user restart herdr-pwa
```

To remove private HTTPS access without stopping the backend:

```bash
sudo tailscale serve reset
```

## Architecture

- `src/server/herdr.ts`: shell-free Herdr Core CLI adapter, live terminal types,
  and safe Pi session identity discovery.
- `src/server/pi-sessions.ts`: Pi JSONL discovery, active-branch projection,
  message/tool pairing, and usage accounting.
- `src/server/session-service.ts`: path boundaries and fresh-state mutation
  guards.
- `src/server/app.ts`: same-origin REST/SSE API and production static hosting.
- `src/client/`: React mobile UI and rich transcript rendering.
- `docs/feasibility.md`: verified Herdr/Pi contracts and control mapping.

Pi JSONL remains authoritative. There is no duplicate transcript database.
Herdr Core state is re-read before every mutation, and an expected session path can
resolve a moved terminal while preventing an action against a replaced session.
