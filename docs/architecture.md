# Architecture map

A dense guide for agents and contributors. It answers "where does this live, what calls
what, and what must not break" without reading the whole tree. Read this first, then the
one or two files your task actually touches.

Companions:

- `README.md` — user-facing capabilities, product tour, and quick start.
- `docs/operations.md` — configuration, session workspaces, systemd, notifications, and troubleshooting.
- `docs/feasibility.md` — verified Herdr Core / Pi integration contracts and rationale.
- `AGENTS.md` — mandatory commands, safety rules, and testing expectations.

Line references are approximate; confirm with `grep -n` before editing.

## Fast orientation

- Shared API/transcript contract: `src/shared/types.ts`. Read it before touching any
  server/client boundary.
- Single composition root: `buildApp()` in `src/server/app.ts` wires every server module.
- Authoritative state is external: Pi JSONL for transcripts, `herdr-core` for live
  terminals, Git for changes. Hurrdurr keeps no transcript database.
- The UI is a single React component tree with no router and no state library; selection
  lives in `?session=` and in `App` state.
- Typical change surface: route + zod schema (`app.ts`) → service method
  (`session-service.ts`) → adapter (`herdr.ts` / `pi-sessions.ts` / `session-workspaces.ts`)
  → client call (`client/api.ts`) → screen (`SessionView.tsx` / `Transcript.tsx`).

## System shape

```
Browser PWA (React, public/sw.js)
   │  REST /api/*  +  SSE /api/events
   ▼
Fastify server, 127.0.0.1:8787  ── Tailscale Serve (tailnet-only HTTPS) in front
   ├─ spawn herdr-core  (argv arrays, shell:false) ──► Pi terminals in Herdr Core
   ├─ read Pi JSONL     (~/.pi/agent/sessions/**)   ──► transcripts, usage, context
   ├─ read run state    (<tempRoot>/async-subagent-runs) ──► detached subagent activity
   ├─ spawn pi --list-models --offline              ──► model suggestions (60s cache)
   ├─ spawn git         (argv arrays, shell:false)  ──► worktrees, diffs
   └─ serve allowlisted host files                  ──► /api/files, dist/client
```

Authoritative sources of truth:

| Fact                             | Source                                         |
| -------------------------------- | ---------------------------------------------- |
| Conversation, tools, usage       | Pi JSONL session files                         |
| Live terminals, status, pane IDs | `herdr-core` snapshot                          |
| Detached subagent activity       | pi-subagents `async-subagent-runs` artifacts   |
| Session name to persist          | Pi `/name` (mirrored to Core label)            |
| Worktree, branch, baseline       | `$HURRDURR_STATE_DIR/workspaces/<key>.json`    |
| Project list                     | immediate child directories of `PROJECTS_ROOT` |

Short-lived caches only: 1s history list (`PiSessionStore.listHistory`, revalidated per
session directory by file `stat`), a content-addressed image cache, a `stat`-fingerprint
cache of pi-subagents run state (≤256 runs), and a 60s model catalog. Everything else
re-reads live state on demand — usually more than once per mutation on purpose.

## Runtime and deployment topology

- `src/server/index.ts` — top-level `loadConfig()` → `buildApp()` → `listen()`. Listen
  failure exits 1; `SIGINT`/`SIGTERM` close the app. No cluster, no workers.
- Development: `npm run dev` runs `tsx watch` on the backend plus Vite on
  `127.0.0.1:5173`; Vite proxies `/api` to `127.0.0.1:8787`.
- Production: `NODE_ENV=production` makes `buildApp` require `dist/client` (throws if
  missing) and serve it with `@fastify/static` plus an SPA fallback for GET/HEAD requests
  that accept HTML. Unknown `/api/*` always returns JSON 404.
- The systemd user unit is generated, never committed: `scripts/install-service.ts`
  substitutes `systemd/hurrdurr.service.template` and writes
  `~/.config/systemd/user/hurrdurr.service`. `SYSTEMD_USER_DIR` redirects it for tests.
- `public/sw.js` is copied verbatim into `dist/client`; the client registers it only in
  production builds (`main.tsx`), with `updateViaCache: 'none'` and a `registration.update()`
  on every reveal: an installed PWA is resumed rather than reloaded, so nothing else would
  ever look for a new shell. Navigations bypass the HTTP cache (`cache: 'no-store'`); the
  worker's own cache is the only offline fallback.

## Server module map

| File                               | Responsibility                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `src/server/index.ts`              | Process entry: config, listen, signal handling.                                                         |
| `src/server/app.ts`                | Composition root, zod schemas, hooks, all routes, SSE, error mapping, static hosting.                   |
| `src/server/config.ts`             | `AppConfig`, env parsing, file-root allowlist defaults.                                                 |
| `src/server/herdr.ts`              | Only Herdr Core boundary: CLI adapter, terminal normalization, Pi identity discovery.                   |
| `src/server/repositories.ts`       | Create projects beneath `PROJECTS_ROOT`: Git init, starter commit, GitHub repo, origin push.            |
| `src/server/pi-sessions.ts`        | Pi JSONL discovery, active-branch projection, usage/context math, path authorization.                   |
| `src/server/subagent-run-state.ts` | Bounded read-only reader for pi-subagents async run state and completed worker output artifacts.        |
| `src/server/session-service.ts`    | Live-session mapping, mutation guards, orchestration, project command discovery, bootstrap aggregation. |
| `src/server/session-workspaces.ts` | Per-session worktrees, branches, metadata, archive/activate/remove.                                     |
| `src/server/git.ts`                | Only `git` spawn surface; bounded output, timeouts, exit-code policy.                                   |
| `src/server/git-diff.ts`           | Baseline-relative session patch including untracked files.                                              |
| `src/server/prompt-attachments.ts` | Decode/stage prompt attachments, format prompt text with paths.                                         |
| `src/server/local-files.ts`        | Read-only allowlisted file reads for `/api/files`.                                                      |
| `src/server/transcript-images.ts`  | Content-addressed store for images embedded in Pi JSONL; serves `/api/images/:id`.                      |
| `src/server/pi-commands.ts`        | Curated Pi command policy; Pi package-resolved prompt-template/skill discovery.                         |
| `src/server/pi-models.ts`          | Parse `pi --list-models --offline` table; TTL cache.                                                    |
| `src/server/pi-settings.ts`        | Read/update Pi defaults and `subagents` in `settings.json`; project a redacted settings/subagents view. |
| `src/server/file-watcher.ts`       | chokidar watcher over `piSessionsDir`; emits `changed` / `watch-error`.                                 |
| `src/server/status-monitor.ts`     | Backend status polling that pushes notices when a session stops working.                                |
| `src/server/push-service.ts`       | VAPID keys, subscription store (`$HURRDURR_STATE_DIR/push`), Web Push delivery.                         |
| `src/server/push-events.ts`        | In-memory device-reported push milestones for `/api/push/events` diagnostics.                           |
| `src/server/errors.ts`             | `ServiceError` and `assertCondition` — the service-layer error vocabulary.                              |
| `src/shared/types.ts`              | API and transcript contracts shared by server and client.                                               |
| `src/shared/attachments.ts`        | Attachment and prompt-body limits shared by server schema and composer.                                 |
| `src/shared/file-links.ts`         | Path/link classification shared by `/api/files` and Markdown rendering.                                 |
| `src/shared/images.ts`             | Transcript image ID pattern and `/api/images/:id` URL builder.                                          |
| `src/shared/notifications.ts`      | Settled-status rules, transition tracker, and notice text shared by server and client.                  |
| `src/shared/workspace-paths.ts`    | Display-only workspace-relative path rewriting for tool titles.                                         |
| `src/shared/run-commands.ts`       | Display-only stripping of Pi's leading absolute `cd` wrapper from run titles.                           |

### `app.ts` — HTTP surface

`buildApp(config)` constructs `TranscriptImageStore`, `PiSessionStore`, `HerdrClient`,
`PiCommandCatalog`, `PiModelCatalog`, `SubagentRunStore`, `SessionService`,
`SessionWorkspaceStore`, `PromptAttachmentStore`, `LocalFileService`,
`SessionFileWatcher`, `PushService`, `PushEventLog`, and `StatusMonitor`, then:

