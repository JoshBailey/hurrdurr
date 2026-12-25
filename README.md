# Hurrdurr

**A private, installable workspace for Pi sessions running in Herdr Core.**

Hurrdurr turns Pi's terminal sessions into structured, readable conversations you can
control from any device on your tailnet. Follow a conversation, read its diffs, answer a
prompt, switch models, resume old work, and get notified when Pi needs you — from a phone
or a desktop, without exposing a terminal to the public internet.

![Desktop workspace with a persistent session sidebar, conversation, and session changes side by side](docs/screenshots/desktop-workspace.png)

## At a glance

- **Live control** — see every live Pi terminal, send prompts while Pi is settled, stop a
  turn, rename a session, and open approval dialogs.
- **Structured transcripts** — Markdown, highlighted code, images, file links,
  collapsible tool calls, diffs, and token/cost/context totals.
- **Isolated workspaces** — each new or resumed session gets its own branch and Git
  worktree, with a baseline-relative diff that stays clean.
- **Task and subagent awareness** — pinned progress panels show what Pi is delegating,
  including live detached-run state (active step, progress, attention, or an explicit
  unavailable state) and background-work counts in the live session list.
- **Pi-native controls** — change a live model or effort, manage machine-wide defaults,
  and run validated slash commands from the composer.
- **Always reachable** — installable PWA, Web Push notifications, automatic light and dark
  themes, and a desktop layout that keeps conversation and changes side by side.

All screenshots below use synthetic demo sessions.

## Live sessions and history

The session launcher discovers live Pi terminals and shows each session's status, project,
and message count. Search the live and historical lists, resume an old conversation in a
fresh Herdr Core terminal and worktree, archive a clean workspace, or permanently delete a
session with explicit confirmation. The History tab also has a **Clean up** button that
opens a selection dialog for user-initiated bulk deletion: historical sessions last
modified more than 30 days ago are preselected, skipped sessions are reported
individually, and discarding unmerged commits requires a second explicit confirmation.
Nothing is deleted automatically on a schedule. Tap the bell to get Web Push alerts when
a session stops working.

| Live session launcher                                                                                           | History and workspace actions                                                                           |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| ![Live session list with status badges, search, settings, and notifications](docs/screenshots/session-list.png) | ![History list with resume, archive, delete, cleanup, and archived badge](docs/screenshots/history.png) |

## Conversations built for reading

Pi's JSONL is rendered as a real transcript: GFM Markdown, syntax-highlighted code,
inline images, local file links, and collapsible tool cards. Tool results can show command
output and highlighted diffs in place. The stats bar keeps the model, reasoning effort,
context-window use, token totals, and cost within reach. While Pi is idle, done, or
recovering from an error you can send the next prompt; while it works you can draft ahead.

| Rich conversation                                                                                   | Tool details and task progress                                                                 |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| ![Mobile conversation with compact tool cards and task progress](docs/screenshots/conversation.png) | ![Edit tool card with highlighted diff and pinned task status](docs/screenshots/tool-diff.png) |

## Tasks, subagents, and attachments

Task and subagent progress stays pinned above the composer instead of scrolling away.
Queued or running subagents expand to show the full delegated prompt, including each
child of a `parallel`, `tasks`, or `chain` launch with its own task instead of the shared
original request, and scripted workflow children show their own prompt once their child
session exists — for a live step Hurrdurr reads at most the first user message from a bounded
prefix of that child's session file (the only child-session path it ever reads, never
exposed) — and parallel or scripted workflow children report their own outcomes,
and expanding a completed async worker shows
its final result — the structured output when the agent produced one, otherwise the full
retained output artifact — instead of an intermediate progress line or a filesystem path.
A queued or running row never shows a result, even when a completion notice mentions both
finished and still-running work; final output is reserved for completed rows and rows whose
state is unavailable. Detached
(background) subagent runs also report live state from Pi's own run-state artifacts: the
panel names the active step and tool, shows step progress and recent activity, raises a
**Needs attention** chip when a run is flagged, and shows **State unavailable** once the
machine-local run-state artifacts are gone instead of leaving a spinner running forever. A live session card shows a chip such as
`2 subagents working`, and a status strip above the composer notes background work after
Pi's interactive turn settles. Hurrdurr does not mirror child transcripts (it reads only the
first user message of a live child to show its prompt) or provide controls
to steer or stop subagents. Compose a prompt while Pi works, attach up to five files or
paste images from the clipboard, and review thumbnails, names, and sizes before sending.

