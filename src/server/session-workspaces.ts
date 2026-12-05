import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

import type { SessionWorkspaceInfo } from '../shared/types';
import { assertCondition, ServiceError } from './errors';
import { EMPTY_TREE, runGit } from './git';

const WORKSPACE_VERSION = 1;
/** Ignored paths are only ever shown to confirm a discard, so a short sample is enough. */
const MAX_REPORTED_IGNORED = 5;

export interface SessionWorkspace {
  version: 1;
  sessionId: string;
  projectPath: string;
  repositoryRoot: string;
  relativeCwd: string;
  worktreePath: string;
  branch: string;
  baseTree: string;
  baseCommit?: string;
  createdAt: string;
  archivedAt?: string;
}

export function workspaceKey(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 24);
}

export function workspaceInfo(workspace: SessionWorkspace): SessionWorkspaceInfo {
  return {
    projectPath: workspace.projectPath,
    worktreePath: workspace.worktreePath,
    branch: workspace.branch,
    archived: workspace.archivedAt !== undefined,
  };
}

function validRelativeCwd(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !isAbsolute(value) &&
    value !== '..' &&
    !value.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
  );
}

export class SessionWorkspaceStore {
  private readonly metadataDir: string;
  private readonly worktreesDir: string;

  constructor(readonly stateDir: string) {
    this.metadataDir = join(stateDir, 'workspaces');
    this.worktreesDir = join(stateDir, 'worktrees');
  }

  private metadataPath(sessionId: string): string {
    return join(this.metadataDir, `${workspaceKey(sessionId)}.json`);
  }

  private expectedPaths(sessionId: string): { worktreePath: string; branch: string } {
    const key = workspaceKey(sessionId);
    return { worktreePath: join(this.worktreesDir, key), branch: `hurrdurr/session-${key}` };
  }

  private parse(value: unknown, sessionId: string): SessionWorkspace {
    const workspace = value as Partial<SessionWorkspace> | null;
    const expected = this.expectedPaths(sessionId);
    const valid =
      workspace &&
      workspace.version === WORKSPACE_VERSION &&
      workspace.sessionId === sessionId &&
      typeof workspace.projectPath === 'string' &&
      isAbsolute(workspace.projectPath) &&
      typeof workspace.repositoryRoot === 'string' &&
      isAbsolute(workspace.repositoryRoot) &&
      validRelativeCwd(workspace.relativeCwd) &&
      workspace.worktreePath === expected.worktreePath &&
      workspace.branch === expected.branch &&
      typeof workspace.baseTree === 'string' &&
      /^[a-f0-9]{40}$/.test(workspace.baseTree) &&
      (workspace.baseCommit === undefined ||
        (typeof workspace.baseCommit === 'string' &&
          /^[a-f0-9]{40}$/.test(workspace.baseCommit))) &&
      typeof workspace.createdAt === 'string' &&
      (workspace.archivedAt === undefined || typeof workspace.archivedAt === 'string');
    assertCondition(valid, 409, 'workspace_invalid', 'Session workspace metadata is invalid.');
    return workspace as SessionWorkspace;
  }