- `onRequest`: `Cache-Control: no-store` for every `/api/*`; origin check for
  non-GET/HEAD/OPTIONS against `PUBLIC_ORIGIN`, the two Vite dev origins, and the request's
  own origin. A missing `Origin` header is allowed.
- `onSend`: `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and a default
  app CSP applied only when the handler did not set its own.
- `setErrorHandler` is the only status-code mapper. `ServiceError` → its code/status;
  `ZodError` → 400 `invalid_request`; `HerdrCommandError` → 409 for
  `agent_blocked|agent_not_ready|pane_gone|blocked`, else 502; foreign 4xx → its status with
  `invalid_request`; everything else → 500 `internal_error` (logged, generic message).
- Every body is zod-validated. Global `bodyLimit` is 256 KiB; the prompt route overrides it
  to `PROMPT_BODY_LIMIT_BYTES` for attachments.
- `GET /api/events` hijacks the reply, writes `: connected` and a `ready` frame, polls
  `service.liveRevision()` every 2s, and forwards watcher hits as
  `transcript-changed {path}`. It removes its listeners on socket close.

### `herdr.ts` — Herdr Core boundary

- `HerdrClient.run(args)` spawns `herdrBin` with `shell:false`, `--json`, a 15s default
  timeout, and settles once. Failure precedence: a parsed `error` object rejects even on
  exit 0; then a non-zero exit rejects with the last stderr line; then `unwrap` (`.result`
  if present); then optionally plain stdout.
- `snapshot()` runs `ls --json` and then `get <address> --json` per **live terminal whose
  agent is exactly `pi`**, normalizing Core wire shapes into `HerdrAgent`
  (`pane_id = terminal_id = address`, `agent_status = status.state ?? 'unknown'`,
  `revision = turn`, synthetic workspace id `core`).
- `toAgent` resolves Pi identity in this order: `pi.session` label → `pi.session.id`
  label resolved through `PiSessionStore.sessionPathForId` → `/proc` BFS from the
  foreground pid (`PI_SESSION_FILE`, then `PI_INTERCOM_SESSION_ID`, depth-capped). Two
  matching paths or ids ⇒ identity left undefined ⇒ `mapping: 'ambiguous'` / `'unmapped'`.
- Lifecycle argv: `startSession` runs `run --bg --outlive-parent --no-notify --name …`
  with `--cwd …`, `--label hurrdurr=true`, `--label hurrdurr.name=…`, optional
  `pi.session=…`/`pi.session.id=…`, `--json`, then the Pi command with optional
  `--session-id` and Pi args; it then runs `wait <pane> --timeout 60` and `get`. Failures
  best-effort `kill` the new pane and rethrow. Mutations use `send`, `keys`, `interrupt`,
  `kill`, `label`.

### `pi-sessions.ts` — transcript projection

- `listHistory()` walks `piSessionsDir` subdirectories, delegates file parsing to Pi's
  `SessionManager.listAll`, and maps to `SessionSummary` with `id = history:<b64url(path)>`.
  Cache TTL 1s plus in-flight dedupe; the watcher calls `invalidateHistory()`.
- `read(path, summary)` reads JSONL line-by-line (a malformed **last** line is tolerated
  because Pi is mid-append; mid-file corruption throws), then `activeBranch()` walks
  `parentId` from the last entry, then `projectTranscript()` emits `TranscriptItem[]`:
  assistant `toolCall` blocks become `ToolItem`s that later `toolResult` messages patch by
  `callId`; bash components become `BashItem`s; thinking blocks become `thinking` display
  blocks (redacted/blank ones are dropped); system messages and most hidden custom messages
  are dropped (subagent notifications are kept).
- Stats: `addUsage` sums components (falling back to legacy `totalTokens`), cost from
  `cost.total`; `projectContextUsage` estimates tokens and a percentage after the most
  recent compaction. `attachSubagentActivity` then adds the uncounted async remainder:
  each referenced run's status `totalCost` (top-level, else settled steps), skipping runs
  already reported on a parent tool result (foreground results, `bg_wait` completions)
  and workflow parents counted through their children.
- Path authorization: `validatePath` requires `.jsonl`, containment under the session
  root before and after `realpath`, and a regular file. `isSessionFile` is the boolean form.
- `remove()` validates the path, unlinks the authoritative JSONL, recursively deletes the
  sibling `<session-basename>/` artifacts directory without following a symlink, and drops
  both the assembled and per-directory history caches.
- `read()` on `ENOENT` returns an empty detail rather than throwing (file rotated).

### `subagent-run-state.ts` — detached subagent activity

- `SubagentRunStore(root, sessionsRoot)` is the only reader of pi-subagents' temp artifacts
  and completed worker output files. `activity(runIds)` projects up to 10
  transcript-referenced run ids into `SubagentActivity`; `activeRunIds()` lists regular
  `.active-runs/<runId>` markers; `activeCounts()` maps leaf live runs to resolved parent
  session paths or bare session ids from `status.json.sessionId`; `fingerprint(runIds)` returns a
  sorted `runId:mtimeMs:size` signature for `liveRevision()` covering every active run,
  without the 10-run display cap. Counting reconciles every marker with its projected
  `status.json` state: only `queued`, `running`, `paused`, and `attention` runs are live, a
  marker whose run is terminal or `unknown` is dropped as stale, and a marker whose artifact
  is unavailable is never counted because liveness is unprovable. pi-subagents writes a
  marker for a workflow parent run and for each child run it launches (children carry
  `parentWorkflowRunId`), so a live run named as another live run's parent workflow is
  folded into that family and only the leaf live runs are counted: one workflow running one
  child counts 1, N concurrent children count N, and a live child still counts after its
  parent marker is released.
- Run ids must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` and are not `tool-calls`.
  Ids that fail this check are ignored before projection and never appear in a response.
  `status.json` is read only after lexical containment and `realpath` containment inside
  the canonical root; it must be a regular file ≤512 KiB. Missing, malformed, or oversized
  artifacts project to `state: 'unknown'`, `observed: 'unavailable'` instead of throwing.
- Projection is bounded (10 runs, 50 steps, 100 nested nodes, 200-character strings) and
  whitelists metadata only: `cwd`, `sessionFile` (except the documented live-prompt read
  below), `transcriptPath`, `asyncDir`, and `sessionRoot` are never returned. Unknown
  fields are ignored and unknown state values map to `unknown`.
- Completed steps/runs project pi-subagents' `structuredOutput` (serialized, bounded to
  64 KiB) as their final machine-readable result. Workflow parent `status.json` steps do
  not embed child structured outputs, so `structuredOutputs(runIds)` reads each child's own
  cached run artifact and returns a `SubagentActivity.structuredOutputs` map keyed by run
  id. The panel prefers this result over text artifacts when present, so later agents'
  reviewer verdicts and findings are shown instead of an intermediate progress sentence.
- `artifacts(runIds, sessionPath)` attaches completed workers' `_output.md` contents as
  `SubagentActivity.artifacts` keyed by run id, never their paths. The session file must
  canonicalize inside `config.piSessionsDir`, and `<session-dir>/subagent-artifacts` plus
  every matched `${runId}_*_output.md` file must stay inside the canonical sessions root.
  Reads are bounded to 32 files, 64 KiB per file, and 256 KiB per response; oversized files
  return a `truncated` flag.
- `prompts(runIds, sessionPath)` attaches delegated prompts for live steps as
  `SubagentActivity.prompts` keyed by the step's child run id, falling back to the owning
  run id. A live step (`queued`, `running`, `paused`, `attention`) uses its persisted
  `steps[].description` when it is not pi-subagents' `[prompt redacted]` placeholder (that
  real description is also projected as `SubagentStepActivity.prompt`), and otherwise
  extracts the first `role: 'user'` message's text blocks from the child session file named
  by `steps[].sessionFile`. This is the single documented exception to the path-bearing-field
  rule: the child session path is read only for that bounded extraction, never returned or
  logged, and nothing beyond the first user message leaves the server. The file must be
  absolute, lexically inside the session-owned `<session-basename>/` directory derived from
  the validated parent session path, canonicalize inside that directory and
  `config.piSessionsDir`, and be a regular file; only the first 64 KiB are read and the
  prompt is bounded to 16 KiB. Prompts are live-only data, so the caps favor the newest
  references: only the newest 64 referenced run ids are loaded (`selectRunIds`' newest-first
  policy), at most 64 distinct child session files are read (newest run and step first), and
  one response returns at most 256 KiB of prompt text. Extracted prompts and ENOENT misses
  are cached by session-file `stat` signature in a bounded LRU (`MAX_CACHE_ENTRIES`).
  Terminal and `unknown` steps are skipped before any file access. A queued
  scripted-workflow child that has not written a session file yet has no readable prompt and
  shows its label and agent until the file appears.
