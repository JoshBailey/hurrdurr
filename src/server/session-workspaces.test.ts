import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import { readSessionDiff } from './git-diff';
import { SessionWorkspaceStore } from './session-workspaces';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function git(root: string, ...args: string[]) {
  await execFileAsync('git', ['-C', root, ...args]);
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'hurrdurr-workspaces-'));
  tempDirs.push(root);
  const repository = join(root, 'project');
  await execFileAsync('git', ['init', '--quiet', repository]);
  await git(repository, 'config', 'user.email', 'tests@example.invalid');
  await git(repository, 'config', 'user.name', 'Hurrdurr Tests');
  await writeFile(join(repository, 'tracked.txt'), 'base\n');
  await writeFile(join(repository, '.gitignore'), '.env\n');
  await git(repository, 'add', '.');
  await git(repository, 'commit', '--quiet', '-m', 'base');
  return { root, repository, workspaces: new SessionWorkspaceStore(join(root, 'state')) };
}

describe('SessionWorkspaceStore', () => {
  it('isolates concurrent sessions and retains committed changes against their own baselines', async () => {
    const { repository, workspaces } = await fixture();
    const first = await workspaces.create('first-session', repository);
    const second = await workspaces.create('second-session', repository);

    await writeFile(join(workspaces.cwd(first), 'tracked.txt'), 'first\n');
    await writeFile(join(workspaces.cwd(first), 'first-only.txt'), 'first only\n');
    await writeFile(join(workspaces.cwd(second), 'tracked.txt'), 'second\n');
    await writeFile(join(repository, 'tracked.txt'), 'outside\n');
    await writeFile(join(repository, 'outside.txt'), 'outside only\n');

    const firstBeforeCommit = await readSessionDiff(workspaces.cwd(first), first.baseTree);
    const secondDiff = await readSessionDiff(workspaces.cwd(second), second.baseTree);
    expect(firstBeforeCommit.patch).toContain('+first');
    expect(firstBeforeCommit.patch).toContain('first-only.txt');
    expect(firstBeforeCommit.patch).not.toContain('second');
    expect(firstBeforeCommit.patch).not.toContain('outside');
    expect(secondDiff.patch).toContain('+second');
    expect(secondDiff.patch).not.toContain('first-only.txt');

    await git(workspaces.cwd(first), 'add', '.');
    await git(workspaces.cwd(first), 'commit', '--quiet', '-m', 'first session work');
    const firstAfterCommit = await readSessionDiff(workspaces.cwd(first), first.baseTree);
    expect(firstAfterCommit.patch).toContain('+first');
    expect(firstAfterCommit.patch).toContain('first-only.txt');
    expect(await readFile(join(repository, 'tracked.txt'), 'utf8')).toBe('outside\n');
  });

  it('rejects a dirty source checkout without creating metadata', async () => {
    const { repository, workspaces } = await fixture();
    await writeFile(join(repository, 'untracked.txt'), 'existing work\n');

    await expect(workspaces.create('dirty-session', repository)).rejects.toMatchObject({
      code: 'workspace_dirty',
    });
    await expect(workspaces.get('dirty-session')).resolves.toBeUndefined();
  });

  it('archives a clean worktree, retains its branch, and re-materializes it on resume', async () => {
    const { repository, workspaces } = await fixture();
    const workspace = await workspaces.create('archive-session', repository);
    await writeFile(join(workspaces.cwd(workspace), 'tracked.txt'), 'committed session work\n');
    await git(workspaces.cwd(workspace), 'add', '.');
    await git(workspaces.cwd(workspace), 'commit', '--quiet', '-m', 'session work');

    const archived = await workspaces.archive(workspace.sessionId);
    expect(archived.archivedAt).toBeDefined();
    await expect(stat(workspace.worktreePath)).rejects.toMatchObject({ code: 'ENOENT' });
    const archivedDiff = await readSessionDiff(repository, archived.baseTree, archived.branch);
    expect(archivedDiff.patch).toContain('+committed session work');

    const resumed = await workspaces.activate(workspace.sessionId);
    expect(resumed.archivedAt).toBeUndefined();
    expect(await readFile(join(workspaces.cwd(resumed), 'tracked.txt'), 'utf8')).toBe(
      'committed session work\n',
    );
  });

  it('refuses to archive or delete uncommitted work', async () => {
    const { repository, workspaces } = await fixture();
    const workspace = await workspaces.create('dirty-workspace', repository);
    await writeFile(join(workspaces.cwd(workspace), 'new.txt'), 'do not lose me\n');

    await expect(workspaces.archive(workspace.sessionId)).rejects.toMatchObject({
      code: 'workspace_dirty',
    });
    // Confirming the ignored-file discard must not become a way to drop uncommitted work.
    await expect(
      workspaces.archive(workspace.sessionId, { discardIgnored: true }),
    ).rejects.toMatchObject({ code: 'workspace_dirty' });
    await expect(workspaces.remove(workspace.sessionId)).rejects.toMatchObject({
      code: 'workspace_dirty',
    });
    expect(await readFile(join(workspaces.cwd(workspace), 'new.txt'), 'utf8')).toBe(
      'do not lose me\n',
    );
  });

  it('archives ignored worktree-local files only after an explicit discard confirmation', async () => {
    const { repository, workspaces } = await fixture();
    const workspace = await workspaces.create('ignored-workspace', repository);
    await writeFile(join(workspaces.cwd(workspace), '.env'), 'LOCAL_ONLY=yes\n');
    await writeFile(join(workspaces.cwd(workspace), 'tracked.txt'), 'committed session work\n');
    await git(workspaces.cwd(workspace), 'commit', '--quiet', '-am', 'session work');

    const blocked = workspaces.archive(workspace.sessionId);
    await expect(blocked).rejects.toMatchObject({ code: 'workspace_ignored_files' });
    // The confirmation prompt names what would be discarded.
    await expect(blocked).rejects.toThrow(/\.env/);
    expect(await readFile(join(workspaces.cwd(workspace), '.env'), 'utf8')).toBe(
      'LOCAL_ONLY=yes\n',
    );

    const archived = await workspaces.archive(workspace.sessionId, { discardIgnored: true });
    expect(archived.archivedAt).toBeDefined();
    await expect(stat(workspace.worktreePath)).rejects.toMatchObject({ code: 'ENOENT' });
    // The ignored file is gone, but committed work survives on the retained branch.
    const archivedDiff = await readSessionDiff(repository, archived.baseTree, archived.branch);
    expect(archivedDiff.patch).toContain('+committed session work');
  });

  it('requires explicit confirmation before deleting unmerged commits', async () => {
    const { repository, workspaces } = await fixture();
    const workspace = await workspaces.create('delete-session', repository);
    await writeFile(join(workspaces.cwd(workspace), 'tracked.txt'), 'session commit\n');
    await git(workspaces.cwd(workspace), 'add', '.');
    await git(workspaces.cwd(workspace), 'commit', '--quiet', '-m', 'unmerged session work');
    await workspaces.archive(workspace.sessionId);

    await expect(workspaces.remove(workspace.sessionId)).rejects.toMatchObject({
      code: 'unmerged_session_changes',
    });
    await expect(workspaces.remove(workspace.sessionId, true)).resolves.toBeUndefined();
    await expect(workspaces.get(workspace.sessionId)).resolves.toBeUndefined();
    await expect(git(repository, 'rev-parse', '--verify', workspace.branch)).rejects.toThrow();
  });

  it('supports repositories without an initial commit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-orphan-workspace-'));
    tempDirs.push(root);
    const repository = join(root, 'project');
    await execFileAsync('git', ['init', '--quiet', repository]);
    await git(repository, 'config', 'user.email', 'tests@example.invalid');
    await git(repository, 'config', 'user.name', 'Hurrdurr Tests');
    const workspaces = new SessionWorkspaceStore(join(root, 'state'));

    const workspace = await workspaces.create('orphan-session', repository);
    expect(workspace.baseCommit).toBeUndefined();
    await writeFile(join(workspaces.cwd(workspace), 'first.txt'), 'first\n');
    const diff = await readSessionDiff(workspaces.cwd(workspace), workspace.baseTree);
    expect(diff.patch).toContain('+first');
    await git(workspaces.cwd(workspace), 'add', '.');
    await git(workspaces.cwd(workspace), 'commit', '--quiet', '-m', 'first commit');
    await workspaces.archive(workspace.sessionId);
    const resumed = await workspaces.activate(workspace.sessionId);
    expect(resumed.branch).toBe(workspace.branch);
  });
});
