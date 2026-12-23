# Integration feasibility

Originally verified against Herdr Core 0.1.20 and Pi 1.5.2. The deployment machine now runs
Herdr Core 0.1.23 and the Pi 1.10.0 CLI, and the parser dependency follows the installed Pi
through the `@earendil-works/pi-coding-agent` `^1.10.0` range. The live smoke checks were
run against 1.5.2; re-run them after a Pi upgrade.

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
tool, standalone usage, compaction, and branch-summary records. Async subagent
runs whose usage pi-subagents never reported on a parent tool result (a bare launch,
a `subagent-notify` completion, or a still-running run) additionally contribute
their status-recorded `totalCost` — the run-level summary, else the settled steps'
— deduped against foreground/`bg_wait` tool-result usage already counted and
against workflow parents counted through their children instead. Cumulative processed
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
Their structured details are retained by the API projection, and the panel splits
their plain-text body into the delegated result and the per-child output previews
that Pi-subagents only inline in that notice, dropping the correlation footer the
parent agent needs. Rows also show a delegated-task snippet (expanding a non-finished row reveals the full
prompt), the task panel collapses from its header, and the fleet span comes from launch
and settlement timestamps. Other hidden custom messages remain omitted. Hurrdurr does not
expose subagent mutation controls.

## Detached subagent run state

Verified against pi-subagents 0.90.0's documented consumer contract and installed artifact
writer. Pi-subagents writes machine-readable lifecycle artifacts for detached runs, and
Hurrdurr reads them read-only as the authoritative source for async activity instead of
scraping terminal output or waiting for a completion notice. Its contract is:

- `<tempRoot>/async-subagent-runs/<runId>/status.json` holds the run's projected state, and
  `<tempRoot>/async-subagent-runs/.active-runs/<runId>` is an empty marker file created
  while a run is `queued` or `running` and removed on terminal reconciliation. Only regular
  marker files with path-safe names are read; the adjacent `tool-calls/` alias entries are
  ignored. A marker alone does not prove liveness: Hurrdurr reconciles each marker with its
  `status.json` state and counts only leaf live runs (`queued`, `running`, `paused`,
  `attention`). Terminal or `unknown` markers left by a killed runner are dropped, and a
  marker whose artifact is missing, malformed, or oversized is not counted at all.
  Pi-subagents also writes a marker for a workflow parent run alongside every child run it
  launches (`status.json.parentWorkflowRunId`); a live run named as another live run's
  parent is folded into that family, so only leaf live runs are counted. One workflow
  running one child therefore counts as 1, N concurrent children count as N, and a live
  child whose parent marker has already been released still counts.
- The `.active-runs` index maps active runs to their owning parent session through
  `status.json.sessionId`, which is the parent's session file path when persisted and a
  bare session id otherwise. Hurrdurr matches both forms against the live session's
  canonical JSONL path and its Pi session id.
- `status.json` fields consumed: `sessionId` (ownership only, never serialized), `label` /
  `sessionName`, `mode`, `state`, `activityState` (`needs_attention` only), `startedAt`,
  `endedAt`, `lastUpdate`, `lastActivityAt`, `durationMs`, `turnCount`, `totalTokens` /
  `tokens` (number or `{ total }`), `currentStep`, `currentTool`, `error`, `progressText`,
  `watchdog` (`phase`, `reason`, `error`), and `steps[]`. Step entries consume
  `childId`/`workflowKey`/`key`/`runId` as an identity, `label`/`sessionName`/`agent`,
  `agent`, `status`, `activityState`, `currentTool`, `startedAt`/`endedAt`/`durationMs`,
  `turnCount`, `tokens`/`totalTokens`, `error`/`progressText`, `watchdog`,
  `structuredOutput`, `description` (as a live prompt when it is not `[prompt redacted]`),
  `sessionFile` (only for the documented live-prompt extraction below), and one level of
  `children[]` with `id`/`runId`/`childId`, `label`/`sessionName`/`agent`, `agent`, `state`,
  `activityState`, `currentTool`, timing, `turnCount`, `tokens`/`totalTokens`,
  `error`/`progressText`, `watchdog`, and `structuredOutput`. `totalCost` contributes
  only `costUsd` (run, step, and child level). `workflow.trace`, `results`, `outputFile`,
  model, and extension fields are not projected. `structuredOutput` is bounded to 64 KiB and is preferred over
  the text output artifact as a completed worker's final result, because agents that end
  with a `structured_output` call often leave only an intermediate progress sentence in
  `_output.md`. Workflow parent steps omit child `structuredOutput`, so Hurrdurr also reads
  each child run's own `status.json` (cached) for the `structuredOutputs` map keyed by child
  run id.