- `transcriptRunIds(items)` collects `details.asyncId`/`runId` from `subagent` tool
  results and `details.runs[].runId`/`workflowRunId` plus
  `details.workflowChildren.children[].runId` from `subagent-notify` custom messages,
  ignoring `details.asyncDir`. `transcriptArtifactRunIds(items)` additionally collects
  nested child run ids (for example `runs[].childRuns[]` and `runs[].childOutputs[]`) for
  artifact lookup only, leaving activity's capped id selection unchanged.

### `session-service.ts` — orchestration and guards

`SessionService` is the only caller of the Herdr adapter for product operations and the
only place mutation policy lives.

- `bootstrap()` aggregates projects, live sessions, and history in parallel, drops history
  rows that match a live path or session id, and decorates rows with `repositoryName` from
  workspace metadata and, for live rows, `asyncRuns: { active }` when the `.active-runs`
  index maps detached runs to that session path or Pi id.
- `liveRevision()` appends a per-snapshot async fingerprint of active run `status.json`
  files to `[paneId, status, turn, path]`, so rewriting run state moves the SSE revision.
  `liveDetail()` and `historyDetail()` attach `subagentActivity`, bounded output artifact
  contents, and live step prompts when transcript items reference async run ids; history
  uses the same reader, so cleaned-up run-state artifacts report `observed: 'unavailable'`
  rather than leaving a stale running row, while retained output artifacts still show their
  contents and prompts degrade to absent.
- `liveSessions()` builds `SessionSummary[]` from the snapshot plus history: `mapping`
  (`mapped|ambiguous|unmapped`), a `cwd` fallback chain, and name priority
  `hurrdurr.rename`, then history name, Core name, title, workspace label, `basename(cwd)`,
  then `paneId`.
- `resolveTarget(paneId, expectedPath)` is the mutation gate: fresh snapshot → Pi agents →
  prefer the pane reporting `expectedPath` (tolerates pane recreation) → assert at most one
  match (`ambiguous_session`), exactly one path match (`session_changed`), existence
  (`agent_not_found`).
- `serializeSessionMutation(key)` chains mutations per canonical session path so two
  concurrent resumes cannot both observe "not live" and start duplicate panes.
- Guards: prompts only in `idle|done|error` and reject leading `/` or `!`/`!!`; rename
  rejected in `blocked|unknown` (typing `/name` into an approval dialog would select an
  option); model/effort changes use the same `idle|done|error` gate because `/model` and
  `/thinking` are also typed into the editor; approval keys only when `blocked` or
  unmapped and only from a small allowlist; stop/close unconditional; close, workspace
  archive, and session delete require `confirm: true` in the body.
- `projectCommands()` validates the project boundary with `validateProject()` and asks
  `PiCommandCatalog` for that canonical project path without contacting Herdr Core, so the
  New Session dialog can offer slash-command autofill before a pane exists.
- `commands()` asks `PiCommandCatalog` for the session cwd; `runCommand()` is the only
  raw-command entry point. It re-resolves the live agent, re-checks the catalog and idle
  gate, validates arguments/confirmation through the shared `validateCommand()` helper
  (also used by `create()` against the project cwd), maps `/name` to `rename()`, `/model`
  and `/thinking` to `changeModel()`, sends templates/skills through the prompt path, and
  serializes `/compact`/`/reload` through `fire()` with a background delivery.
- `changeModel()` re-reads live state, requires at least one of `model`/`thinkingLevel`,
  verifies the model against `PiModelCatalog` as an exact `provider/id`, then types
  `/model <provider/id>` followed by `/thinking <level>`. The catalog check matters: Pi
  opens its own interactive picker for anything but an exact match, and the PWA cannot
  drive that picker. The model is typed first so Pi clamps the requested effort against
  the new model's capabilities rather than the old one's.
- Slash-command delivery is backgrounded: `send` waits out a ~5 s settle timeout for any
  command that does not start a turn, so blocking on it made each change cost ~10 s. The
  API answers after validation; `serializeSessionMutation(paneId)` keeps consecutive
  changes ordered, and the JSONL watcher carries `model_change`/`thinking_level_change`
  back to open clients. A delivery failure is logged, never misreported.
- `create()` = reject requests with both `initialPrompt` and `initialCommand`, guard
  command-shaped `initialPrompt` text, validate the project boundary, pre-validate
  `initialCommand` against the project cwd (policy, confirmation, arguments, session name,
  thinking level, exact model catalog) → `workspaces.create` → `startSession` (optional
  `--name`, `--model`) → execute `initialCommand` through `runCommand()` or the plain
  prompt through `prompt()` after re-reading settled live state. Any start failure rolls
  the workspace back; any post-start validation or awaited prompt/rename failure closes
  only the just-started pane and rolls back the workspace, attempting close and rollback
  independently and surfacing `workspace_cleanup_failed` only when cleanup itself fails.
  Background command delivery is returned internally so the API route logs failures after
  its 201 response, leaving the created session open for retry. `resume()` = canonical path → serialized →
  reject if any pane already reports the path or id → `workspaces.activate` →
  `startSession` with `--session <path>`.
  `deleteSession()` = canonical path → serialized → reject if any pane reports the
  path or id → remove the managed workspace when one exists → `store.remove()` the
  conversation, so the session stops appearing anywhere.
  `cleanupSessions(paths, discard)` accepts 1..`MAX_SESSION_CLEANUP` submitted paths,
  validates every path with `validatePath()` before any mutation (outside-root or
  non-`.jsonl` entries throw `invalid_session_path`; missing files become skipped
  `session_not_found`), dedupes by canonical path, then runs `deleteSession()`
  sequentially. Expected `ServiceError` refusals (live, dirty, missing worktree,
  unmerged commits) are reported per path as `{path, code, message}` skips so later
  sessions still process; `deleted` lists the caller's submitted paths.

### `session-workspaces.ts` + `git.ts` + `git-diff.ts` — session Git

- Key = `sha256(sessionId).slice(0,24)`; worktree `stateDir/worktrees/<key>`, branch
  `hurrdurr/session-<key>`, metadata `stateDir/workspaces/<key>.json`.
- Metadata (`SessionWorkspace`) records `projectPath`, `repositoryRoot`, `relativeCwd`,
  `worktreePath`, `branch`, `baseTree`, optional `baseCommit`, `createdAt`, `archivedAt`.
  `parse()` rejects any path/branch that does not match the derived values
  (`workspace_invalid`); saves are temp-file + rename, mode 0600.
- `create` requires a clean repository (ignored files excluded) and refuses staged,
  unstaged, or untracked changes; `archive` refuses the same changes but treats ignored
  files as a separate confirmation (`workspace_ignored_files` → retry with
  `discardIgnored: true`); `remove`/`rollback` tolerate ignored files.
- `baseTree` is the source checkout HEAD tree at creation, or `EMPTY_TREE` when the repo
  has no commits. Session diffs are `git diff <baseTree>` inside the worktree, plus
  `git diff --no-index /dev/null <file>` for untracked files, capped at 1 MiB and 200
  untracked files. Archived sessions diff committed branch trees only, which is safe
  precisely because archive refuses uncommitted and untracked work.
- Delete refuses a branch with own commits unless `merge-base --is-ancestor` proves they
  are in the source checkout's HEAD, or the client retries with `discard: true`.
- `runGit` is the only git spawn: `git -C cwd …`, `shell:false`, `GIT_OPTIONAL_LOCKS=0`,
  `GIT_TERMINAL_PROMPT=0`, 10s timeout, 1 MiB stdout cap. On overflow it kills the child
  and resolves `{truncated:true}` with partial output.

## Request and data flows

