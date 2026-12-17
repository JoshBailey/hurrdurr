# Hurrdurr

A responsive mobile and desktop PWA for viewing and controlling **Pi sessions in
Herdr Core** over a private Tailscale network. It provides structured transcripts
rather than mirroring the whole terminal.

## Capabilities

- Discover live Pi terminals and search arbitrary Pi history.
- Render Markdown/GFM, highlighted code, collapsible tool calls/results, diffs,
  session model/token/cost totals, and current context-window consumption.
- Track read-only task and subagent lifecycle progress in pinned panels above the
  composer, including parallel and scripted-workflow child outcomes.
- Review session-specific Git changes for managed live and historical sessions,
  including commits, staged, unstaged, and untracked files relative to the
  session's original baseline.
- Change a live session's model and reasoning effort from the model badge in its
  stats bar, using the same catalog picker as new sessions. Changes go through Pi's
  own `/model` and `/thinking` commands, so they persist on the session branch.
- Set machine-wide Pi defaults for new sessions from the top-level Settings dialog:
  choose a default model from Pi's catalog and a default reasoning effort. The values
  are stored in Pi's own `settings.json`, so terminal Pi sessions share them, and other
  Pi settings are preserved.
- Rename a live session from its header. The name is saved with the Pi session
  through Pi's `/name` command and mirrored to the Herdr Core terminal label.
- Use Pi slash commands from a validated palette in the composer. Built-ins,
  prompt templates, and skills appear with descriptions, argument hints, and
  source badges. Commands that open Pi's terminal UI are marked terminal-only,
  risky commands ask for confirmation, and raw `/` or `!` prompt text is rejected.
- Send prompts while Pi is idle, done, or recovering from an error; draft the next prompt while Pi is busy.
- Attach up to five files (10 MiB each, 20 MiB total) to a prompt, including images pasted directly from the clipboard. Review thumbnails, file sizes, and remove attachments before sending. Transcript messages show compact attachment filenames while retaining the local paths Pi needs.
- Review blocked terminal dialogs and send a small allowlist of approval keys.
- Create a Pi session beneath a configurable project root, optionally choosing
  its model from this machine's Pi catalog with fuzzy search (for example
  "deepseek latest"), with an explicit session ID and an isolated Git worktree
  that maps to structured history as soon as Pi persists it.
- Create a new GitHub-backed repository from the New Session dialog. Hurrdurr
  creates the project directory, commits a starter `README.md` on `main`,
  creates the GitHub repository as private or public, configures an SSH
  `origin` remote, and pushes `main` with upstream tracking so the project syncs
  like existing projects.
- Resume any historical Pi JSONL session in a new Herdr Core terminal and
  managed worktree. Resuming an archived session recreates its worktree from
  the retained session branch.
- Stop the current turn without closing Pi, or close a live terminal after confirmation.
- Get a notification when a live session stops working while you are in a
  different session, or while the app is backgrounded, locked, or closed: a
  finished turn, an idle session, a pending approval, or an error. Alerts arrive
  through Web Push, so the backend raises them rather than the page; the bell in
  the session list enables or mutes them.
- Review the conversation and session diff side by side on desktop, with a
  persistent session sidebar and per-session drafts while switching sessions.
- Archive historical workspaces directly from the History list or the session diff,
  retaining their branches, or permanently delete a historical session — conversation,
  worktree, and branch — with explicit confirmation for unmerged commits.
- Install as a PWA over Tailscale Serve HTTPS.

## Screenshots

All screenshots use a synthetic demo session. The desktop screenshot is captured
at 1440×900 and mobile screenshots at 390×844.

### Desktop

![Desktop session workspace with a persistent session sidebar, conversation, and session diff](docs/screenshots/desktop-workspace.png)

![Desktop transcript with unlabeled chat turns, tool cards aligned to assistant bubbles, caret disclosures, and a collapsible task pane](docs/screenshots/transcript-tool-alignment.png)

### Mobile

| Session launcher                                                                                                       | Rich conversation                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| ![Live session list with status badge](docs/screenshots/session-list.png)                                              | ![Collapsed Run and Read cards, pinned task progress, and mobile composer](docs/screenshots/conversation.png) |
| **Session changes**                                                                                                    | **Tool and task details**                                                                                     |
| ![Session changes with file totals, branch details, and highlighted code diff](docs/screenshots/working-tree-diff.png) | ![Edit tool with highlighted diff and pinned task status](docs/screenshots/tool-diff.png)                     |

![Mobile view with a collapsed task pane and an expanded running subagent prompt](docs/screenshots/subagent-prompt-task-pane.png)