| Subagent prompt and task pane                                                                                                     | Attachments in the composer                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| ![Mobile view with an expanded running subagent prompt and a collapsed task pane](docs/screenshots/subagent-prompt-task-pane.png) | ![Composer with a drafted prompt and an image attachment preview](docs/screenshots/attachments.png) |

## Session changes

Every new or resumed session runs in an isolated `hurrdurr/session-*` branch and worktree.
The **Changes** view shows all session commits and current worktree changes — staged,
unstaged, and untracked — relative to the original baseline, so other sessions never
pollute the diff. Changes are grouped by file: each file row shows its path and its own
additions and deletions, starts collapsed, and expands its patch only when opened. On
desktop the conversation and changes scroll side by side, alongside a persistent session
sidebar and per-session drafts.

![Desktop transcript with tool cards, task progress, subagent status, and session changes side by side](docs/screenshots/transcript-tool-alignment.png)

<img src="docs/screenshots/working-tree-diff.png" width="390" alt="Mobile session changes with file totals, workspace path, and one collapsed row per changed file">

## Start something new

Create a Pi session beneath your projects root, optionally with a display name, initial
prompt or validated slash command, and a model chosen from this machine's Pi catalog with
fuzzy search (try `deepseek latest`). Type `/` in the initial prompt to open the same Pi
command palette as the session composer, scoped to the selected project. Need a brand-new
project? **New repository** creates a GitHub repository, commits a starter `README.md` on
`main`, configures the SSH `origin` remote, and pushes the first commit so it syncs like
your other projects.

| New Pi session                                                                                                     | New GitHub-backed repository                                                               |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| ![New session dialog with project, name, initial prompt, and fuzzy model search](docs/screenshots/new-session.png) | ![New repository panel inside the New Session dialog](docs/screenshots/new-repository.png) |

## Models and defaults

Click the model badge in a live session's stats bar to change its model and reasoning
effort through Pi's own `/model` and `/thinking` commands, so the change persists on the
session branch. The Settings dialog sets machine-wide defaults for new sessions by writing
Pi's `settings.json`, so terminal Pi and Hurrdurr share one configuration. It edits Pi's
global default model and effort plus subagent defaults and per-agent
model/provider/thinking overrides in Pi's `settings.json`. Other global Pi settings remain
read-only and preserved, and credential-looking values are redacted.

| Change a live session                                                                                       | Machine-wide Pi defaults                                                                                                |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| ![Change model dialog with fuzzy-search suggestions and effort selector](docs/screenshots/change-model.png) | ![Settings dialog for default model and default effort with collapsed subagent settings](docs/screenshots/settings.png) |

## Pi commands, without the terminal

Type `/` in either the session composer or the New Session initial prompt to open the
shared, validated Pi command palette. Built-ins, prompt templates, and skills appear with
descriptions, argument hints, and source badges. Terminal-only commands explain why they
cannot run here, risky commands ask for confirmation, and raw `/` or `!` prompt text is
rejected rather than forwarded. New-session commands are pre-validated against the selected
project and run once the session starts.

| Slash command palette                                                                   | Command detail and source                                                         | Risk confirmation                                                                    |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| ![Mobile composer showing the Pi command palette](docs/screenshots/command-palette.png) | ![Terminal-only command explanation](docs/screenshots/command-palette-detail.png) | ![Confirmation dialog before running /compact](docs/screenshots/command-confirm.png) |