1. **Bootstrap** — `GET /api/bootstrap` → `SessionService.bootstrap()` →
   `projects()` + `liveSessions()` (`HerdrClient.snapshot()` +
   `PiSessionStore.listHistory()` + `SubagentRunStore.activeCounts()`) →
   filtered/deduplicated `BootstrapData`; live rows carry `asyncRuns.active` while detached
   work runs.
2. **Open a session** — client `api.liveDetail` (with `?expectedPath=`) or
   `api.historyDetail` → `resolveTarget`/`validatePath` → `PiSessionStore.read` →
   `projectTranscript` + stats/context; when items reference async run ids,
   `attachSubagentActivity` appends read-only `subagentActivity` and folds uncounted
   async `totalCost` into stats → `SessionDetail`.
3. **Live mutation** (prompt, rename, stop, keys, close) — route → `SessionService`
   method → `resolveTarget` (fresh snapshot) → state assertion → `HerdrClient` call →
   client `refreshAll()`.
4. **Prompt with attachments** — `PromptAttachmentStore.stage` decodes base64 into
   `stateDir/attachments/prompt-*` (0700 dir / 0600 files) → re-resolve target →
   `formatPromptWithAttachments` appends the absolute paths → `herdr.prompt` → discard on
   any failure. Staged files are intentionally **not** deleted on success: Pi's `read`
   tool needs them. Nothing garbage-collects them.
5. **Create repository** — validate the name → resolve the authenticated `gh` owner →
   create the directory beneath `PROJECTS_ROOT` → `git init -b main` + starter README
   commit → `gh repo create <owner>/<name> --private|--public` → SSH `origin` remote →
   `git push --set-upstream origin main`. Any failure removes the local directory and
   best-effort deletes a just-created remote.
6. **Create session** — reject dual initial fields and guard command-shaped
   `initialPrompt` → validate project (immediate child of `PROJECTS_ROOT`, inside a Git
   repo) → pre-validate structured `initialCommand` against the project → worktree/branch/
   baseline → `startSession` with a fresh Pi session id → execute `initialCommand` through
   `runCommand()` or the plain prompt through `prompt()` after re-reading settled live
   state; post-start validation or delivery failure closes the started pane and rolls back
   the workspace. **Resume** — `validatePath` → `workspaces.activate` (recreate worktree
   from the retained branch if archived) → `startSession --session <path>`.
7. **Live updates** — `SessionFileWatcher` (chokidar, `.jsonl`, depth 2, 100ms debounce,
   `awaitWriteFinish`) → `invalidateHistory()` and SSE `transcript-changed`; SSE also polls
   `liveRevision()` every 2s and emits `sessions-changed` when
   `[paneId, status, turn, path, asyncFingerprint]` changes. The async fingerprint is a
   sorted `runId:mtimeMs:size` list of active runs, so a rewritten `status.json` refreshes
   clients even though run artifacts live outside the watched session root. The first poll
   never emits, so the page re-reads state itself when the stream opens or the page
   becomes visible again.
8. **Session diff** — `liveDiff` requires the workspace worktree to be the pane's cwd
   (realpath compare), then `readSessionDiff`; `historyDiff` uses the archived branch tree.
9. **Host file fetch** — Markdown link → `resolveFileLink` → `GET /api/files?path=&cwd=` →
   `LocalFileService.read`: `realpath` containment in `fileRoots`, reject `.git` path
   segments, `stat` → `O_NONBLOCK` open → `fstat` (FIFO-safe, TOCTOU-resistant),
   regular file only, 25 MiB cap, content-type/disposition/CSP `sandbox`.
10. **New Session commands** — selecting a project calls `api.projectCommands(cwd)`
    (`GET /api/projects/commands?path=`) and resets on change, ignoring stale responses.
    Typing `/` opens the shared `CommandPalette`/`useCommandPalette` pair with the same
    filtering, completion, badges, and detail hints as the session composer; Escape is consumed
    by the palette before the dialog's window handler. Plain text submits `initialPrompt`, while
    a catalog command submits structured `initialCommand`; confirm-policy commands open
    `ConfirmDialog` and only then submit `confirm: true`. The server re-validates and executes
    the command after session startup.

## HTTP API

| Method | Path                                               | Service call                                                                      |
| ------ | -------------------------------------------------- | --------------------------------------------------------------------------------- |
| GET    | `/api/health`                                      | inline `{ok:true}`                                                                |
| GET    | `/api/bootstrap`                                   | `service.bootstrap()`                                                             |
| POST   | `/api/projects`                                    | `repositories.create()` (201; validates name, `visibility`)                       |
| GET    | `/api/projects/commands?path`                      | `service.projectCommands()` (read-only project command catalog)                   |
| GET    | `/api/push/key`                                    | inline `{publicKey}`                                                              |
| POST   | `/api/push/subscriptions`                          | `push.addSubscription()` (idempotent per endpoint)                                |
| DELETE | `/api/push/subscriptions`                          | `push.removeSubscription()`                                                       |
| POST   | `/api/push/test`                                   | `push.send(testNotice())`; 409 with no subscribers                                |
| GET    | `/api/push/events`                                 | `pushEvents.recent()` (device milestones, newest first)                           |
| POST   | `/api/push/events`                                 | `pushEvents.record()` (device milestone report)                                   |
| GET    | `/api/files?path&cwd`                              | `files.read()`                                                                    |
| GET    | `/api/images/:imageId`                             | `images.read()`; immutable caching                                                |
| GET    | `/api/models`                                      | `models.list()` (never fails)                                                     |
| GET    | `/api/settings`                                    | `{defaults, info}`: editable defaults + redacted settings/subagents view          |
| PUT    | `/api/settings`                                    | `{defaults, info}`: updates defaults and `subagents` (catalog-validated)          |
| GET    | `/api/sessions/live/:paneId?expectedPath`          | `service.liveDetail()`                                                            |
| GET    | `/api/sessions/live/:paneId/commands?expectedPath` | `service.commands()` (curated policy + Pi-resolved resources)                     |
| GET    | `/api/sessions/history?path`                       | `service.historyDetail()`                                                         |
| GET    | `/api/sessions/live/:paneId/diff?expectedPath`     | `service.liveDiff()`                                                              |
| GET    | `/api/sessions/history/diff?path`                  | `service.historyDiff()`                                                           |
| POST   | `/api/sessions/history/workspace/archive`          | `service.archiveWorkspace()`                                                      |
| POST   | `/api/sessions/history/delete`                     | `service.deleteSession()`                                                         |
| POST   | `/api/sessions/history/cleanup`                    | `service.cleanupSessions()` (`paths` 1..200, `confirm: true`, optional `discard`) |
| POST   | `/api/sessions`                                    | `service.create()` (201; guarded `initialPrompt`/structured `initialCommand`)     |
| POST   | `/api/sessions/resume`                             | `service.resume()` (201)                                                          |
| POST   | `/api/sessions/live/:paneId/prompt`                | `service.prompt()` (rejects `/` and `!` prompts)                                  |
| POST   | `/api/sessions/live/:paneId/command`               | `service.runCommand()` (structured, validated policy)                             |
| POST   | `/api/sessions/live/:paneId/name`                  | `service.rename()`                                                                |
| POST   | `/api/sessions/live/:paneId/model`                 | `service.changeModel()`                                                           |
| POST   | `/api/sessions/live/:paneId/stop`                  | `service.stop()`                                                                  |
| POST   | `/api/sessions/live/:paneId/keys`                  | `service.approvalKeys()`                                                          |
| POST   | `/api/sessions/live/:paneId/close`                 | `service.close()`                                                                 |
| GET    | `/api/events`                                      | SSE: `ready`, `sessions-changed`, `transcript-changed`                            |

Error envelope is always `{error:{code,message}}`. Every mutating live request carries
`expectedPath` so a recycled pane cannot be acted on by mistake.

## Client map