- Forward compatibility follows pi-subagents' own rule: unknown fields and unknown event or
  state values are ignored rather than failing the artifact. Unrecognized
  `state`/`status` values map to `unknown`; `pending` maps to `queued`,
  `complete`/`completed` to `completed`, and `rejected` to `failed`.
  `activityState: 'needs_attention'` or a watchdog `phase` of `stale`/`failed` upgrades
  the run, step, or child to `attention`, with the watchdog reason, then `error`, then
  `progressText` as the bounded note.
- Path-bearing fields (`cwd`, `transcriptPath`, `asyncDir`, `sessionRoot`, and run-level
  `sessionFile`) are never read or returned, and `details.asyncDir` in the transcript is
  deliberately ignored. The single documented exception is `steps[].sessionFile`: for a
  live step whose `description` is the redacted placeholder, Hurrdurr reads only the first
  64 KiB of that child session file to extract its first `role: 'user'` message's text
  blocks, bounded to 16 KiB; the path is never returned or logged and nothing else from the
  child transcript leaves the server. The path must be absolute, canonicalize inside the
  session-owned `<session-basename>/` directory derived from the validated parent session
  path and `config.piSessionsDir`, and be a regular file; a symlinked sessions-root alias
  is tolerated because containment is proven on the canonical `realpath`. A queued scripted-workflow child has no session file yet, so it shows its label and
  agent until the child starts and its prompt becomes readable. The root is derived from
  configuration: `HURRDURR_SUBAGENT_RUNS_ROOT`, else
  `<PI_SUBAGENTS_TEMP_ROOT>/async-subagent-runs` (honouring Pi's own override so service
  and Pi agree), else `<tmpdir>/pi-subagents-uid-<uid>/async-subagent-runs` on platforms
  with `getuid`. Run ids must match `/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/` and are not
  `tool-calls`; both the lexical path and its `realpath` must stay inside the canonical
  root, and `status.json` must be a regular file of at most 512 KiB.
- Projection is bounded: at most 10 runs per session (the newest transcript ids), 50
  steps per run, 100 nested nodes, and 200 characters per returned string. Reads are
  cached by a `stat` fingerprint (`path`, `mtimeMs`, `size`), and a missing, unreadable,
  oversized, or malformed artifact projects to `state: 'unknown'`,
  `observed: 'unavailable'` — never an error and never a guessed running state.
- Run state is machine-local evidence, not a ledger. It lives in the machine's temporary
  root (often `/tmp`), is subject to pi-subagents' retention cleanup (currently 30 days,
  or 90 days while a resumable session file exists) and to the OS clearing the temporary
  directory, and can disappear at any time. Hurrdurr keeps no copy of run state: once the
  run-state artifacts are gone the UI says state is unavailable unless the transcript
  already recorded a terminal outcome. `status.json` is rewritten when the activity
  classification changes rather than as a fixed heartbeat, so a long quiet tool call can
  leave it unchanged; Hurrdurr shows the reported timestamps and never infers failure or
  liveness from file age.