  private async save(workspace: SessionWorkspace): Promise<void> {
    await mkdir(this.metadataDir, { recursive: true });
    const path = this.metadataPath(workspace.sessionId);
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(workspace, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  }

  async get(sessionId: string): Promise<SessionWorkspace | undefined> {
    let content: string;
    try {
      content = await readFile(this.metadataPath(sessionId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      return this.parse(JSON.parse(content), sessionId);
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(409, 'workspace_invalid', 'Session workspace metadata is invalid.');
    }
  }

  cwd(workspace: SessionWorkspace): string {
    return resolve(workspace.worktreePath, workspace.relativeCwd);
  }

  private async assertClean(cwd: string, message: string, includeIgnored = false): Promise<void> {
    const status = await runGit(cwd, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      ...(includeIgnored ? ['--ignored=matching'] : []),
    ]);
    assertCondition(
      !status.truncated && status.stdout.length === 0,
      409,
      'workspace_dirty',
      message,
    );
  }

  /**
   * Directory-level ignored entries such as `node_modules/` or `dist/`. Archiving deletes the
   * whole worktree, so these are what makes a purely ignored-file worktree unrecoverable.
   */
  private async ignoredPaths(cwd: string): Promise<string[]> {
    const status = await runGit(
      cwd,
      ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignored=matching'],
      { outputLimit: 64 * 1024 },
    );
    if (status.truncated) return ['ignored files'];
    const ignored = status.stdout
      .split('\0')
      .filter((entry) => entry.startsWith('!! '))
      .map((entry) => entry.slice(3).replace(/\/$/, ''));
    if (ignored.length <= MAX_REPORTED_IGNORED) return ignored;
    const remaining = ignored.length - MAX_REPORTED_IGNORED;
    return [...ignored.slice(0, MAX_REPORTED_IGNORED), `and ${remaining} more`];
  }

  private async branchCommit(workspace: SessionWorkspace): Promise<string | undefined> {
    const result = await runGit(
      workspace.repositoryRoot,
      ['rev-parse', '--verify', `${workspace.branch}^{commit}`],
      { allowedExitCodes: [0, 1, 128], outputLimit: 4096 },
    );
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  }

  private async assertCwd(workspace: SessionWorkspace): Promise<void> {
    const cwd = this.cwd(workspace);
    const info = await stat(cwd).catch(() => undefined);
    assertCondition(
      info?.isDirectory(),
      409,
      'workspace_missing',
      'The session working directory is missing from its worktree.',
    );
  }

  async create(sessionId: string, projectPath: string): Promise<SessionWorkspace> {
    assertCondition(sessionId.length > 0, 400, 'invalid_session', 'A Pi session ID is required.');
    assertCondition(
      !(await this.get(sessionId)),
      409,
      'workspace_exists',
      'This session already has a managed workspace.',
    );
    const canonicalProject = await realpath(projectPath).catch(() => {
      throw new ServiceError(404, 'project_not_found', 'Project directory not found.');
    });
    const rootResult = await runGit(canonicalProject, ['rev-parse', '--show-toplevel'], {
      outputLimit: 4096,
    });
    const repositoryRoot = await realpath(rootResult.stdout.trim());
    const relativeCwd = relative(repositoryRoot, canonicalProject);
    assertCondition(
      validRelativeCwd(relativeCwd),
      400,
      'invalid_project',
      'The session directory must be inside its Git repository.',
    );
    await this.assertClean(
      repositoryRoot,
      'Create a session from a clean Git checkout. Commit or stash existing changes first.',
    );

    const head = await runGit(repositoryRoot, ['rev-parse', '--verify', 'HEAD'], {
      allowedExitCodes: [0, 1, 128],
      outputLimit: 4096,
    });
    const baseCommit = head.exitCode === 0 ? head.stdout.trim() : undefined;
    const baseTree = baseCommit
      ? (
          await runGit(repositoryRoot, ['rev-parse', '--verify', 'HEAD^{tree}'], {
            outputLimit: 4096,
          })
        ).stdout.trim()
      : EMPTY_TREE;
    const expected = this.expectedPaths(sessionId);
    const now = new Date().toISOString();
    const workspace: SessionWorkspace = {
      version: WORKSPACE_VERSION,
      sessionId,
      projectPath: canonicalProject,
      repositoryRoot,
      relativeCwd,
      ...expected,
      baseTree,
      ...(baseCommit ? { baseCommit } : {}),
      createdAt: now,
    };

    await mkdir(this.worktreesDir, { recursive: true });
    const args = baseCommit
      ? ['worktree', 'add', '-b', workspace.branch, workspace.worktreePath, baseCommit]
      : ['worktree', 'add', '--orphan', '-b', workspace.branch, workspace.worktreePath];
    await runGit(repositoryRoot, args, { timeoutMs: 30_000, outputLimit: 16 * 1024 });
    try {
      await this.assertCwd(workspace);
      await this.save(workspace);
      return workspace;
    } catch (error) {
      const status = await runGit(workspace.worktreePath, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--ignored=matching',
      ]).catch(() => undefined);
      const commit = await this.branchCommit(workspace).catch(() => undefined);
      if (status && !status.truncated && !status.stdout && commit === workspace.baseCommit) {
        await runGit(repositoryRoot, ['worktree', 'remove', workspace.worktreePath], {
          timeoutMs: 30_000,
        }).catch(() => undefined);
        if (commit) {
          await runGit(repositoryRoot, ['branch', '-D', workspace.branch]).catch(() => undefined);
        }
      }
      throw error;
    }
  }

  async activate(sessionId: string, legacyProjectPath?: string): Promise<SessionWorkspace> {
    let workspace = await this.get(sessionId);
    if (!workspace) {
      assertCondition(
        legacyProjectPath,
        409,
        'session_diff_unavailable',
        'This legacy session has no managed workspace.',
      );
      return this.create(sessionId, legacyProjectPath);
    }
    if (!workspace.archivedAt) {
      const info = await stat(workspace.worktreePath).catch(() => undefined);
      assertCondition(
        info?.isDirectory(),
        409,
        'workspace_missing',
        'The managed session worktree is missing. Restore it before resuming.',
      );
      await this.assertCwd(workspace);
      return workspace;
    }

    await mkdir(this.worktreesDir, { recursive: true });
    const commit = await this.branchCommit(workspace);
    const args = commit
      ? ['worktree', 'add', workspace.worktreePath, workspace.branch]
      : ['worktree', 'add', '--orphan', '-b', workspace.branch, workspace.worktreePath];
    await runGit(workspace.repositoryRoot, args, { timeoutMs: 30_000, outputLimit: 16 * 1024 });
    const archivedWorkspace = workspace;
    workspace = { ...workspace, archivedAt: undefined };
    try {
      await this.save(workspace);
      await this.assertCwd(workspace);
      return workspace;
    } catch (error) {
      const removed = await runGit(
        workspace.repositoryRoot,
        ['worktree', 'remove', workspace.worktreePath],
        { timeoutMs: 30_000 },
      )
        .then(() => true)
        .catch(() => false);
      if (removed) await this.save(archivedWorkspace).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Removes the worktree but keeps the branch, so committed work survives. Tracked and
   * untracked changes always block: archiving must never drop work the user cannot recover.
   * Ignored files collapse with the directory, so they need `discardIgnored` (one explicit
   * confirmation) instead of blocking every workspace that ever ran a build or `npm ci`.
   */
  async archive(
    sessionId: string,
    options: { discardIgnored?: boolean } = {},
  ): Promise<SessionWorkspace> {
    const workspace = await this.get(sessionId);
    assertCondition(workspace, 404, 'workspace_not_found', 'Session workspace not found.');
    if (workspace.archivedAt) return workspace;
    await this.assertClean(
      workspace.worktreePath,
      'Commit or remove all session changes before archiving this workspace.',
    );
    if (!options.discardIgnored) {
      const ignored = await this.ignoredPaths(workspace.worktreePath);
      assertCondition(
        ignored.length === 0,
        409,
        'workspace_ignored_files',
        `Archiving removes this worktree, which discards ignored files: ${ignored.join(', ')}. Confirm to discard them; committed work stays on the session branch.`,
      );
    }
    await runGit(workspace.repositoryRoot, ['worktree', 'remove', workspace.worktreePath], {
      timeoutMs: 30_000,
      outputLimit: 16 * 1024,
    });
    const archived = { ...workspace, archivedAt: new Date().toISOString() };
    await this.save(archived);
    return archived;
  }

  async remove(sessionId: string, discard = false): Promise<void> {
    const workspace = await this.get(sessionId);
    assertCondition(workspace, 404, 'workspace_not_found', 'Session workspace not found.');
    if (!workspace.archivedAt) {
      await this.assertClean(
        workspace.worktreePath,
        'Commit or remove all session changes before deleting this workspace.',
      );
    }

    const commit = await this.branchCommit(workspace);
    const hasOwnCommits =
      commit !== workspace.baseCommit &&
      (commit !== undefined || workspace.baseCommit !== undefined);
    if (hasOwnCommits && !discard) {
      let merged = false;
      if (commit) {
        const result = await runGit(
          workspace.repositoryRoot,
          ['merge-base', '--is-ancestor', workspace.branch, 'HEAD'],
          { allowedExitCodes: [0, 1, 128], outputLimit: 4096 },
        );
        merged = result.exitCode === 0;
      }
      assertCondition(
        merged,
        409,
        'unmerged_session_changes',
        'This session has unmerged commits. Archive it or explicitly confirm discarding them.',
      );
    }

    if (!workspace.archivedAt) {
      await runGit(workspace.repositoryRoot, ['worktree', 'remove', workspace.worktreePath], {
        timeoutMs: 30_000,
        outputLimit: 16 * 1024,
      });
    }
    if (commit) {
      await runGit(workspace.repositoryRoot, ['branch', discard ? '-D' : '-d', workspace.branch], {
        outputLimit: 16 * 1024,
      });
    }
    await unlink(this.metadataPath(sessionId));
  }

  async rollback(sessionId: string): Promise<void> {
    const workspace = await this.get(sessionId);
    if (!workspace) return;
    const commit = await this.branchCommit(workspace);
    assertCondition(
      commit === workspace.baseCommit,
      409,
      'workspace_not_empty',
      'The new session made commits before startup failed; its workspace was retained.',
    );
    if (!workspace.archivedAt) {
      await this.assertClean(
        workspace.worktreePath,
        'The new session changed files before startup failed; its workspace was retained.',
        true,
      );
    }
    await this.remove(sessionId, false);
  }
}
