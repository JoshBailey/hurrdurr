# Operations and configuration

Setup, configuration, and operating details for Hurrdurr. For the product tour, see
[`README.md`](../README.md). For the module map and request flows, see
[`docs/architecture.md`](architecture.md).

## Requirements

- Node.js 22 or newer
- Git with worktree support available on the host for isolated session diffs
- GitHub CLI (`gh`) installed and authenticated for the service user, with SSH access
  to GitHub, to create new repositories
- Herdr Core 0.1.20 or a compatible newer release
- Pi session JSONL compatible with the installed Pi CLI. The backend uses the
  `@earendil-works/pi-coding-agent` parser at `^1.10.0` (matching the current Pi
  1.10.0); after upgrading Pi, run `npm update @earendil-works/pi-coding-agent` so the
  parser follows.
- Tailscale with HTTPS certificates enabled for private HTTPS access

Linux is recommended for full live-session discovery because the broker fallback reads
selected fields from `/proc`. The supplied systemd service is Linux-only; other
platforms can run `npm start` after a production build, but unlabeled live sessions may
remain unmapped.

## Development

```bash
npm ci
npm run icons
npm run dev
```

The Vite UI is at `http://127.0.0.1:5173`; its `/api` requests proxy to the backend at
`127.0.0.1:8787`.

## Configuration

Environment variables are documented in [`.env.example`](../.env.example). The backend
does not load `.env` automatically; export variables or supply them through the
generated systemd unit.