### Pi command palette

| Slash command palette                                                                   | Command detail and source                                                         | Risk confirmation                                                                    |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| ![Mobile composer showing the Pi command palette](docs/screenshots/command-palette.png) | ![Terminal-only command explanation](docs/screenshots/command-palette-detail.png) | ![Confirmation dialog before running /compact](docs/screenshots/command-confirm.png) |

| Desktop filtered palette                                                                       | Desktop command hint                                                                                  |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| ![Desktop palette filtered to a prompt template](docs/screenshots/desktop-command-palette.png) | ![Desktop composer showing a prompt-template command hint](docs/screenshots/desktop-command-hint.png) |

## Security and limits

- **Every device on the tailnet is trusted. There is no application login.**
  Never expose this service with Tailscale Funnel or a public reverse proxy.
- Pi only. Other Herdr Core agent kinds are not displayed.
- Existing interactive sessions update at persisted message/tool boundaries,
  not token by token.
- Existing sessions in shared checkouts have an explicit unavailable diff state;
  Hurrdurr never presents repository-wide changes or an arbitrary latest commit
  as session work. Close and resume them to begin managed tracking.
- New and legacy-resumed sessions require a clean source Git checkout. Ignored
  files such as `.env` and `node_modules` are not copied into worktrees.
- Session branches are not automatically merged, rebased, or synchronized with
  the original checkout.
- Approval and question dialogs use a terminal fallback because Herdr Core does
  not expose them as typed Pi objects. The fallback also accepts a small set of
  keys while a new session has no persisted JSONL file.
- Terminals without a unique Pi session-path mapping show an explicit warning.
  The backend never guesses a transcript from cwd or timestamps.
- Prompts are rejected while working, blocked, or unknown; settled errors can be
  followed by another prompt. There is no steering or follow-up queue. The prompt
  endpoint also rejects leading `/` and `!`/`!!` so command-shaped text cannot
  reach Pi's interactive editor by accident.
- Slash commands use a structured API and a server-owned policy. Built-ins that
  work headlessly (`/name`, `/model`, `/thinking`, `/compact`, `/reload`) are
  validated and, where needed, confirmed; prompt templates and skills use Pi's
  package resolution (user/project directories, `~/.agents/skills`, installed
  packages, and settings paths). Skills with `disable-model-invocation` such as
  `grill-me` remain available as manual `/skill:<name>` commands. Interactive,
  lifecycle, auth, trust, and share commands are advertised as terminal-only and
  rejected. Extension commands remain absent from the catalog, so unknown
  commands are rejected rather than forwarded.
- Uploaded attachments are decoded on the server into owner-only directories beneath
  `HURRDURR_STATE_DIR/attachments`, outside session worktrees. Pi receives their
  absolute paths and can inspect text or supported images with its tools. Attachment
  directories are retained after successful submission so they remain available
  during the turn; failed submissions remove their newly staged files.
- The service worker caches only application-shell assets. `/api/` responses and
  transcripts are never added to Cache Storage.
- Screenshots and attachments that Pi stores inline as base64 are extracted to
  `HURRDURR_STATE_DIR/images` under a digest of their bytes, so a transcript
  response carries a reference instead of megabytes of image data. The browser
  fetches each image from `/api/images/<digest>` and may cache it forever;
  non-raster formats are never stored, so a stray SVG block cannot be served as
  script-bearing markup. Deleting that directory is safe: it is repopulated from
  Pi's JSONL the next time a transcript is read.
- Session notifications use Web Push. The backend watches live status and POSTs
  an encrypted message to the browser's push service, so alerts still arrive
  while the app is backgrounded, locked, or closed. Consequences: the VAPID
  private key and the per-device subscription endpoints are stored owner-only in
  `HURRDURR_STATE_DIR/push` (they are credentials: an endpoint is a capability
  URL), and the notification payload transits your browser vendor's push service
  (FCM for Chrome, APNs for Safari). Subscriptions are collected only when you
  tap the bell; iOS and iPadOS allow that only in a Home-Screen web app. The
  transcript itself never leaves the machine.
- A transition that starts and ends between two status polls (about two seconds)
  is not reported: Herdr Core exposes only the current status, so there is no
  turn history to replay.