| Desktop filtered palette                                                                       | Desktop command hint                                                                                  |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| ![Desktop palette filtered to a prompt template](docs/screenshots/desktop-command-palette.png) | ![Desktop composer showing a prompt-template command hint](docs/screenshots/desktop-command-hint.png) |

## Notifications

Tap the bell in the session list on any device to subscribe it to Web Push. The backend
watches live status, so alerts still arrive when Hurrdurr is backgrounded, locked, or
closed: a finished turn, an idle session, a pending approval, or an error. A notice is
sent only once both halves are done — the top-level agent has finished its turn and no
detached subagents are still running — so a session whose turn settles while background
work continues, or whose subagents finish while it is still working, stays silent until
both are true. Full delivery details and operator
diagnostics are in [docs/operations.md](docs/operations.md#notifications).

## Light and dark

Hurrdurr follows your device's light or dark color preference automatically.

![Desktop workspace in dark mode](docs/screenshots/desktop-workspace-dark.png)

<img src="docs/screenshots/conversation-dark.png" width="390" alt="Mobile conversation in dark mode">

## Quick start

Requirements: Node.js 22+, Herdr Core 0.1.20+, Pi, Git with worktree support, GitHub CLI
(`gh`) for repository creation, and Tailscale with HTTPS enabled.

```bash
npm ci
npm run build
PUBLIC_ORIGIN=https://your-machine.your-tailnet.ts.net npm run service:install
systemctl --user daemon-reload
systemctl --user enable --now hurrdurr.service
tailscale serve --bg --yes --https=443 http://127.0.0.1:8787
```

Open the HTTPS URL on a tailnet device and install Hurrdurr as a PWA (on Android:
**Add to Home screen / Install app**). For local development, `npm run dev` serves the UI
at `http://127.0.0.1:5173` and proxies to the backend on `127.0.0.1:8787`.

Configuration variables, systemd operation, notification delivery, and troubleshooting
live in [docs/operations.md](docs/operations.md) and [`.env.example`](.env.example).

## Security and limits

- **Tailnet-only and trusted by design.** There is no application login; every device on
  your tailnet can control sessions. Never enable Tailscale Funnel or put a public proxy in
  front of the backend.
- **Pi only.** Transcripts are read from Pi JSONL, which stays authoritative; Hurrdurr keeps
  no duplicate transcript database. Existing interactive sessions update at persisted
  message and tool boundaries, not token by token.
- **Managed worktrees.** New and resumed sessions require a clean source checkout; ignored
  files are not copied. Existing shared-checkout sessions show an explicit unavailable diff
  state until closed and resumed. Session branches are never merged automatically.
- **Read-only host files.** Links in model output are served only from `PROJECTS_ROOT`,
  `HURRDURR_STATE_DIR`, and `HURRDURR_FILE_ROOTS` (the system temporary directory by
  default). Every allowlisted root is readable by any tailnet device, so narrow it if that
  matters.
- **Commands and prompts are validated.** Raw `/` and `!` prompt text is rejected, slash
  commands (including the New Session initial command) follow a server-owned policy, and
  blocked terminal dialogs accept only a small allowlist of approval keys.
- **Push payloads leave the machine; transcripts do not.** Notification payloads transit
  your browser vendor's push service, while VAPID keys and subscription endpoints stay
  owner-only under `HURRDURR_STATE_DIR/push`.
- **The service worker caches only the app shell.** `/api/` responses and transcripts are
  never stored in Cache Storage.

The full security and limits list is in
[docs/operations.md](docs/operations.md#security-and-limits).

## Documentation

- [docs/operations.md](docs/operations.md) — configuration, session workspaces, systemd,
  notifications, and troubleshooting.
- [docs/architecture.md](docs/architecture.md) — module map, request flows, contracts, and
  where to change what.
- [docs/feasibility.md](docs/feasibility.md) — verified Herdr Core and Pi integration
  contracts.
- [AGENTS.md](AGENTS.md) — contributor commands, safety rules, and testing expectations.
