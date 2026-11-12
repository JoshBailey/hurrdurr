# Integration feasibility

Verified against Herdr Core 0.1.20 and Pi 1.5.2 on the deployment machine.

## Herdr Core control surface

The installed `herdr-core schema` exposes `terminal.list`, `terminal.get`,
`terminal.read`, `terminal.send`, `terminal.keys`, `terminal.interrupt`,
`terminal.run`, and `terminal.kill`. The CLI wraps these operations and returns
JSON when invoked with `--json`. Commands are spawned directly without a shell.

The machine runs Herdr Core (`/run/user/1000/herdr-core/default.sock`), not the
legacy `herdr` server at `~/.config/herdr/herdr.sock`. The backend therefore uses
`herdr-core`, and new PWA sessions are persistent Core terminals visible to
Herdr clients.

## Pi session mapping

Core terminal summaries expose `address`, `agent`, `cwd`, `state`, `status`, and
`turn`; `get` adds foreground process details and labels. Core does not require a
Pi JSONL path by default, so the adapter uses this order:

1. An explicit `pi.session=/absolute/path.jsonl` terminal label. All PWA-resumed
   sessions receive this label from their validated `--session` argument.
2. `PI_SESSION_FILE` in the Pi foreground process or one of its descendants.
3. A single `PI_INTERCOM_SESSION_ID` in the process tree, resolved against the
   `id` in Pi's JSONL session header. The current interactive Pi is mapped this
   way through its intercom broker child.

Missing or duplicate identities produce an unmapped warning. cwd, terminal
title, and modification time are never used as substitutes. PWA-created terminals
also receive a `herdr-pwa.name` label so an empty session has a friendly name
before Pi persists its first message.

`PrivateTmp=true` in the systemd unit was found to change `/proc` permission
checks and block broker environment discovery, so it is intentionally disabled.

## Pi structured history

Pi exports `SessionManager`, `parseSessionEntries`, and branch/context helpers.
Session JSONL provides user/assistant/tool messages, assistant tool calls,
model changes, token usage, and cost. Pi does not persist partial assistant
messages, so updates arrive at message/tool boundaries rather than token by
token. The backend reads the active branch and recomputes usage from assistant,
tool, standalone usage, compaction, and branch-summary records.

`SessionManager.listAll(customPath)` lists only immediate files, so discovery
iterates the per-cwd directories beneath Pi's session root. Real-data validation
discovered 16 sessions and projected a live transcript with messages, tools,
model, thinking level, and usage/cost.

## Control mapping

- New: validate an immediate child of `~/projects`; run interactive Pi with
  `--bg --outlive-parent --no-notify`, then wait for startup readiness.
- Resume: validate a JSONL file beneath Pi's session root, ensure its cwd exists
  and it is not already live, then run Pi with `--session <path>` and an explicit
  `pi.session` label in a new Core terminal.
- Prompt: re-read Core state and allow only `idle` or `done`, then use `send`
  without `--wait` so the HTTP request does not block for a model turn.
- Stop: use `interrupt`; this aborts the turn without closing the terminal.
- Approvals: read the visible terminal and send only allowlisted logical keys.
- Close: resolve the current terminal by ID/session path immediately before
  `kill`; never act against a stale or replaced session.

Real acceptance checks created a test Pi, submitted a local `/name` command,
closed it, and resumed/closed an inactive historical session. No existing user
session was mutated. Fake-Core API tests cover approval keys, origin rejection,
invalid paths, working-state prompt rejection, and close confirmation.
