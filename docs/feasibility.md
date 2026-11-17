# Integration feasibility

Verified against Herdr Core 0.1.20 and Pi 1.5.2 on the deployment machine.

## Herdr Core control surface

The installed `herdr-core schema` exposes `terminal.list`, `terminal.get`,
`terminal.read`, `terminal.send`, `terminal.keys`, `terminal.interrupt`,
`terminal.run`, and `terminal.kill`. The CLI wraps these operations and returns
JSON when invoked with `--json`. Commands are spawned directly without a shell.

The supported backend is Herdr Core (normally at
`$XDG_RUNTIME_DIR/herdr-core/default.sock`), not the legacy `herdr` server at
`~/.config/herdr/herdr.sock`. New PWA sessions are persistent Core terminals
visible to Herdr clients.

## Pi session mapping

Core terminal summaries expose `address`, `agent`, `cwd`, `state`, `status`, and
`turn`; `get` adds foreground process details and labels. Core does not require a
Pi JSONL path by default, so the adapter uses this order:

1. An explicit `pi.session=/absolute/path.jsonl` terminal label. All PWA-resumed
   sessions receive this label from their validated `--session` argument.
2. An explicit `pi.session.id=<uuid>` terminal label. All PWA-created sessions
   receive this label and the matching Pi `--session-id` argument. The ID is
   resolved against the `id` in Pi's JSONL session header once the first message
   persists the file.
3. `PI_SESSION_FILE` in the Pi foreground process or one of its descendants.
   Pi injects this into tool subprocesses rather than its main process, so this
   is best-effort and may only succeed while a tool is running.
4. A single `PI_INTERCOM_SESSION_ID` in the process tree, resolved against the
   `id` in Pi's JSONL session header. On Linux, an interactive Pi can be mapped
   this way through its intercom broker child.

Missing or duplicate identities produce an unmapped warning. cwd, terminal
title, and modification time are never used as substitutes. Hurrdurr-created terminals
also receive a `hurrdurr.name` label so an empty session has a friendly name
before Pi persists its first message. The legacy `herdr-pwa.name` label remains
supported when reading existing terminals.

`PrivateTmp=true` in the systemd unit was found to change `/proc` permission
checks and block broker environment discovery, so it is intentionally disabled.

## Pi structured history

Pi exports `SessionManager`, `parseSessionEntries`, and branch/context helpers.
Session JSONL provides user/assistant/tool messages, assistant tool calls,
model changes, token usage, and cost. Pi does not persist partial assistant
messages, so updates arrive at message/tool boundaries rather than token by
token. The backend reads the active branch and recomputes usage from assistant,
tool, standalone usage, compaction, and branch-summary records. Cumulative processed
tokens are derived from usage components like Pi's session stats and include cached
context on every model call; they are not a count of unique conversation tokens.
Context-window consumption uses Pi's projected-context helpers and latest valid assistant usage,
plus estimates for trailing messages. `ModelRuntime` resolves the selected
model's limit from the built-in catalog and the configured `models.json` without
network access. Pre-compaction usage is treated as stale until a fresh assistant
response, matching Pi's own footer behavior.

`SessionManager.listAll(customPath)` lists only immediate files, so discovery
iterates the per-cwd directories beneath Pi's session root. Real-data validation
projected a live transcript with messages, tools, model, thinking level, and
usage/cost.

The UI projects task calls and Pi-subagent launch/lifecycle records into pinned,
read-only progress panels rather than duplicating them in the chronological tool
stream. Subagent launch acknowledgements remain active while detached work runs;
`subagent-notify` and `subagent-incremental-child-notify` records reconcile terminal
and per-child states even when Pi marks those context notices `display: false`.
Their structured details are retained by the API projection. Other hidden custom
messages remain omitted, and Hurrdurr does not read async run-state files, subscribe
to child activity, or expose subagent mutation controls.

## Session workspaces and diff attribution