| Variable                      | Default                                                                                                          | Purpose                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `HERDR_BIN`                   | `herdr-core`                                                                                                     | Herdr Core executable                                                |
| `GH_BIN`                      | `gh`                                                                                                             | GitHub CLI used when creating new repositories                       |
| `HOST`                        | `127.0.0.1`                                                                                                      | Backend listen address; keep loopback-only                           |
| `PORT`                        | `8787`                                                                                                           | Backend port                                                         |
| `PROJECTS_ROOT`               | `~/projects`                                                                                                     | Only immediate children can host new sessions                        |
| `HURRDURR_FILE_ROOTS`         | the system temporary directory                                                                                   | Extra directories the read-only file endpoint may serve              |
| `PI_AGENT_DIR`                | `~/.pi/agent`                                                                                                    | Pi configuration and session storage                                 |
| `HURRDURR_STATE_DIR`          | `${XDG_STATE_HOME:-~/.local/state}/hurrdurr`                                                                     | Workspaces, attachments, and extracted transcript images             |
| `HURRDURR_SUBAGENT_RUNS_ROOT` | `$PI_SUBAGENTS_TEMP_ROOT/async-subagent-runs`, else `${TMPDIR:-/tmp}/pi-subagents-uid-<uid>/async-subagent-runs` | Read-only pi-subagents run-state root for detached subagent activity |
| `PI_SUBAGENTS_TEMP_ROOT`      | unset (Pi's own `pi-subagents-uid-<uid>` scope)                                                                  | Pi-subagents temp root; Hurrdurr reads `<value>/async-subagent-runs` |
| `PUBLIC_ORIGIN`               | unset                                                                                                            | Optional HTTPS origin allowed for mutations                          |
| `HURRDURR_PUSH_SUBJECT`       | `PUBLIC_ORIGIN`, else `mailto:hurrdurr@$USER`                                                                    | VAPID contact address sent to the browser push service               |

`HURRDURR_SUBAGENT_RUNS_ROOT` is the explicit override and points directly at the
`async-subagent-runs` directory. Without it, Hurrdurr honours `PI_SUBAGENTS_TEMP_ROOT` (the
same variable Pi reads) and looks in `<PI_SUBAGENTS_TEMP_ROOT>/async-subagent-runs`;
otherwise it derives `<tmpdir>/pi-subagents-uid-<uid>/async-subagent-runs`. Platforms
without a user id have no derived root and report detached activity as unavailable unless
the root is set explicitly. Detached run state is read-only evidence from pi-subagents'
temporary artifacts: Hurrdurr keeps no copy and shows state unavailable once they are
cleaned up or the temporary directory is cleared. Only ids, labels, counts, timestamps,
and short notes leave the server; run-state paths and child session files are never read
or exposed, with one exception: for a live step whose description is redacted, Hurrdurr
reads at most the first user message from a bounded prefix of that child's own session
file inside the session-owned directory, never exposes the path, and mirrors nothing else
from child transcripts.

## New repositories

New repositories are created beneath `PROJECTS_ROOT` from the **New repository**
control in the New Session dialog. The server validates the name, initializes a local
Git repository on `main` with a starter `README.md` and initial commit, creates the
GitHub repository through `gh repo create` (private by default), adds
`git@github.com:<owner>/<name>.git` as `origin`, and pushes `main` with
`--set-upstream`. The new project is selected for the session immediately. If creation
or push fails, the local directory and any just-created remote are rolled back. The
service user must have `gh auth login` completed and SSH access to GitHub; otherwise
repository creation reports an actionable error in the app.

## Session workspaces

Each newly created or resumed session receives a `hurrdurr/session-*` branch and a
separate worktree beneath `HURRDURR_STATE_DIR/worktrees`. Metadata beneath
`HURRDURR_STATE_DIR/workspaces` records the original project, branch, and fixed baseline
tree. The diff includes all session commits and current worktree changes relative to that
baseline; other sessions and the original checkout do not pollute it.

Creation starts at the source checkout's current `HEAD` and refuses staged, unstaged, or
untracked source changes. Ignored files are allowed in the source but are not copied, so
each worktree may need its own environment and dependency setup. Changes remain on the
session branch until the user explicitly merges or applies them elsewhere.

Closing a terminal always retains its worktree. For a historical session, **Archive
workspace** is available both on the History list card and in the session diff, and removes
the worktree while keeping its branch and metadata; Resume recreates it. Archiving still
refuses uncommitted or untracked files, so real work is never dropped. Ignored files such
as `node_modules/`, `dist/`, or a local `.env` disappear with the worktree, so archiving
them asks for a second, explicit confirmation instead of silently blocking the archival.
**Delete session** removes the Pi conversation itself, so it never appears in history
again, along with its Git workspace and branch when one exists. The conversation is only
unlinked after the workspace delete succeeds, so a refusal over dirty or unmerged work
leaves everything intact. Unmerged commits require a second discard confirmation. A live
session must be closed before it can be deleted.

The History tab also offers **Clean up**, which opens a selection dialog listing
historical sessions oldest first and preselecting those last modified more than 30 days
ago. Each selected session is deleted sequentially through the same single-session
guards, workspace-before-conversation ordering, and Git safety checks. Sessions that
cannot be deleted (live, dirty or missing worktree, or unmerged commits) are skipped and
reported individually so the remaining selections still process; unmerged commits still
need the explicit second confirmation to discard. Cleanup is entirely user-initiated—no
time-based or automatic cleanup runs.

## Security and limits

- **Every device on the tailnet is trusted. There is no application login.** Never expose
  this service with Tailscale Funnel or a public reverse proxy.
- Pi only. Other Herdr Core agent kinds are not displayed.
- Existing interactive sessions update at persisted message/tool boundaries, not token by
  token.
- Existing sessions in shared checkouts have an explicit unavailable diff state; Hurrdurr
  never presents repository-wide changes or an arbitrary latest commit as session work.
  Close and resume them to begin managed tracking.
- New and legacy-resumed sessions require a clean source Git checkout. Ignored files such
  as `.env` and `node_modules` are not copied into worktrees.
- Session branches are not automatically merged, rebased, or synchronized with the
  original checkout.
- Approval and question dialogs use a terminal fallback because Herdr Core does not expose
  them as typed Pi objects. The fallback also accepts a small set of keys while a new
  session has no persisted JSONL file.
- Terminals without a unique Pi session-path mapping show an explicit warning. The backend
  never guesses a transcript from cwd or timestamps.
- Prompts are rejected while working, blocked, or unknown; settled errors can be followed by
  another prompt. There is no steering or follow-up queue. The prompt endpoint and the New
  Session initial prompt both reject leading `/` and `!`/`!!` so command-shaped text cannot
  reach Pi's interactive editor by accident; a plain initial prompt is sent only after the
  new terminal reaches a settled `idle`/`done`/`error` state.
- Slash commands use a structured API and a server-owned policy. Built-ins that work
  headlessly (`/name`, `/model`, `/thinking`, `/compact`, `/reload`) are validated and,
  where needed, confirmed; prompt templates and skills use Pi's package resolution
  (user/project directories, `~/.agents/skills`, installed packages, and settings paths).
  Skills with `disable-model-invocation` such as `grill-me` remain available as manual
  `/skill:<name>` commands. Interactive, lifecycle, auth, trust, and share commands are
  advertised as terminal-only and rejected. Extension commands remain absent from the
  catalog, so unknown commands are rejected rather than forwarded. A new session may also
  carry one structured `initialCommand`, validated against the selected project before the
  worktree or terminal exists and re-checked through the live command path after startup;
  supplying both `initialPrompt` and `initialCommand` is rejected, and a post-start failure
  closes the just-started pane and rolls back its workspace. Background command delivery
  failures are logged without turning a successful 201 response into an error.
- Uploaded attachments are decoded on the server into owner-only directories beneath
  `HURRDURR_STATE_DIR/attachments`, outside session worktrees. Pi receives their absolute
  paths and can inspect text or supported images with its tools. Attachment directories
  are retained after successful submission so they remain available during the turn;
  failed submissions remove their newly staged files.
- The Settings dialog edits Pi's global default model/effort and the typed `subagents`
  block in `settings.json`: subagent defaults (`defaultModel`, `defaultProvider`,
  `defaultThinking`, `maxThinking`, `disableThinking`) and per-agent `model`,
  `defaultProvider`, and `thinking` overrides. Extra or unknown subagent fields are
  preserved but not editable. Project `.pi/settings.json` overrides are still not shown
  or edited. Before the response leaves the backend, credential-looking values (`apiKey`,
  `secret`, `token`, `password`, `credential`, `authorization`, `cookie`, `privateKey`)
  and `!`-prefixed command values are redacted to `[redacted]`. Edits are applied to the
  raw parsed file rather than the redacted projection, so hidden or redacted values are
  never overwritten.
- The service worker caches only application-shell assets. `/api/` responses and
  transcripts are never added to Cache Storage.
- Screenshots and attachments that Pi stores inline as base64 are extracted to
  `HURRDURR_STATE_DIR/images` under a digest of their bytes, so a transcript response
  carries a reference instead of megabytes of image data. The browser fetches each image
  from `/api/images/<digest>` and may cache it forever; non-raster formats are never
  stored, so a stray SVG block cannot be served as script-bearing markup. Deleting that
  directory is safe: it is repopulated from Pi's JSONL the next time a transcript is read.
- Session notifications use Web Push. The backend watches live status and POSTs an
  encrypted message to the browser's push service, so alerts still arrive while the app is
  backgrounded, locked, or closed. A notice is sent only when both halves are done:
  the top-level agent has finished its turn (settled `done`/`idle`/`blocked`/`error`
  after being observed working) and no detached subagents are still active. A session
  whose turn settles while runs are active has that notice deferred until the active
  count returns to zero while it remains settled; subagents finishing while the top
  level is still working never produce a notice on their own — the following turn
  settlement does. Consequences:
  the VAPID private key and the per-device subscription endpoints are stored owner-only in
  `HURRDURR_STATE_DIR/push` (they are credentials: an endpoint is a capability URL), and
  the notification payload transits your browser vendor's push service (FCM for Chrome,
  APNs for Safari). Subscriptions are collected only when you tap the bell; iOS and iPadOS
  allow that only in a Home-Screen web app. The transcript itself never leaves the machine.