- Completed workers' output artifacts live separately under Pi's permanent session
  directory as `<session-dir>/subagent-artifacts/<runId>_<agent>_output.md`. Hurrdurr
  derives that directory from the validated session path, requires it and each matched
  file to stay inside the canonical sessions root, and returns bounded artifact text
  (32 files, 64 KiB per file, 256 KiB per response) in the session detail so the expanded
  panel row can show the full report instead of an unusable path link. Artifact file
  paths are never serialized.
- Live step prompts are returned in the session detail as `SubagentActivity.prompts`
  keyed by the step's child run id (falling back to the owning run id), mirroring the
  `structuredOutputs` map. A live step (`queued`, `running`, `paused`, `attention`) uses a
  non-redacted `steps[].description` (also projected as `SubagentStepActivity.prompt`)
  without opening any file; the `[prompt redacted]` placeholder falls through to the
  bounded child-session extraction above. Because prompts are live-only data, the bounds
  favor the newest references: the newest 64 referenced run ids are loaded, at most 64
  distinct child session files are read (newest run and step first), and one response
  returns at most 256 KiB of prompt text. Terminal and `unknown` steps are skipped before
  any file access, unsupported paths are ignored without throwing, and extracted prompts
  plus ENOENT misses are cached by session-file `stat` signature in a bounded LRU
  (`MAX_CACHE_ENTRIES`).
- Live refresh reuses the existing SSE poll: `liveRevision()` includes a sorted
  `runId:mtimeMs:size` fingerprint for active runs, so a rewritten `status.json` makes the
  next poll emit `sessions-changed`. In-process `subagent:*` events are not consumed, no
  child transcript is mirrored beyond the bounded first user message for live prompts, no
  new endpoint is added, and subagent mutation controls remain absent.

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
reports no uncommitted or untracked files. Ignored files (`node_modules/`,
`dist/`, a local `.env`) are discarded with the worktree, so they require an
explicit second confirmation rather than blocking archival forever. Archive
removes the worktree but retains its branch; resume materializes that branch at
the same path. Permanent deletion removes the worktree and branch, then unlinks
the Pi JSONL and its sibling `<session-basename>/` subagent-artifact directory,
so the conversation cannot reappear in history or Pi's resume picker. A live
pane reporting the same path or session id refuses deletion, and session commits
that are not ancestors of the repository's current `HEAD` require explicit
discard confirmation. All Git commands use argument arrays with `shell: false`.
Temporary-repository tests cover cross-session isolation, same-file edits,
commits, orphan repositories, ignored files, archive/resume, deletion guards,
and deleting a legacy session that has no managed workspace.

## Control mapping

- New: validate an immediate child of the configured project root and a clean
  Git checkout; generate a session ID and managed worktree; run interactive Pi
  from that worktree with `--session-id`, a matching `pi.session.id` label,
  `--bg --outlive-parent --no-notify`, then wait for startup readiness. Optional
  `--name` and `--model` arguments carry the chosen display name and model
  pattern; the model is validated as a Pi pattern or ID so it cannot become
  another CLI flag. Failed startup rolls back only an untouched newly created
  workspace. An optional plain `initialPrompt` is rejected when its trimmed text
  starts with `/` or `!`, then sent through the prompt guard after startup
  re-reads settled `idle`/`done`/`error` state. An optional structured
  `initialCommand` is validated against the selected project's command catalog
  before the worktree or terminal exists, then executed through the live command
  path after startup; either post-start failure closes the just-started pane and
  rolls back the untouched workspace.
- Model suggestions: `GET /api/models` runs `pi --list-models --offline` against
  the configured Pi binary, parses the provider/model table, and caches it for a
  minute. An unavailable catalog returns an empty list; the dialog still accepts
  any typed model pattern.
- Resume: validate a JSONL file beneath Pi's session root, ensure it is not
  already live, then activate its managed worktree or create one from clean
  legacy source state. Run Pi from the worktree with `--session <path>` and an
  explicit `pi.session` label in a new Core terminal. Existing resumed
  workspaces are retained if startup fails.