- Model output often links to host paths such as `/tmp` screenshots or files in
  the session worktree. `GET /api/files` serves those read-only, but only from
  `PROJECTS_ROOT`, `HURRDURR_STATE_DIR`, and `HURRDURR_FILE_ROOTS` (the system
  temporary directory by default). **Every allowlisted root becomes readable by
  any tailnet device**, including files such as `.env` inside a project, so
  narrow or empty `HURRDURR_FILE_ROOTS` if that matters. Responses are capped at
  25 MiB, `.git` metadata is refused, markup is served as plain text, and any
  response carries a sandboxed policy so it cannot run script in the
  application origin. Links that cannot be served render as a path chip instead
  of a broken image or dead link.

## Requirements

- Node.js 22 or newer
- Git with worktree support available on the host for isolated session diffs
- GitHub CLI (`gh`) installed and authenticated for the service user, with SSH
  access to GitHub, to create new repositories
- Herdr Core 0.1.20 or a compatible newer release
- Pi session JSONL compatible with the installed Pi CLI. The backend uses the
  `@earendil-works/pi-coding-agent` parser at `^1.10.0` (matching the current Pi 1.10.0);
  after upgrading Pi, run `npm update @earendil-works/pi-coding-agent` so the parser follows.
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

| Variable                | Default                                       | Purpose                                                  |
| ----------------------- | --------------------------------------------- | -------------------------------------------------------- |
| `HERDR_BIN`             | `herdr-core`                                  | Herdr Core executable                                    |
| `GH_BIN`                | `gh`                                          | GitHub CLI used when creating new repositories           |
| `HOST`                  | `127.0.0.1`                                   | Backend listen address; keep loopback-only               |
| `PORT`                  | `8787`                                        | Backend port                                             |
| `PROJECTS_ROOT`         | `~/projects`                                  | Only immediate children can host new sessions            |
| `HURRDURR_FILE_ROOTS`   | the system temporary directory                | Extra directories the read-only file endpoint may serve  |
| `PI_AGENT_DIR`          | `~/.pi/agent`                                 | Pi configuration and session storage                     |
| `HURRDURR_STATE_DIR`    | `${XDG_STATE_HOME:-~/.local/state}/hurrdurr`  | Workspaces, attachments, and extracted transcript images |
| `PUBLIC_ORIGIN`         | unset                                         | Optional HTTPS origin allowed for mutations              |
| `HURRDURR_PUSH_SUBJECT` | `PUBLIC_ORIGIN`, else `mailto:hurrdurr@$USER` | VAPID contact address sent to the browser push service   |

### New repositories

New repositories are created beneath `PROJECTS_ROOT` from the **New repository**
control in the New Session dialog. The server validates the name, initializes a
local Git repository on `main` with a starter `README.md` and initial commit,
creates the GitHub repository through `gh repo create` (private by default), adds
`git@github.com:<owner>/<name>.git` as `origin`, and pushes `main` with
`--set-upstream`. The new project is selected for the session immediately. If
creation or push fails, the local directory and any just-created remote are
rolled back. The service user must have `gh auth login` completed and SSH access
to GitHub; otherwise repository creation reports an actionable error in the app.

### Session workspaces

Each newly created or resumed session receives a `hurrdurr/session-*` branch and
a separate worktree beneath `HURRDURR_STATE_DIR/worktrees`. Metadata beneath
`HURRDURR_STATE_DIR/workspaces` records the original project, branch, and fixed
baseline tree. The diff includes all session commits and current worktree
changes relative to that baseline; other sessions and the original checkout do
not pollute it.

Creation starts at the source checkout's current `HEAD` and refuses staged,
unstaged, or untracked source changes. Ignored files are allowed in the source
but are not copied, so each worktree may need its own environment and dependency
setup. Changes remain on the session branch until the user explicitly merges or
applies them elsewhere.

