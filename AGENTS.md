# AGENTS.md

Guidance for AI coding agents working on Hurrdurr.

## Purpose

Hurrdurr is a responsive mobile and desktop PWA for viewing and controlling **Pi
sessions running in Herdr Core** on this machine. It provides structured transcripts and
controls over a private Tailscale network; it is not a generic terminal mirror,
a public hosted service, or a multi-agent interface.

Read `README.md` for the product tour and quick start, `docs/operations.md` for
user setup and operations, and `docs/feasibility.md` for the verified Herdr Core
and Pi integration contracts.

## Commands

Use npm from the repository root:

```bash
npm ci                    # Install exact dependencies
npm run dev               # Vite UI + backend with watches
npm run typecheck         # Strict TypeScript checks
npm test                  # Unit and API integration tests
npm run format            # Format with Prettier
npm run format:check      # Check formatting
npm run build             # Typecheck and production PWA build
npm audit                 # Dependency vulnerability check
npm run icons             # Regenerate PWA icons when artwork changes
npm run service:install   # Generate a local systemd user unit
```

Production runs through the systemd user service:

```bash
systemctl --user restart hurrdurr
systemctl --user status hurrdurr
journalctl --user -u hurrdurr -f
```

The backend binds to `127.0.0.1:8787`. Tailscale Serve supplies tailnet-only
HTTPS. **Never enable Funnel or expose the backend through a public proxy.**
The MVP intentionally trusts every device on the tailnet.

## Architecture

Start with `docs/architecture.md` for the full module map, request flows, contracts,
invariants, gotchas, and a "where to change what" table; the summary below is only a
pointer list.

- `src/server/herdr.ts` — shell-free Herdr Core CLI adapter and Pi identity
  discovery.
- `src/server/pi-sessions.ts` — JSONL discovery, active-branch transcript
  projection, tool/result pairing, and usage accounting.
- `src/server/session-service.ts` — project/path boundaries and fresh-state
  mutation guards.
- `src/server/app.ts` — REST/SSE API, origin checks, security headers, and
  static production hosting.
- `src/shared/types.ts` — API and transcript contracts shared with the UI.
- `src/client/` — Responsive React screens and rich transcript rendering.
- `public/sw.js` — application-shell caching, push display, and notification-click routing.
- `test/fixtures/fake-herdr.mjs` — isolated Herdr Core test double.

Pi JSONL is authoritative. Do not add a duplicate transcript database or cache
API/transcript responses in the service worker.

## Coding conventions

- Keep TypeScript strict, including `noUncheckedIndexedAccess` behavior.
- Format with Prettier rather than manually fighting its output.
- Use small functions and meaningful names; document non-obvious integration
  assumptions.
- Keep server and client contracts in `src/shared/types.ts` synchronized.
- Use functional React components and preserve mobile and desktop accessibility:
  labeled controls, adequate touch targets, keyboard behavior, and no horizontal
  overflow.
- Do not enable raw HTML in Markdown. Preserve safe-link and content-sanitizing
  behavior.
- Avoid unnecessary dependencies; the application intentionally uses a small
  custom service worker instead of a PWA framework.

## Herdr Core and Pi safety rules

- Spawn Herdr commands with argument arrays and `shell: false`; never construct
  shell command strings from user input.
- Re-read live Core state before every mutation. Use expected session paths to
  prevent acting on a replaced terminal.
- Accept prompts only in Pi's settled `idle`, `done`, or `error` states. Stop
  uses `interrupt`; close uses `kill` and requires confirmation.
- New sessions are restricted to immediate child directories of `PROJECTS_ROOT`
  (`~/projects` by default). Historical session paths must remain beneath Pi's
  session root after canonicalization.
- Never guess a live session's JSONL path from cwd, title, or timestamps. Use an
  explicit `pi.session` label, `PI_SESSION_FILE`, or a unique intercom session ID
  resolved against Pi's session header.
- Do not mutate or close existing user terminals for tests. Create uniquely
  named test-owned terminals, then kill and remove only those terminals.
- Do not stop, restart, or update the user's Herdr Core daemon.
- Push notification state in `HURRDURR_STATE_DIR/push` contains the VAPID private key
  and capability-URL subscription endpoints. Never log, commit, or return it from an
  API; `GET /api/push/key` exposes only the public key. Detection belongs on the
  backend, because a suspended mobile PWA runs no page JavaScript.

## Testing changes

At minimum, run:

```bash
npm run typecheck
npm test
npm run format:check
npm run build
npm audit
```

Use the fake Herdr fixture for API mutations. When changing Core integration,
perform a narrowly scoped real smoke test only with test-owned terminals and
verify cleanup with `herdr-core ls --json`.

For UI changes, also check mobile (390×844) and desktop (1280×720 and 1440×900)
viewports, transcript overflow, composer placement, dialogs, and browser errors. For PWA changes, verify the
manifest, service-worker registration, and that no `/api/` URL enters Cache
Storage.

## Deployment changes

Keep deployment behavior in `systemd/hurrdurr.service.template` and
`scripts/install-service.ts`; never commit machine-specific generated units or
local origins. Test generation with `SYSTEMD_USER_DIR` pointed at a temporary
directory. Run `systemctl --user daemon-reload` and restart the service after
installing deployment changes.

Update `README.md`, `docs/operations.md`, and `docs/feasibility.md` when setup,
security assumptions, or verified integration behavior changes. Make atomic
commits with tests and the working tree in a clean, reviewable state.