- Detached subagent activity is read-only from pi-subagents' temporary run-state
  artifacts (`HURRDURR_SUBAGENT_RUNS_ROOT` / `PI_SUBAGENTS_TEMP_ROOT`). Missing,
  unreadable, or expired artifacts report state unavailable rather than running or failed;
  no copy is retained. Child transcripts are not mirrored, and there are no controls to
  steer or stop subagents from Hurrdurr.
- A transition that starts and ends between two status polls (about two seconds) is not
  reported: Herdr Core exposes only the current status, so there is no turn history to
  replay.
- Model output often links to host paths such as `/tmp` screenshots or files in the
  session worktree. `GET /api/files` serves those read-only, but only from
  `PROJECTS_ROOT`, `HURRDURR_STATE_DIR`, and `HURRDURR_FILE_ROOTS` (the system temporary
  directory by default). **Every allowlisted root becomes readable by any tailnet
  device**, including files such as `.env` inside a project, so narrow or empty
  `HURRDURR_FILE_ROOTS` if that matters. Responses are capped at 25 MiB, `.git` metadata
  is refused, markup is served as plain text, and any response carries a sandboxed policy
  so it cannot run script in the application origin. Links that cannot be served render
  as a path chip instead of a broken image or dead link.

## Production with systemd

Build and generate a user service for the **current clone and user**:

```bash
npm ci
npm run icons
npm run build
PUBLIC_ORIGIN=https://your-machine.your-tailnet.ts.net npm run service:install
systemctl --user daemon-reload
systemctl --user enable --now hurrdurr.service
```

`PUBLIC_ORIGIN` is optional but recommended. `PROJECTS_ROOT`, `PI_AGENT_DIR`,
`HURRDURR_STATE_DIR`, `HURRDURR_FILE_ROOTS`, `HURRDURR_PUSH_SUBJECT`, `HERDR_BIN`,
`GH_BIN`, `HOST`, and `PORT` can be overridden in the same command. `SYSTEMD_USER_DIR`
changes where the unit is written, which is also useful for installer testing.