| File                         | Role                                                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `main.tsx`                   | Mount `<App/>`; register the service worker in production builds only.                                                        |
| `App.tsx`                    | All routing/selection state, bootstrap, SSE subscription, drafts, errors.                                                     |
| `api.ts`                     | Typed fetch wrappers, `ApiError`, connection classification, `subscribe()`.                                                   |
| `NewSessionDialog.tsx`       | Project/model selection, inline repository creation, and shared slash-command autofill for the initial prompt.                |
| `SessionHome.tsx`            | Live/history list, tabs, search, status badges, background-work chip, history cleanup trigger, resume/archive/delete actions. |
| `CleanupSessionsDialog.tsx`  | History bulk cleanup selection (30-day default), outcome/skipped reporting, and unmerged discard retry.                       |
| `SessionView.tsx`            | Session header, stats/context meter, approval panel, transcript/changes tabs, background-work status, scroll jumps.           |
| `ModelPicker.tsx`            | Shared fuzzy model combobox + effort select for new and running sessions.                                                     |
| `SettingsDialog.tsx`         | Top-level Settings dialog: editable Pi default model/effort + subagent settings, with read-only other global settings.        |
| `SubagentSettingsEditor.tsx` | Editable subagent defaults and per-agent model/provider/thinking overrides; submits a minimal diff patch.                     |
| `SettingsEntries.tsx`        | Shared read-only settings entry rendering and `[redacted]` filtering for Pi settings and extras.                              |
| `PiSettingsDetails.tsx`      | Read-only rendering of other projected global Pi settings (the editable subagents block is excluded).                         |
| `model-search.ts`            | Token/subsequence ranking for the model combobox.                                                                             |
| `ChangeModelDialog.tsx`      | Live-session model/effort change form, submitted through the API.                                                             |
| `PromptComposer.tsx`         | Draft, attachments, shared slash palette/tooltips, paste, Enter-to-send, stop.                                                |
| `CommandPalette.tsx`         | Shared slash-command list, loading/empty/error states, policy badges, and typed-command hints.                                |
| `useCommandPalette.ts`       | Shared palette filtering, completion, keyboard navigation, and Escape dismissal for prompt textareas.                         |
| `command-draft.ts`           | Slash-command draft parsing, catalog filtering, completion text, and command presentation helpers.                            |
| `Transcript.tsx`             | Item dispatch and message cards; drops items owned by pinned panels.                                                          |
| `ToolCall.tsx`               | Tool card classification, collapse rules, diff/JSON/image result bodies.                                                      |
| `Markdown.tsx`               | react-markdown with safe `a`/`img` overrides and file-link resolution.                                                        |
| `TaskPanel.tsx`              | Replays task tools into pinned task progress.                                                                                 |
| `SubagentPanel.tsx`          | Replays subagent launches/notifications into pinned run/child progress, merged with authoritative detached run state.         |
| `SubagentStatusIcon.tsx`     | Shared status glyph and label for run, step, and control-tool outcomes.                                                       |
| `SubagentActionCard.tsx`     | Card for subagent control tool calls (spawn/steer/validate...).                                                               |
| `SessionDiffView.tsx`        | Fetches session diff, renders one collapsed-by-default disclosure per changed file, archive/delete session actions.           |
| `diff-files.ts`              | Splits a unified patch into per-file entries, decodes git-quoted paths, and counts per-file additions and deletions.          |
| `workspace-actions.ts`       | Shared archive/delete confirmation flows, including ignored-file and unmerged retries.                                        |
| `notifications.ts`           | Page-side delivery for a forwarded push, notice payload validation.                                                           |
| `push.ts`                    | VAPID key decoding, subscription create/reuse/remove.                                                                         |
| `useNotifications.ts`        | Permission, enable/disable, subscription registration, forwarded notices.                                                     |
| `NotificationToggle.tsx`     | Bell and transient status for blocked or failed subscriptions.                                                                |
| `public/sw.js`               | Shell precache, navigation fallback, `push` display, notification click routing.                                              |
| `styles.css`                 | Rosé Pine Dawn (light) and ef-dream (dark) tokens, responsive layout, 1200px breakpoint.                                      |

### Client state and update flow

1. Mount → `api.bootstrap()` → restore `?session=` (or strip it) → `openSession`.
2. `openSession` pushes history, clears `detail`, fetches detail, and applies the result
   only if the selection is still current.
3. One `EventSource`: `sessions-changed` → `refreshAll()`; `transcript-changed` →
   `refreshDetail(current)` when the path matches; bootstrap refresh on every event. While
   the selected live session has `asyncRuns.active > 0`, each refresh also re-reads the
   detail so step-level run state updates even without a transcript change. Every
   stream open (including a reconnect), every return to a visible page, bfcache `pageshow`,
   and network recovery also refresh: the server's first poll after a connection only
   re-baselines, so a suspended mobile page would otherwise keep the state it froze with.
   Those resume refreshes retry while the page is visible because a waking phone often
   becomes visible before Tailscale reconnects. A watchdog re-reads state whenever the copy
   on screen has gone unconfirmed for `TRUSTED_STATE_AGE_MS`, which covers a resume that
   reports no `visibilitychange` at all.
   A reveal never presents what it froze with: state older than `TRUSTED_STATE_AGE_MS`, or
   any reveal whose read fails, is replaced by a loader until a read confirms which sessions
   still exist. Old sessions are the one thing a phone must never be shown as current.
4. `refreshBootstrap` reconciles the selection against fresh data. The selected session is
   followed by pane ID, then by session ID or JSONL path, so a live session that ended
   while the page was asleep moves to History (with its Resume action) instead of keeping
   a dead pane and stale status. If neither list contains it, the selection and the
   `?session=` parameter are dropped so the fresh list is visible. Bootstrap stamps
   `serverTime` before reading state; replies that started earlier are discarded so a slow
   stale read cannot clobber a newer one or clear a just-created selection.
5. `popstate` re-reads the URL. `key={selected.id}` remounts `SessionView`, which seeds its
   draft from a `Map` held in a ref so drafts survive session switches.
6. A dropped stream raises the "not connected" notice only after 5s down; a fetch rejection
   maps to `server_unreachable` (or `device_offline` when `navigator.onLine === false`) and
   bypasses the generic error toast.
7. Mutations call `api.*`, then `refreshAll()`. Close returns to the list; archive/delete
   refresh the detail. The History list archives through the same
   `archiveWorkspaceWithConfirm` helper as the diff view, so both paths share the
   ignored-file confirmation. Delete uses `deleteSessionWithConfirm` in both places and
   removes the conversation, so a successful delete drops the row from History entirely.
   The History tab's **Clean up** button opens `CleanupSessionsDialog`; confirming calls
   `api.cleanupSessions(paths, discard)` and then `refreshAll()`, so the list/count update
   and a selected session that was deleted is cleared. The dialog keeps per-session skipped
   results visible and retries unmerged skips with `discard: true` only after a second
   explicit confirmation. Cleanup is user-initiated; no timer deletes sessions.

### Rendering pipeline

`SessionDetail.items` → `Transcript`:

- `message` → `MessageCard` (no role caption for chat turns; compaction, branch summary,
  and custom messages keep their caption). User messages go through `UserContent` (fenced
  code, attached-file footer, skill blocks). Assistant messages split into muted
  `.message-thinking` reasoning segments and a left-aligned `.assistant-content` bubble
  that mirrors the user bubble. Tool cards share the assistant response column via the
  `.transcript` `--assistant-inset` variable.
- `tool` → `SubagentActionCard` when it is a subagent control call, else `StandardToolCard`
  (`presentTool` derives kind/action/target; bash/read/search/fetch/generic are collapsible
  with a caret disclosure; images force expansion; diffs and JSON use
  `DiffPatch`/`JsonBlock`).
- `bash` → `BashCard`.
- Items consumed by `TaskPanel` (`isDedicatedTaskTool`) or `SubagentPanel`
  (`isDedicatedSubagentItem`) are filtered out — but only when successful, so failed
  dedicated tools still render as visible cards. Both panels collapse from their heading;
  queued or running subagent rows expand to show the full delegated prompt. A subagent
  launch projects its child rows from every pi-subagents 0.90.0 launch shape: the legacy
  named `parallel` workflow (`args.args.tasks`), the structured `tasks` fan-out (children
  keyed `task-1`, `task-2`, …) and `chain` (sequential steps keyed `step-1`, `step-2`, …
  with nested `parallel` items keyed `step-1-1`, `step-1-2`, …). Each child carries its
  own prompt with the `{task}` template placeholder expanded from the call's original
  request, while `{previous}` stays visible until runtime knows the earlier output. A live
  row expands only to its prompt, preferring the row's own prompt from launch arguments or
  run-state activity over the shared parent request; a final result (structured output,
  retained output artifact, or notice report) is rendered only for terminal or `unknown`
  rows, so a grouped notice mentioning a still-running run cannot give that row a result.