- Rename: re-read Core state, reject `blocked` and `unknown` states (a pending
  approval dialog owns the keyboard), then submit Pi's `/name <name>` command
  through the same `send` path. Pi appends a `session_info` entry, so the name
  survives a resume. Hurrdurr also writes `hurrdurr.name` and an explicit
  `hurrdurr.rename` label; the latter outranks Pi-derived names while the
  terminal is live so the UI updates immediately, including before Pi persists
  the file. Names are trimmed, limited to 100 characters, and control
  characters are rejected. A file-watcher event invalidates the short history
  cache so the next bootstrap observes Pi's new `session_info` entry.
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
- Model and effort: Pi's `/model <provider/id>` selects a model only when the argument
  resolves exactly; any other input opens Pi's interactive picker, which the PWA cannot
  drive and which would leave the terminal waiting for input. Hurrdurr therefore checks
  the submitted value against `pi --list-models --offline` first, then sends `/model`
  and, when requested, `/thinking <level>` in that order so Pi clamps the effort against
  the new model. Both commands are typed into the editor, so only the settled
  `idle`, `done`, and `error` states are accepted. A verified smoke test against Pi
  1.5.2 showed the exact-ID command appending `model_change`, `/thinking low` appending
  `thinking_level_change`, and the footer reflecting both.
  - Measured: `herdr-core send` returns in ~0.25 s for a prompt but waits out a ~5 s
    settle for any slash command because it never starts a turn. The model route
    therefore answers after validation and types the commands from a background chain
    (kept in order per pane); a change returns in ~1 s and the UI picks the result up
    through the JSONL watcher.
  - Pi creates a session's JSONL on its first message. A change on a brand-new session is
    applied in Pi (the footer updates) but stays invisible to Hurrdurr's JSONL-derived
    stats, and the session remains unmapped, until that first message persists the file;
    the buffered `model_change`/`thinking_level_change` records then appear at the top.
  - `herdr-core send` wraps the text as `<hc from=…>` when the calling process exports
    `HC_TERMINAL_ID`, which delivers it as a chat message instead of a slash command.
    The systemd service has no such identity; the adapter also strips `HC_TERMINAL_ID`
    and `HC_SCOPE` so a backend started inside a Herdr terminal behaves the same.
- Defaults: Pi stores its global default model and effort in
  `~/.pi/agent/settings.json` as `defaultProvider`, `defaultModel`, and
  `defaultThinkingLevel`. Hurrdurr's Settings dialog updates those keys plus Pi's global
  `subagents` block, keeping every other Pi setting intact. The default model is
  validated against `pi --list-models --offline` and split at the first `/` into provider
  and model ID so it matches Pi's lookup; new sessions pass no `--model` unless the user
  overrides it at creation, leaving Pi to apply the saved defaults. `GET /api/settings`
  returns `{ defaults, info }`, where `info` is a read-only view of the remaining
  top-level global keys plus a typed `subagents` projection (`defaultModel`,
  `defaultProvider`, `defaultThinking`, `maxThinking`, `disableThinking`, and per-agent
  `agentOverrides` with model/provider/thinking plus any extra keys). Credential-looking
  keys (`apiKey`, `secret`, `token`, `password`, `credential`, `authorization`, `cookie`,
  `privateKey`) and `!`-prefixed command values are redacted before leaving the backend;
  only global settings are exposed, not per-project `.pi/settings.json` overrides.
  `PUT /api/settings` accepts `defaultModel`, `defaultThinkingLevel`, and a `subagents`
  patch (`defaultModel`, `defaultProvider`, `defaultThinking`, `maxThinking`,
  `disableThinking`, and `overrides` entries with `agent` plus `model`, `defaultProvider`,
  `thinking`, or `remove`). Updates are tri-state: omitted fields stay unchanged, `null`
  deletes a key, and explicit values replace it. Per-override `model`, `defaultProvider`,
  and `thinking` also accept `false` as an explicit value, and `remove: true` deletes the
  whole override and cannot be combined with field changes. Models and providers are
  validated against the Pi model catalog (override models may also be `inherit`) and
  thinking levels against Pi's level set. Unknown subagent keys, per-override extras,
  unrelated top-level keys, and hidden/redacted values are preserved: writes apply to
  the raw parsed file and replace it atomically rather than mutating the redacted
  projection. The PUT response is the full `{ defaults, info }` `PiSettingsResponse`, so
  old clients reading `defaults` and new clients reading `info` both work.