Managed sessions run in per-session Git worktrees rather than the source
checkout. Workspace metadata is keyed by the Pi session ID and records an
internally generated `hurrdurr/session-*` branch, worktree path, repository root,
relative cwd, and fixed baseline commit/tree. New and legacy-resumed sessions
require a clean source checkout and start at its current `HEAD`; repositories
without commits use an orphan worktree and Git's empty-tree object as baseline.
Ignored source files are not copied.

Active session diffs compare the fixed baseline tree with the session worktree,
which includes both commits and staged/unstaged tracked state, then append
bounded untracked-file patches. Archived diffs compare the baseline tree with
the retained session branch. Clean sessions return an empty patch; there is no
latest-commit fallback. Existing shared-checkout sessions and legacy history
without metadata return `session_diff_unavailable` because authorship cannot be
reconstructed reliably.

Closing a Core terminal does not remove a worktree. Historical workspaces can
be archived only after fresh Core state shows no matching live session and Git
reports no uncommitted, untracked, or ignored files. Archive removes the
worktree but retains its branch; resume materializes that branch at the same
path. Permanent deletion requires a clean active worktree, keeps Pi JSONL, and
requires explicit discard confirmation when session commits are not ancestors
of the repository's current `HEAD`. All Git commands use argument arrays with
`shell: false`. Temporary-repository tests cover cross-session isolation,
same-file edits, commits, orphan repositories, ignored files, archive/resume,
and deletion guards.

## Control mapping

- New: validate an immediate child of the configured project root and a clean
  Git checkout; generate a session ID and managed worktree; run interactive Pi
  from that worktree with `--session-id`, a matching `pi.session.id` label,
  `--bg --outlive-parent --no-notify`, then wait for startup readiness. Optional
  `--name` and `--model` arguments carry the chosen display name and model
  pattern; the model is validated as a Pi pattern or ID so it cannot become
  another CLI flag. Failed startup rolls back only an untouched newly created
  workspace.
- Model suggestions: `GET /api/models` runs `pi --list-models --offline` against
  the configured Pi binary, parses the provider/model table, and caches it for a
  minute. An unavailable catalog returns an empty list; the dialog still accepts
  any typed model pattern.
- Resume: validate a JSONL file beneath Pi's session root, ensure it is not
  already live, then activate its managed worktree or create one from clean
  legacy source state. Run Pi from the worktree with `--session <path>` and an
  explicit `pi.session` label in a new Core terminal. Existing resumed
  workspaces are retained if startup fails.
- Prompt: re-read Core state and allow the settled `idle`, `done`, or `error`
  states, then use `send` without `--wait` so the HTTP request does not block
  for a model turn. Pi's `error` state is resting and accepts another prompt.
  Prompt attachments are base64-decoded with per-file, combined-size, and count
  limits, then staged with sanitized names in owner-only directories beneath
  `HURRDURR_STATE_DIR/attachments`, never in the session worktree. Pi's interactive
  clipboard behavior similarly writes images to local paths. Hurrdurr includes
  those paths in an attachment block so Pi can use its read tool for text and
  supported images. After asynchronous staging, Core state is resolved and
  checked again before `send`; failure removes newly staged files. Successful
  uploads remain available for the turn.
- Stop: use `interrupt`; this aborts the turn without closing the terminal.
- Approvals and pre-persistence fallback: read the visible terminal and send
  only allowlisted logical keys. Fallback keys are accepted for blocked dialogs
  or sessions without a resolved JSONL path, after re-reading live Core state.
- Close: resolve the current terminal by ID/session path immediately before
  `kill`; never act against a stale or replaced session. Closing does not clean
  up the session worktree or branch.

Real acceptance checks created a test Pi, submitted a local `/name` command,
closed it, and resumed/closed an inactive historical session. No existing user
session was mutated. Fake-Core API tests cover approval keys, origin rejection,
invalid paths, working-state prompt rejection, and close confirmation.