- Markdown never enables raw HTML. Safety comes from the `a`/`img` component overrides that
  call `resolveFileLink`; unresolved links degrade to a path chip.
- Every rendered anchor uses `target="_blank"` with `rel="noopener noreferrer"`, including
  in-page `#fragment` links, so following a link never unloads the app's live transcript view.
- `MessageCard` marks each article with `data-role`, and answer bubbles use
  `.assistant-content` (thinking stays in `.message-thinking`, tool cards are separate
  items). `SessionView` renders a right-gutter `.scroll-nav` rail with three groups:
  **Input** previous/next, **Agent** previous/next, and **Bottom** (bottom of the chat).
  Input targets user messages and Agent targets `.assistant-content` answer bubbles
  (never thinking or tool cards). Each direction scans live rects: Previous picks the last
  candidate more than 8px above the scroller top, while Next picks the first candidate more
  than 16px below it so a target parked one 8px tolerance below the top (including
  sub-pixel scroll rounding) is skipped by both directions. A direction also requires the
  jump to actually change `scrollTop`, so a clamped last target makes Next retire instead
  of repeating a no-op jump. Input and Agent jumps never resume bottom-following, and both
  directions stay available at the bottom when their target exists; Bottom enables only
  once the reader is 100px or more from the end and resumes bottom-following. No measure is
  cached by index, so live appends and refreshes cannot desynchronise them. Tabs are solid
  hue-keyed actions: the gold accent (`--accent`, matching the user input bubble) for the
  Input and Agent pairs, iris for Bottom, each with ink text and the shared 2px hard
  bottom edge; unavailable tabs switch to a muted outlined surface, are disabled, and
  carry a no-further-option title. Label contrast measures 4.96:1 / 5.88:1 in Rosé Pine
  Dawn and 6.69:1 / 8.69:1 (accent / iris-fill labels) in ef-dream.

## Shared contracts and limits

- `SessionSummary` (`id`, `kind`, optional `sessionId`, `path`, `paneId`, `status`,
  `mapping`, `asyncRuns`, `workspace`), `SessionDetail` (`summary`, `items`, `stats`,
  optional `approval`, `subagentActivity`), `TranscriptItem` (message, tool, and bash
  items), `SessionStats` / `UsageTotals` / `ContextUsage`, `PromptAttachment`,
  `SessionDiff` / `SessionWorkspaceInfo`, `SubagentActivity` / `SubagentRunActivity` /
  `SubagentStepActivity` with the shared `SubagentActivityState` vocabulary, `ServerEvent`.
- Attachments: 5 files, 10 MiB each, 20 MiB combined, base64 only, no multipart.
  `PROMPT_BODY_LIMIT_BYTES` is derived in `src/shared/attachments.ts`; keep the server
  schema, the composer, and tests aligned.
- File links: `MAX_FILE_PATH_LENGTH = 4096`, endpoint `/api/files`; http(s)/mailto/etc.
  stay external, `data:image/*` is inline, `file:` and absolute paths become endpoint
  links, anything else becomes an unresolvable chip.
- Attachment lifecycle: staged outside worktrees, never deleted after success, never
  copied into the repository.

## Disk layout

```
~/.pi/agent/
  sessions/<project-slug>/*.jsonl     # Pi sessions; authoritative transcripts (deletable)
  sessions/<project-slug>/<basename>/ # per-session subagent artifacts (deleted with the JSONL)
  models.json                         # model catalog + context windows
  settings.json                       # Pi global settings; Hurrdurr edits default model/effort and subagents
  bin/pi                              # Pi binary used for the catalog
<TMPDIR>/pi-subagents-uid-<uid>/async-subagent-runs/  # or HURRDURR_SUBAGENT_RUNS_ROOT / PI_SUBAGENTS_TEMP_ROOT
  <runId>/status.json                 # pi-subagents detached run state (read-only evidence)
  .active-runs/<runId>                # active-run markers pi-subagents creates and releases
$HURRDURR_STATE_DIR/                  # default ~/.local/state/hurrdurr
  workspaces/<key>.json               # SessionWorkspace metadata (0600)
  worktrees/<key>/                    # git worktree on hurrdurr/session-<key>
  attachments/prompt-*/…              # staged prompt attachments (not GC'd)
  images/<sha256-base64url>           # transcript images extracted from Pi JSONL
  push/state.json                     # VAPID keys + subscription endpoints (0600)
dist/client/                          # Vite build output served in production
```

## Invariants

- Herdr, git, and gh are only ever spawned with argument arrays and `shell:false`;
  `gh` runs with `GH_PROMPT_DISABLED=1` and `GIT_TERMINAL_PROMPT=0`.
- Re-read live Core state before every mutation; never trust a cached pane.
- Never guess a session's JSONL path from cwd, title, or timestamps — only
  `pi.session`, `PI_SESSION_FILE`, or a unique intercom id resolved against Pi's header.
- Prompt only in `idle|done|error`; stop = `interrupt`; close = `kill` + confirmation.
  Detached subagent work does not change this gate.
- New sessions only in immediate children of `PROJECTS_ROOT`; historical paths must
  canonicalize beneath Pi's session root.
- `/api/*` is `no-store`; `/api/` must never reach Cache Storage; the service worker caches
  only the shell and static assets, and a navigation launch bypasses the HTTP cache.
- A resumed page renders no state it has not confirmed since it was revealed: the session
  list and its statuses are hidden behind a loader until a read lands.
- Reads that drive the refresh loop (`bootstrap`, session detail) are bounded by a deadline
  so a black-holed tailnet request cannot wedge the shared bootstrap read forever.
- No duplicate transcript store, no API response caching, no raw HTML in Markdown.
- Detached subagent state is read-only evidence: never trust `details.asyncDir` or any
  transcript-supplied path. Derive the root from `HURRDURR_SUBAGENT_RUNS_ROOT`,
  `PI_SUBAGENTS_TEMP_ROOT`, or the uid-scoped temp default, and enforce run-id and
  `realpath` containment inside it.
- Missing async artifacts are `unknown` / `unavailable`, never failed and never a guessed
  running state. Hurrdurr keeps no copy, so unavailable is final once retention or a
  cleared temp directory removes the artifacts.
- Detached work grants no subagent mutation controls and no child transcript mirroring;
  the service never reads or streams child JSONL except the single documented prompt
  extraction: for a live step whose run-state `description` is redacted, it reads at most
  the first 64 KiB of the child session file named by `steps[].sessionFile`, validates the
  path inside the session-owned directory and `config.piSessionsDir`, and returns only the
  bounded first user message, never the path or any other child transcript content.
- Tailnet-only: loopback bind, Tailscale Serve in front, never Funnel or a public proxy.
- The backend never restarts, updates, or kills the user's Herdr Core daemon or unrelated
  terminals.

## Gotchas

- `app.inject()` cannot observe SSE (the handler hijacks the reply). SSE tests need a real
  listener and `closeAllConnections()` before `app.close()`.
- The watcher emits `watch-error`, not `error`: emitting reserved `error` with no listener
  would crash the process.
- `liveRevision()` starts from `''` so the first poll is silent; a revision change is
  `[paneId, status, turn, path, asyncFingerprint]`, not transcript content. That applies
  to every connection, including a reconnect: a page suspended across a status change must
  refresh on `ready` / `visibilitychange`, because no event will replay the transition. A
  resume refresh can fail while the tailnet is still coming back, so it retries instead of
  leaving the frozen list on screen.
- Async run-state gotchas: `.active-runs` markers sit under
  `async-subagent-runs/.active-runs` (not the temp root itself), and `tool-calls/` aliases
  are ignored. `status.json.sessionId` is the parent session path when persisted and a
  bare session id otherwise, so active counts match both forms. `details.asyncDir` and
  `status.json.artifactsDir` are ignored (the session's sibling `subagent-artifacts`
  directory is derived and containment-checked instead), and unknown run-state fields or
  state strings degrade to ignored/`unknown`. Completed workers' `_output.md` artifacts are
  matched by `<runId>_` prefix and rendered as bounded contents in the expanded panel row (or
  replaced by `structuredOutput` when the agent produced a final structured result); their
  absolute paths are never serialized or shown as links. The one path-bearing field read
  for prompts is `steps[].sessionFile`, and only to extract the bounded first user message
  of a live child; `status.json.sessionFile` at run level is not read.