- Commands: because `herdr-core send` pastes into Pi's interactive editor, any raw
  leading `/` or `!`/`!!` would execute there. Hurrdurr therefore rejects
  command-shaped text on the prompt route and exposes a structured command route.
  The server catalog mirrors Pi 1.10's built-in menu policy and uses Pi's package
  resolution for prompt templates and skills (conventional user/project directories,
  `~/.agents/skills`, installed packages, and settings paths), including skills with
  `disable-model-invocation` that remain manual `/skill:<name>` commands. It rejects
  unknown/unavailable commands, validates arguments, and requires `confirm: true`
  for context or resource-changing commands. Interactive selectors, lifecycle, auth, trust, and share commands stay
  terminal-only so the PWA cannot leave Pi blocked in a modal it cannot drive.
  `POST /api/sessions` accepts one optional structured `initialCommand`; it is
  pre-validated against the selected project before workspace allocation and then
  re-checked and executed through the live command path after startup, while a
  request with both `initialPrompt` and `initialCommand` is rejected.
- Stop: use `interrupt`; this aborts the turn without closing the terminal.
- Approvals and pre-persistence fallback: read the visible terminal and send
  only allowlisted logical keys. Fallback keys are accepted for blocked dialogs
  or sessions without a resolved JSONL path, after re-reading live Core state.
- Close: resolve the current terminal by ID/session path immediately before
  `kill`; never act against a stale or replaced session. Closing does not clean
  up the session worktree or branch.

Real acceptance checks created a test Pi, submitted a local `/name` command,
closed it, and resumed/closed an inactive historical session. A separate
smoke test created a uniquely named test terminal, changed its model and thinking
level with raw `send`, verified the JSONL entries, then killed it and removed its
temporary directory and session file. No existing user session was mutated.
Fake-Core API tests cover approval keys, origin rejection,
invalid paths, working-state prompt rejection, and close confirmation.

## Local file links

Pi transcripts are text. When a model writes Markdown such as
`![shot](/tmp/shot.png)`, `[report](file:///tmp/report.md)`, or
`[list](docs/screenshots/list.png)`, the link target is a host path, not a URL
the browser can reach. Verified failure modes before this work:

- An `<img>` request for `/tmp/shot.png` reached the backend and returned
  `404 application/json`, so the image rendered as broken.
- Navigating to the same path returned the SPA fallback (`200 text/html` for
  `Accept: text/html`), so a link click appeared to reload the application in a
  new tab.
- `react-markdown` `defaultUrlTransform` allows only
  `http(s)|irc(s)|mailto|xmpp`, so `file://` targets became `href=""` and were
  dead on click.
- Relative targets resolved against the browser route, not the session working
  directory, and `~/…` targets were never expandable.

Hurrdurr now classifies each target in `src/shared/file-links.ts` and routes host
paths through `GET /api/files?path=…&cwd=…`:

- Remote URLs, in-page anchors, protocol-relative URLs, inline `data:image`
  payloads, and `file:` URLs keep working; host paths are served read-only.
- `cwd` is the session working directory (the summary `cwd`, which can be empty
  for unresolved history entries). It is canonicalized and must itself be inside
  an allowed root; relative targets without it degrade to a path chip.
