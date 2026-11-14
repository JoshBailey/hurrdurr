import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import { EMPTY_TREE } from './git';
import { readSessionDiff } from './git-diff';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(join(tmpdir(), 'hurrdurr-diff-'));
  tempDirs.push(root);
  await execFileAsync('git', ['init', '--quiet', root]);
  await execFileAsync('git', ['-C', root, 'config', 'user.email', 'tests@example.invalid']);
  await execFileAsync('git', ['-C', root, 'config', 'user.name', 'Hurrdurr Tests']);
  return root;
}

async function git(root: string, ...args: string[]) {
  return execFileAsync('git', ['-C', root, ...args]);
}

async function headTree(root: string): Promise<string> {
  return (await git(root, 'rev-parse', 'HEAD^{tree}')).stdout.trim();
}

describe('readSessionDiff', () => {
  it('includes staged, unstaged, and untracked text while respecting ignores', async () => {
    const root = await repository();
    await writeFile(join(root, '.gitignore'), 'ignored.txt\n');
    await writeFile(join(root, 'tracked.txt'), 'before\n');
    await writeFile(join(root, 'staged.txt'), 'before\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '--quiet', '-m', 'base');
    const baseline = await headTree(root);

    await writeFile(join(root, 'tracked.txt'), 'before\nunstaged\n');
    await writeFile(join(root, 'staged.txt'), 'before\nstaged\n');
    await git(root, 'add', 'staged.txt');
    await writeFile(join(root, 'untracked.txt'), 'new file\n');
    await writeFile(join(root, 'ignored.txt'), 'not shown\n');

    const result = await readSessionDiff(root, baseline);

    expect(result.truncated).toBe(false);
    expect(result.patch).toContain('diff --git a/tracked.txt b/tracked.txt');
    expect(result.patch).toContain('+unstaged');
    expect(result.patch).toContain('diff --git a/staged.txt b/staged.txt');
    expect(result.patch).toContain('+staged');
    expect(result.patch).toContain('diff --git a/untracked.txt b/untracked.txt');
    expect(result.patch).toContain('+new file');
    expect(result.patch).not.toContain('ignored.txt');
  });

  it('includes session commits relative to the original baseline', async () => {
    const root = await repository();
    await writeFile(join(root, 'tracked.txt'), 'before\n');
    await git(root, 'add', 'tracked.txt');
    await git(root, 'commit', '--quiet', '-m', 'base');
    const baseline = await headTree(root);
    await writeFile(join(root, 'tracked.txt'), 'after\n');
    await git(root, 'add', 'tracked.txt');
    await git(root, 'commit', '--quiet', '-m', 'session change');

    const result = await readSessionDiff(root, baseline);

    expect(result.truncated).toBe(false);
    expect(result.patch).toContain('diff --git a/tracked.txt b/tracked.txt');
    expect(result.patch).toContain('-before');
    expect(result.patch).toContain('+after');
  });

  it('returns an empty patch for a clean repository without commits', async () => {
    const root = await repository();

    await expect(readSessionDiff(root, EMPTY_TREE)).resolves.toEqual({
      patch: '',
      truncated: false,
    });
  });

  it('shows untracked files in a repository without commits', async () => {
    const root = await repository();
    await writeFile(join(root, 'first.ts'), 'export const first = true;\n');

    const result = await readSessionDiff(root, EMPTY_TREE);

    expect(result.patch).toContain('diff --git a/first.ts b/first.ts');
    expect(result.patch).toContain('+export const first = true;');
  });

  it('rejects directories outside Git repositories', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-no-git-'));
    tempDirs.push(root);

    await expect(readSessionDiff(root, EMPTY_TREE)).rejects.toMatchObject({
      code: 'not_git_repository',
      statusCode: 409,
    });
  });
});
