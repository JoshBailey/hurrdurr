# Herdr

A responsive mobile and desktop PWA for viewing and controlling **Pi sessions in
Herdr Core** over a private Tailscale network. It provides structured transcripts
rather than mirroring the whole terminal.

## Capabilities

- Discover live Pi terminals and search arbitrary Pi history.
- Render Markdown/GFM, highlighted code, collapsible tool calls/results, diffs,
  session model/token/cost totals, and current context-window consumption.
- Toggle any live session to a read-only Git working-tree diff, including staged,
  unstaged, and untracked files. Clean working trees show the latest commit.
- Send prompts while Pi is idle, done, or recovering from an error; draft the next prompt while Pi is busy.
- Review blocked terminal dialogs and send a small allowlist of approval keys.
- Create a Pi session beneath a configurable project root, with an explicit
  session ID that maps to structured history as soon as Pi persists it.
- Resume any historical Pi JSONL session in a new Herdr Core terminal.
- Stop the current turn without closing Pi, or close a live terminal after confirmation.
- Review the conversation and working-tree diff side by side on desktop, with a
  persistent session sidebar and per-session drafts while switching sessions.
- Install as a PWA over Tailscale Serve HTTPS.

## Screenshots

All screenshots use a synthetic demo session. The desktop screenshot is captured
at 1440×900 and mobile screenshots at 390×844.

### Desktop

![Desktop session workspace with a persistent session sidebar, conversation, and working-tree diff](docs/screenshots/desktop-workspace.png)

### Mobile

| Session launcher                                                                                                  | Rich conversation                                                                                      |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| ![Live session list with status badge](docs/screenshots/session-list.png)                                         | ![Collapsed Run and Read cards, task progress, and mobile composer](docs/screenshots/conversation.png) |
| **Working tree changes**                                                                                          | **Tool and task details**                                                                              |
| ![Changes toggle with file totals and highlighted working-tree code diff](docs/screenshots/working-tree-diff.png) | ![Edit tool with highlighted diff and completed task details](docs/screenshots/tool-diff.png)          |

## Security and limits

- **Every device on the tailnet is trusted. There is no application login.**
  Never expose this service with Tailscale Funnel or a public reverse proxy.
- Pi only. Other Herdr Core agent kinds are not displayed.
- Existing interactive sessions update at persisted message/tool boundaries,
  not token by token.
- Approval and question dialogs use a terminal fallback because Herdr Core does
  not expose them as typed Pi objects. The fallback also accepts a small set of
  keys while a new session has no persisted JSONL file.
- Terminals without a unique Pi session-path mapping show an explicit warning.
  The backend never guesses a transcript from cwd or timestamps.
- Prompts are rejected while working, blocked, or unknown; settled errors can be
  followed by another prompt. There is no steering or follow-up queue.
- The service worker caches only application-shell assets. `/api/` responses and
  transcripts are never added to Cache Storage.

## Requirements

- Node.js 22 or newer
- Git available on the host for working-tree diffs
- Herdr Core 0.1.20 or a compatible newer release
- Pi 1.5.2 session format (the npm package is pinned)
- Tailscale with HTTPS certificates enabled for private HTTPS access

Linux is recommended for full live-session discovery because the broker fallback
reads selected fields from `/proc`. The supplied systemd service is Linux-only;
other platforms can run `npm start` after a production build, but unlabeled live
sessions may remain unmapped.

## Development

```bash
npm ci
npm run icons
npm run dev
```

The Vite UI is at `http://127.0.0.1:5173`; its `/api` requests proxy to the
backend at `127.0.0.1:8787`.

### Configuration

Environment variables are documented in `.env.example`. The backend does not
load `.env` automatically; export variables or supply them through the generated
systemd unit.

| Variable        | Default       | Purpose                                       |
| --------------- | ------------- | --------------------------------------------- |
| `HERDR_BIN`     | `herdr-core`  | Herdr Core executable                         |
| `HOST`          | `127.0.0.1`   | Backend listen address; keep loopback-only    |
| `PORT`          | `8787`        | Backend port                                  |
| `PROJECTS_ROOT` | `~/projects`  | Only immediate children can host new sessions |
| `PI_AGENT_DIR`  | `~/.pi/agent` | Pi configuration and session storage          |
| `PUBLIC_ORIGIN` | unset         | Optional HTTPS origin allowed for mutations   |

## Checks

```bash
npm run typecheck
npm test
npm run format:check
npm run build
npm audit
```

## Production with systemd

Build and generate a user service for the **current clone and user**:

```bash
npm ci
npm run icons
npm run build
PUBLIC_ORIGIN=https://your-machine.your-tailnet.ts.net npm run service:install
systemctl --user daemon-reload
systemctl --user enable --now herdr-pwa.service
```

`PUBLIC_ORIGIN` is optional but recommended. `PROJECTS_ROOT`, `PI_AGENT_DIR`,
`HERDR_BIN`, `HOST`, and `PORT` can be overridden in the same command.
`SYSTEMD_USER_DIR` changes where the unit is written, which is also useful for
installer testing.

The installer reads `systemd/herdr-pwa.service.template` and writes local,
machine-specific values only to `~/.config/systemd/user/herdr-pwa.service`.
The unit starts at login and restarts on failure; it does not enable lingering.

Expose the loopback backend privately:

```bash
tailscale serve --bg --yes --https=443 http://127.0.0.1:8787
tailscale serve status
```

If the host requires root for Serve configuration, run the same command with
`sudo`. Do **not** enable Funnel.

Then open **https://your-machine.your-tailnet.ts.net/** in a browser on your
tailnet device. On Android, use Chrome's **Add to Home screen / Install app**
action; desktop browsers can also install the PWA.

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

Regenerate the unit with `npm run service:install` only when its paths or
configuration change. To remove private HTTPS access without stopping the
backend, run `tailscale serve reset` (with `sudo` if required).

## Architecture

- `src/server/herdr.ts`: shell-free Herdr Core CLI adapter, live terminal types,
  and safe Pi session identity discovery.
- `src/server/pi-sessions.ts`: Pi JSONL discovery, active-branch projection,
  message/tool pairing, usage accounting, and context-window estimates.
- `src/server/session-service.ts`: path boundaries and fresh-state mutation
  guards.
- `src/server/git-diff.ts`: bounded, shell-free Git working-tree diffs.
- `src/server/app.ts`: same-origin REST/SSE API and production static hosting.
- `src/client/`: Responsive React UI and rich transcript rendering.
- `scripts/install-service.ts`: portable systemd unit generator.
- `docs/feasibility.md`: verified Herdr Core/Pi contracts and control mapping.

Pi JSONL remains authoritative. There is no duplicate transcript database.
Herdr Core state is re-read before every mutation, and an expected session path
can resolve a moved terminal while preventing an action against a replaced
session.