- `status.json` is rewritten when pi-subagents' activity classification changes rather
  than on a fixed heartbeat, so a long quiet tool call can leave it stale. Never judge
  liveness or failure by file age; show reported timestamps and keep missing artifacts as
  unavailable, not failed.
- `PI_SUBAGENTS_TEMP_ROOT` must be visible to both Pi and the service; systemd's temp
  directory can differ from the Pi terminal's `TMPDIR`. Use a systemd drop-in override
  when they differ (the installer does not emit these variables).
- `BootstrapData.serverTime` is stamped before the state reads, not after. Concurrent
  bootstraps can finish out of order, and the client drops replies whose start precedes
  the last applied read; stamping at completion would rank stale, slow reads as newest.
- A selected session that disappears from both live and history is intentionally dropped
  rather than kept on screen. Matching by pane ID first, then session ID/path, lets an
  ended session follow into History instead of looking active.
- Herdr `snapshot()` filters on exact `agent === 'pi'`; `isPiAgent` is only a later
  refinement, so a pane exposing just `display_agent` never reaches it.
- An empty `pi.session` label is falsy and treated as absent.
- `/api/files` deliberately overrides `no-store` with `private, max-age=60`; its CSP
  `sandbox` is the one handler-level CSP the global hook respects.
- Transcript payloads never carry image bytes: `projectTranscript` replaces every image
  block with a digest ID, and `/api/images/:id` serves the stored bytes with
  `immutable` caching. The served content type is sniffed from the bytes and limited to
  raster formats, so an SVG block in JSONL can never be served as script-bearing markup.
- API responses are compressed (`br`/`gzip`, 1 KiB threshold). `text/event-stream` is
  excluded by the plugin's default content-type filter, so the SSE stream stays unbuffered.
- History summaries are cached per session directory and revalidated with a `stat`
  fingerprint (path, mtime, size). Only a directory whose files changed is re-parsed;
  re-reading every session on each bootstrap was the dominant backend cost.
- Relative paths are valid for `/api/files` when `cwd` is supplied; the schema checks
  control characters, not absoluteness.
- `POST .../stop` accepts an empty body; `close`, workspace archive, and session delete
  require literally `confirm: true`.
- A `toolResult` without a prior `toolCall` becomes a synthetic completed tool; failed
  dedicated task/subagent tools intentionally stay in the transcript.
- Assistant items only exist when text/image content exists, or the turn ended in an error.
- Session names are applied twice: Pi `/name` (persisted) and a Core label (immediate UI).
  `hurrdurr.rename` outranks Pi's persisted name until the terminal ends.
- `herdr-core` wraps `send` text as `<hc from=…>` when the caller exports
  `HC_TERMINAL_ID`, which turns Pi slash commands into ordinary chat messages. The
  adapter strips `HC_TERMINAL_ID` and `HC_SCOPE`, so a backend started from a Herdr pane
  pastes raw text like the systemd service does.
- Model/effort changes are slash commands, so their effect appears in the transcript only
  after Pi appends `model_change` / `thinking_level_change` and the client refreshes.
- `archive` is idempotent and refuses uncommitted or untracked work; ignored files need
  the explicit `discardIgnored` retry, which is why archival works on a worktree that ran
  a build or `npm ci`. `remove` is strict about unmerged commits.
- `SessionSummary.workspace` exposes only `{ archived }`, and only for sessions with
  managed metadata, so the History list can offer archival without a diff request.
- `activate` writes unarchived metadata before checking the worktree, then restores
  archived metadata only if the later removal succeeds.
- `runGit` truncation is not an error: partial stdout + `truncated:true`, possibly a `null`
  exit code. Diff and status logic must treat truncation as "cannot prove clean".
- `PiSessionStore.summary()` outside the cache window synthesizes a minimal summary
  instead of parsing the file; do not treat its empty `cwd` as real.
- Model catalog failures degrade to `{models: []}` — the model field is free text.
- Settings writes Pi's global `settings.json` atomically and preserves unrelated keys,
  unknown subagent keys, and per-override extras. A non-catalog default model and
  model/provider values in the `subagents` update are validated against the Pi catalog
  (override models may also be `inherit`), and thinking levels against Pi's level set, so
  Pi cannot silently fall back on startup; an unavailable catalog returns 503. New
  sessions with no model override rely on Pi's own defaults, so they pick up the saved
  settings without extra CLI arguments. `GET /api/settings` returns `{ defaults, info }`, where `info` is a
  read-only projection of top-level global keys plus a typed `subagents` section; it is
  global-settings-only (project `.pi/settings.json` overrides are not resolved or shown),
  and every credential-looking key (`apiKey`, `secret`, `token`, `password`, `credential`,
  `authorization`, `cookie`, `privateKey`) and every `!`-prefixed command value is redacted
  to `[redacted]` recursively before leaving the backend. `PUT /api/settings` accepts
  `defaultModel`, `defaultThinkingLevel`, and an optional `subagents` patch with tri-state
  fields (omitted keeps, `null` deletes, explicit value replaces; per-override
  `remove: true` deletes the override) applied to the raw parsed file so hidden/redacted
  values are never overwritten. It responds with the full `{ defaults, info }`
  `PiSettingsResponse`, which stays backward compatible with old clients reading
  `defaults` and safe for new clients against a stale backend that omits `info`.
- Client acceptance of a new server response shape is explicit (`isSessionDiff`); stale
  service workers/backends surface as `incompatible_diff_response`.
- `projectTasks` is memoized on `items`; `projectSubagents` is memoized on `items` and
  `activity`, so a changed `subagentActivity` re-projects the panel.
- Desktop layout exists in two places: `App.tsx` (`min-width: 1200px` media query) and
  `styles.css`. Change both.
- Notifications are decided and delivered by the backend (`status-monitor.ts` →
  `push-service.ts`); they fire only when both halves are done in one snapshot: the top
  level settles (`working → done|idle|blocked|error`) and no detached runs are active.
  A settlement observed while runs are active is latched (`settledWhileBusy`) and
  delivered once the count drains to zero while the top level remains settled; detached
  runs finishing while the top level is `working` never notify on their own, and a new
  top-level turn discards any latched settlement. The
  service worker shows them, so the page must never own detection: a suspended PWA runs no
  JavaScript. A focused window receives a `hurrdurr:push` message instead, and the page
  suppresses the session it is already showing.
- Push state (`$HURRDURR_STATE_DIR/push/state.json`) holds the VAPID private key and
  capability-URL subscription endpoints: never log it, never return it from an API, never
  commit it. `GET /api/push/key` exposes the public key only.
- Colours are tokens only: component rules never hard-code a hex and never reference a
  palette prefix (`--rp-*` in light, `--ef-*` in dark); they reference semantic tokens
  (`--accent`, `--danger-fill`, `--text`, `--selection`, ...), which `theme.test.ts`
  enforces. Light is Rosé Pine Dawn, whose raw roles bind the semantic tokens in `:root`:
  base = primary background and sidebars, surface = panels/inputs, overlay =
  active/hovered/elevated surfaces, subtle/muted = secondary/low-contrast text,
  highlight-med/high = selection and borders, and pine/love/gold/foam/iris =
  affirmative, destructive, warning, informational, and hint/changed semantics (also the
  syntax roles). Soft tints and hover feedback are alpha/shade mixes of raw roles over
  surface or transparent. Light mode intentionally keeps the strict Dawn palette even
  where its accent contrast is low. Dark is ef-dream from
  https://github.com/protesilaos/ef-themes (`ef-dream-theme.el`, "Legible dark purple
  grey theme with gold and nuanced colors"), selected by `prefers-color-scheme`: the dark
  block declares ef-dream's own `--ef-*` palette entries (`bg-main`/`bg-dim`/`bg-alt`,
  `fg-main`/`fg-dim`/`fg-alt`, `border`, `red`/`red-faint`, `green-cooler`,
  `yellow-warmer`/`yellow-cooler`, `blue-warmer`, `cyan`/`cyan-warmer`,
  `magenta`/`magenta-cooler`, `bg-region`) and binds the same semantic roles directly
  from them, following ef-dream's palette mappings where it defines them (primary accent =
  accent-3 `blue-warmer`, chosen over accent-0 gold which read too yellow; warning =
  `yellow-warmer`, info = `cyan`, string = `red-faint`,
  fnname = `cyan-warmer`), plus the directional tokens (`--shade`, `--scrim`, `--shadow`,
  `--fill-sheen`, `--*-ink`, glows, and `--border-strong`). Where a raw ef hue is too dim
  for small text on the raised surface, the role splits: danger text is `red-faint`
  (5.62:1 on `--surface-raised`) over a `red` fill, muted text is `fg-alt` (4.77:1) while
  `fg-dim` backs the neutral fill, and solid fills carry `bg-main` ink. Adding a rule
  that mixes a palette colour toward the text colour for shading will invert in dark
  mode, so shade with `--shade`, ink fills with a `--*-ink` token, and give code/chip
  surfaces an explicit `--text` foreground instead of inheriting bubble ink. The web
  manifest cannot vary its `theme_color` or `background_color` by scheme; `index.html`
  carries the scheme-aware `theme-color` metas (dark = ef-dream `bg-main` `#232025`,
  asserted against the palette in `theme.test.ts`).