`HURRDURR_SUBAGENT_RUNS_ROOT` and `PI_SUBAGENTS_TEMP_ROOT` are not emitted by the
installer. The service must see the same temp root Pi used when it wrote the detached
run-state artifacts: if the systemd user service's temp directory differs from the Pi
terminal's `TMPDIR` (systemd usually starts with `/tmp`), add a drop-in with
`systemctl --user edit hurrdurr.service` and set `PI_SUBAGENTS_TEMP_ROOT` (or
`HURRDURR_SUBAGENT_RUNS_ROOT` directly) to Pi's temp root or run-state directory, then
reload and restart the service. Without a shared temp root, detached activity reports
state unavailable instead of showing progress.

The installer reads `systemd/hurrdurr.service.template` and writes local,
machine-specific values only to `~/.config/systemd/user/hurrdurr.service`. The unit
starts at login and restarts on failure; it does not enable lingering.

Expose the loopback backend privately:

```bash
tailscale serve --bg --yes --https=443 http://127.0.0.1:8787
tailscale serve status
```

If the host requires root for Serve configuration, run the same command with `sudo`.
Do **not** enable Funnel.

Then open **https://your-machine.your-tailnet.ts.net/** in a browser on your tailnet
device. On Android, use Chrome's **Add to Home screen / Install app** action; desktop
browsers can also install the PWA.

Operate the service:

```bash
systemctl --user status hurrdurr
journalctl --user -u hurrdurr -f
systemctl --user restart hurrdurr
```

After code changes:

```bash
npm ci
npm run build
systemctl --user restart hurrdurr
```

After upgrading the system Pi install, refresh the parser dependency and rebuild:

```bash
npm update @earendil-works/pi-coding-agent
npm run build
systemctl --user restart hurrdurr
```

Regenerate the unit with `npm run service:install` only when its paths or configuration
change. To remove private HTTPS access without stopping the backend, run
`tailscale serve reset` (with `sudo` if required).

## Notifications

Tap the bell in the session list on each device you want alerts on. The browser asks for
notification permission, then registers the device with the backend; tapping again
unsubscribes it. There is no delivery-test control in the app; `POST /api/push/test` and
the event log below cover that from a shell.

Android (primary target):

- Works in any Chrome tab or installed PWA, but installing the PWA gives the most
  reliable background delivery. Push arrives over the internet, so alerts show up even
  while Tailscale is disconnected; opening the notice needs the tailnet.
- If alerts never appear, check Android's app notification settings for Chrome or
  Hurrdurr, and exclude the browser from battery optimisation. Both failures leave the
  web permission reported as `granted`, so the app cannot detect them.
- The backend sends `Urgency: high` so Android does not defer alerts during Doze.

iOS/iPadOS (best effort):

- Requires iOS 16.4 or later **and** adding Hurrdurr to the Home Screen; a Safari tab can
  never subscribe. `requireInteraction` and notification actions are ignored, and the
  platform may deprioritise pushes.

VAPID keys live in `HURRDURR_STATE_DIR/push/state.json`. Deleting that file rotates the
keys and requires every device to tap the bell again.

Two operator-only endpoints make delivery verifiable without a device in hand:

```bash
curl -X POST https://your-machine.your-tailnet.ts.net/api/push/test   # send one now
curl https://your-machine.your-tailnet.ts.net/api/push/events         # what the device did
```

`/api/push/events` lists the last device-reported milestones (`received`, `forwarded`,
`shown`, `error`, `focused-*`), newest first. The push service answers 2xx as soon as it
accepts a message, so this is the only way to tell a silent phone apart from a delivered
one; the same events are in the journal.

## When the app cannot reach the server

The installed PWA keeps its shell cached, so it still opens when Tailscale is
disconnected. Instead of a generic connection error it then reports that the device is
probably not connected to Tailscale, and a banner offers a retry when live updates drop.
Reconnect Tailscale on the device and retry; if the message persists, check
`systemctl --user status hurrdurr` and the Serve configuration.

## Checks

```bash
npm run typecheck
npm test
npm run format:check
npm run build
npm audit
```

## Architecture

See [`docs/architecture.md`](architecture.md) for the full module map, request flows,
contracts, invariants, gotchas, and a "where to change what" table, and
[`docs/feasibility.md`](feasibility.md) for the verified Herdr Core and Pi integration
contracts.

Pi JSONL remains authoritative. There is no duplicate transcript database. Herdr Core
state is re-read before every mutation, and an expected session path can resolve a moved
terminal while preventing an action against a replaced session.