Closing a terminal always retains its worktree. For a historical session,
**Archive workspace** is available both on the History list card and in the
session diff, and removes the worktree while keeping its branch and metadata;
Resume recreates it. Archiving still refuses uncommitted or untracked files, so
real work is never dropped. Ignored files such as `node_modules/`, `dist/`, or a
local `.env` disappear with the worktree, so archiving them asks for a second,
explicit confirmation instead of silently blocking the archival. **Delete
session** removes the Pi conversation itself, so it never appears in history
again, along with its Git workspace and branch when one exists. The conversation
is only unlinked after the workspace delete succeeds, so a refusal over dirty or
unmerged work leaves everything intact. Unmerged commits require a second discard
confirmation. A live session must be closed before it can be deleted. No
time-based cleanup runs.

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
systemctl --user enable --now hurrdurr.service
```

`PUBLIC_ORIGIN` is optional but recommended. `PROJECTS_ROOT`, `PI_AGENT_DIR`,
`HURRDURR_STATE_DIR`, `HURRDURR_FILE_ROOTS`, `HURRDURR_PUSH_SUBJECT`, `HERDR_BIN`, `GH_BIN`,
`HOST`, and `PORT` can be overridden in the same command.
`SYSTEMD_USER_DIR` changes where the unit is written, which is also useful for
installer testing.

The installer reads `systemd/hurrdurr.service.template` and writes local,
machine-specific values only to `~/.config/systemd/user/hurrdurr.service`.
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

Regenerate the unit with `npm run service:install` only when its paths or
configuration change. To remove private HTTPS access without stopping the
backend, run `tailscale serve reset` (with `sudo` if required).

### Notifications

Tap the bell in the session list on each device you want alerts on. The browser
asks for notification permission, then registers the device with the backend;
tapping again unsubscribes it. There is no delivery-test control in the app;
`POST /api/push/test` and the event log below cover that from a shell.

Android (primary target):

- Works in any Chrome tab or installed PWA, but installing the PWA gives the most
  reliable background delivery. Push arrives over the internet, so alerts show up
  even while Tailscale is disconnected; opening the notice needs the tailnet.
- If alerts never appear, check Android's app notification settings for Chrome or
  Hurrdurr, and exclude the browser from battery optimisation. Both failures leave
  the web permission reported as `granted`, so the app cannot detect them.
- The backend sends `Urgency: high` so Android does not defer alerts during Doze.

iOS/iPadOS (best effort):

- Requires iOS 16.4 or later **and** adding Hurrdurr to the Home Screen; a Safari
  tab can never subscribe. `requireInteraction` and notification actions are
  ignored, and the platform may deprioritise pushes.

VAPID keys live in `HURRDURR_STATE_DIR/push/state.json`. Deleting that file
rotates the keys and requires every device to tap the bell again.

Two operator-only endpoints make delivery verifiable without a device in hand:

```bash
curl -X POST https://your-machine.your-tailnet.ts.net/api/push/test   # send one now
curl https://your-machine.your-tailnet.ts.net/api/push/events         # what the device did
```

`/api/push/events` lists the last device-reported milestones (`received`,
`forwarded`, `shown`, `error`, `focused-*`), newest first. The push service
answers 2xx as soon as it accepts a message, so this is the only way to tell a
silent phone apart from a delivered one; the same events are in the journal.

### When the app cannot reach the server

The installed PWA keeps its shell cached, so it still opens when Tailscale is
disconnected. Instead of a generic connection error it then reports that the
device is probably not connected to Tailscale, and a banner offers a retry when
live updates drop. Reconnect Tailscale on the device and retry; if the message
persists, check `systemctl --user status hurrdurr` and the Serve configuration.

## Architecture

See [`docs/architecture.md`](docs/architecture.md) for the full module map,
request flows, contracts, invariants, gotchas, and a "where to change what"
table. The list below is a quick index.

- `src/server/herdr.ts`: shell-free Herdr Core CLI adapter, live terminal types,
  and safe Pi session identity discovery.
- `src/server/pi-sessions.ts`: Pi JSONL discovery, active-branch projection,
  message/tool pairing, usage accounting, and context-window estimates.
- `src/server/session-service.ts`: path boundaries and fresh-state mutation
  guards.
- `src/server/prompt-attachments.ts`: bounded attachment decoding, private file staging,
  and prompt path formatting.
- `src/server/session-workspaces.ts`: persistent per-session branches,
  worktrees, archive/resume, and guarded deletion.
- `src/server/git.ts`: bounded, shell-free Git command execution.
- `src/server/git-diff.ts`: baseline-based session diffs for active and archived
  workspaces.
- `src/server/local-files.ts`: read-only, allowlisted host file access for links in
  model output.
- `src/server/status-monitor.ts`: backend polling that turns settled Pi statuses
  into notifications, so alerts do not depend on the page running.
- `src/server/push-service.ts`: VAPID keys, device subscriptions, and Web Push
  delivery.
- `src/server/app.ts`: same-origin REST/SSE API and production static hosting.
- `src/shared/notifications.ts`: status-transition rules and notice text shared by
  the monitor and the client.
- `src/shared/file-links.ts`: link classification shared by the file endpoint and
  the transcript renderer.
- `src/client/`: Responsive React UI and rich transcript rendering.
- `scripts/install-service.ts`: portable systemd unit generator.
- `docs/feasibility.md`: verified Herdr Core/Pi contracts and control mapping.

Pi JSONL remains authoritative. There is no duplicate transcript database.
Herdr Core state is re-read before every mutation, and an expected session path
can resolve a moved terminal while preventing an action against a replaced
session.