## Where to change what

| Task                                  | Files                                                                                                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New endpoint or request field         | `server/app.ts` schema + handler, `client/api.ts`, `shared/types.ts`                                                                                       |
| New service rule or mutation guard    | `server/session-service.ts` (`assertCondition`, `resolveTarget`)                                                                                           |
| Repository creation/GitHub sync       | `server/repositories.ts`, `server/app.ts` `/api/projects`, `client/NewSessionDialog.tsx`                                                                   |
| New Core subcommand / argv            | `server/herdr.ts`, `test/fixtures/fake-herdr.mjs`, argv assertion                                                                                          |
| Transcript item shape or tool pairing | `server/pi-sessions.ts` `projectTranscript`, `shared/types.ts`                                                                                             |
| Usage/context math                    | `server/pi-sessions.ts` (`addUsage`, `projectContextUsage`)                                                                                                |
| Workspace metadata or layout          | `server/session-workspaces.ts` + `SessionWorkspaceInfo`, `docs/operations.md`                                                                              |
| Diff contents or limits               | `server/git-diff.ts`, `server/git.ts`                                                                                                                      |
| Attachment limits or staging          | `shared/attachments.ts`, `server/prompt-attachments.ts`, composer                                                                                          |
| File allowlist / served types         | `server/config.ts` `parseFileRoots`, `server/local-files.ts`                                                                                               |
| Error status mapping                  | `server/app.ts` `setErrorHandler`, `server/errors.ts`                                                                                                      |
| SSE events or polling cadence         | `server/app.ts` `/api/events`, `shared/types.ts` `ServerEvent`                                                                                             |
| URL/selection/history behavior        | `client/App.tsx`                                                                                                                                           |
| Composer or draft behavior            | `client/PromptComposer.tsx`, `client/command-draft.ts`, `client/useCommandPalette.ts`, `client/SessionView.tsx`, `App.tsx`                                 |
| Transcript scroll navigation controls | `client/SessionView.tsx` (`candidateTargets`, `userInputTargets`, `agentOutputTargets`), `client/styles.css` `.scroll-nav`                                 |
| Slash command policy or discovery     | `server/pi-commands.ts`, `server/session-service.ts` `runCommand`, `client/CommandPalette.tsx`, `client/PromptComposer.tsx`, `client/NewSessionDialog.tsx` |
| Model or effort picker                | `client/ModelPicker.tsx`, `client/ChangeModelDialog.tsx`, `server/session-service.ts` `changeModel`                                                        |
| Pi settings and subagent editing      | `server/pi-settings.ts`, `client/SettingsDialog.tsx`, `client/SubagentSettingsEditor.tsx`, `client/PiSettingsDetails.tsx`, `shared/types.ts`               |
| Tool card presentation                | `client/ToolCall.tsx` (`presentTool`, `COLLAPSIBLE_KINDS`)                                                                                                 |
| Markdown/link/image policy            | `shared/file-links.ts`, `client/Markdown.tsx`                                                                                                              |
| Task panel                            | `client/TaskPanel.tsx`                                                                                                                                     |
| Subagent panel and activity surfaces  | `client/SubagentPanel.tsx`, `client/SubagentStatusIcon.tsx`, `client/SubagentActionCard.tsx`, `client/SessionHome.tsx`, `client/SessionView.tsx`           |
| Detached subagent run state           | `server/subagent-run-state.ts`, `server/config.ts`, `shared/types.ts`, `server/session-service.ts`                                                         |
| Notifications                         | `server/status-monitor.ts`, `push-service.ts`, `shared/notifications.ts`, `public/sw.js`, `client/useNotifications.ts`                                     |
| Layout/breakpoints                    | `client/styles.css` + `App.tsx` media query                                                                                                                |
| Colours or dark mode                  | `client/styles.css` token blocks, `index.html` `theme-color`, `manifest.webmanifest`                                                                       |
| Env var or config                     | `server/config.ts`, `scripts/install-service.ts`, systemd template, `.env.example`, `docs/operations.md`                                                   |
| Service worker cache                  | `public/sw.js` (+ bump `CACHE`, update `client/sw.test.ts`)                                                                                                |
| PWA icons                             | `scripts/generate-icons.ts` → `public/icons/*` and `sw.js` `CORE`                                                                                          |

## Tests, build, and deployment

- `npm test` runs Vitest in node; any `.tsx` test and any client DOM test must start with
  `// @vitest-environment jsdom` on line 1. There is no setup file and no jest-dom
  matchers — use `toBeTruthy`/`toBeNull`.
- Server integration tests use `test/fixtures/fake-herdr.mjs` as `HERDR_BIN` with
  `FAKE_HERDR_*` env vars, a temp state root, and real `git init/commit`. The fixture is
  stateless; tests mutate env per case. `FAKE_HERDR_ARGV_LOG` is how argv contracts are
  asserted.
- `server/herdr.test.ts` generates throwaway fake binaries to reach error branches the
  shared fixture cannot produce; do not "simplify" it into the fixture.
- Component tests stub `fetch`, `EventSource`, `Notification`, and
  `navigator.serviceWorker` with `vi.stubGlobal`/`vi.mock`.
- `public/sw.js` is tested by loading the source into a `vm` context, so it must stay
  dependency-free and unbundled.
- Build: `tsc --noEmit` then `vite build` → `dist/client`; `public/` is copied verbatim.
- Required checks: `npm run typecheck`, `npm test`, `npm run format:check`, `npm run build`,
  `npm audit`. UI changes additionally need 390×844, 1280×720, and 1440×900 viewport
  checks plus a PWA/manifest/service-worker sanity pass.
- Deployment: regenerate the unit only when paths or env change;
  `systemctl --user daemon-reload` then restart. Keep `docs/feasibility.md`, `README.md`,
  and `docs/operations.md` in sync when integration behavior or security assumptions change.

## Known limits (by design)

- Not a terminal mirror: structured transcripts only, updated at persisted message/tool
  boundaries, not token by token.
- Pi only; other Herdr Core agent kinds are never shown.
- Shared checkouts without a managed workspace show an explicit "diff unavailable" state —
  never repository-wide changes misattributed to a session.
- Approvals and questions come from the terminal fallback, not typed Pi objects.
- No steering/follow-up queue while Pi is working; draft and send after it settles.
- Detached subagent state is a read-only projection of pi-subagents' machine-local temp
  artifacts: no copy is kept, child transcripts are not mirrored beyond the bounded first
  user message used to show a live child's prompt, and there are no subagent mutation
  controls.
- No time-based cleanup; archive, delete, and bulk history cleanup are explicit and
  user-initiated. The cleanup dialog preselects sessions older than 30 days as a
  convenience, but nothing is deleted without explicit confirmation, skipped sessions are
  reported per path, and unmerged commits need a second discard confirmation. Session
  delete unlinks the Pi JSONL and its sibling artifact directory (`<session-basename>/`,
  which holds subagent runs) and invalidates both history caches, so the conversation
  cannot reappear.