- The endpoint canonicalizes with `realpath`, requires the target to be inside
  `PROJECTS_ROOT`, `HURRDURR_STATE_DIR`, or `HURRDURR_FILE_ROOTS`, refuses `.git`
  path segments and non-regular files, and opens the file once so the size check
  and read share a handle. Responses are capped at 25 MiB.
- Response headers are `nosniff`, `CORP: same-origin`, a
  `default-src 'none'; sandbox` CSP, and a short private cache. Markup and SVG
  are never served with an executable content type: markup is `text/plain`, and
  SVG relies on the sandbox policy if the URL is opened directly.
- Any target that cannot be served renders as a path chip with a copy action, so
  deleted screenshots and unsupported schemes never look like broken output.

Real acceptance checks covered a `/tmp` screenshot, a repo-relative image, a
`file:` link, a deleted file, and an unresolvable relative path; the browser
loaded served images through `/api/files` while no `/api/` URL entered Cache
Storage.

## Session status notifications

Herdr Core reports one `agent_status` per terminal and Hurrdurr re-reads it every
two seconds. A status transition is therefore visible from the backend, and that
is where notifications are decided: a suspended mobile app runs no page
JavaScript, which is exactly the situation alerts exist for. Verified behavior
behind the design:

- `src/server/status-monitor.ts` polls only while at least one device is
  subscribed, and reads the cheap live revision before it re-reads sessions, so an
  idle backend costs one Herdr Core snapshot per tick. Detection is the shared
  `SessionStatusTracker`, so the transition rules are unit-tested once. Losing the
  last subscriber resets the tracker, so re-enabling never replays an old
  completion.
- Only `working` to `done`, `idle`, `blocked`, or `error` is reported, and only
  when no detached subagents are active at the same time: the notice waits until
  both the top-level turn has finished and every detached run is done. A turn that
  settles while runs continue has its notice deferred until the active count drains
  to zero while the session remains settled; runs finishing while the top level is
  still working produce no notice of their own. A status that was never observed as
  `working` is not a completion, and `unknown` means
  Hurrdurr could not read Core state rather than that the turn settled.
- A turn that starts and ends between two polls produces no notice rather than a
  late or false one: Core exposes the current status only, with no per-turn event
  stream to replay.
- Delivery is Web Push (VAPID, `aes128gcm`) through the browser's push service,
  the only transport that wakes the application service worker while the PWA is
  backgrounded, locked, or closed. The server reaches FCM/APNs/Mozilla over the
  internet, and the device-to-service leg does not use the tailnet, so an alert
  still arrives while Tailscale is disconnected. Opening it does need the tailnet.
- Messages carry `Urgency: high` and `TTL: 600`. Normal urgency is what Android
  defers during Doze, and a stale completion alert has no value.
- Endpoints answering 404/410 are pruned; other failures keep the device and are
  logged without stopping later polls.
- When a same-origin window is focused the worker posts the notice to the page
  instead of showing it, because only the page knows which session is on screen.
  Clicking a notice focuses an existing window and posts the session ID, or opens
  the `?session=` deep link when nothing is running. No `/api/` URL enters Cache
  Storage.
- VAPID keys and subscription endpoints are credentials stored owner-only in
  `HURRDURR_STATE_DIR/push/state.json`; a corrupt file is regenerated rather than
  blocking startup, at the cost of devices re-registering.
- Verified platform limits: Android needs no install and honours priority, `tag`,
  actions, and a monochrome `badge`; iOS 16.4+ requires a Home-Screen web app,
  ignores `requireInteraction` and actions, and may deprioritise delivery.
  Failure modes the web platform cannot observe on Android (muted Chrome
  notifications, battery optimisation) are diagnosed with the operator-only
  `POST /api/push/test` and the device-reported milestones in
  `GET /api/push/events`; the app has no delivery-test control.
