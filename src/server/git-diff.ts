import { spawn } from 'node:child_process';

import { ServiceError } from './errors';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_PATCH_BYTES = 1024 * 1024;
const MAX_UNTRACKED_FILES = 200;

interface GitResult {
  stdout: string;
  exitCode: number | null;
  truncated: boolean;
}

interface GitOptions {
  allowedExitCodes?: number[];
  outputLimit?: number;
}

async function runGit(cwd: string, args: string[], options: GitOptions = {}): Promise<GitResult> {
  const allowedExitCodes = options.allowedExitCodes ?? [0];
  const outputLimit = options.outputLimit ?? MAX_PATCH_BYTES;
  return new Promise<GitResult>((resolve, reject) => {
    const child = spawn('git', ['-C', cwd, ...args], {
      shell: false,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;
    let settled = false;

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() =>
        reject(new ServiceError(504, 'git_timeout', 'Git timed out while reading changes.')),
      );
    }, 10_000);
    timer.unref();

    child.stdout.on('data', (chunk: Buffer) => {
      const remaining = outputLimit - stdoutBytes;
      const kept = chunk.subarray(0, Math.max(0, remaining));
      if (kept.length) stdout.push(kept);
      stdoutBytes += kept.length;
      if (kept.length < chunk.length) {
        truncated = true;
        child.kill();
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const remaining = 16 * 1024 - stderrBytes;
      const kept = chunk.subarray(0, Math.max(0, remaining));
      if (kept.length) stderr.push(kept);
      stderrBytes += kept.length;
    });
    child.on('error', (cause) => {
      finish(() =>
        reject(new ServiceError(500, 'git_unavailable', `Could not run Git: ${cause.message}`)),
      );
    });
    child.on('close', (exitCode) => {
      const output = Buffer.concat(stdout).toString('utf8');
      if (truncated) {
        finish(() => resolve({ stdout: output, exitCode, truncated: true }));
        return;
      }
      if (exitCode !== null && allowedExitCodes.includes(exitCode)) {
        finish(() => resolve({ stdout: output, exitCode, truncated: false }));
        return;
      }
      const detail = Buffer.concat(stderr).toString('utf8');
      if (detail.includes('not a git repository')) {
        finish(() =>
          reject(
            new ServiceError(
              409,
              'not_git_repository',
              'This session working directory is not inside a Git repository.',
            ),
          ),
        );
        return;
      }
      if (detail.includes('cannot chdir') || detail.includes('cannot change to')) {
        finish(() =>
          reject(
            new ServiceError(
              409,
              'missing_cwd',
              'This session working directory no longer exists.',
            ),
          ),
        );
        return;
      }
      finish(() =>
        reject(new ServiceError(409, 'git_diff_failed', 'Git could not read this working tree.')),
      );
    });
  });
}

export async function readWorkingTreeDiff(cwd: string): Promise<{
  patch: string;
  truncated: boolean;
  source: 'working-tree' | 'latest-commit';
}> {
  const rootResult = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  const repositoryRoot = rootResult.stdout.trim();
  const head = await runGit(repositoryRoot, ['rev-parse', '--verify', 'HEAD^{tree}'], {
    allowedExitCodes: [0, 1, 128],
    outputLimit: 4096,
  });
  const tree = head.exitCode === 0 ? head.stdout.trim() : EMPTY_TREE;
  const diffArgs = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--find-renames',
    tree,
    '--',
  ];
  const tracked = await runGit(repositoryRoot, diffArgs);
  if (tracked.truncated) {
    return { patch: tracked.stdout, truncated: true, source: 'working-tree' };
  }

  const untracked = await runGit(
    repositoryRoot,
    ['ls-files', '--others', '--exclude-standard', '-z', '--'],
    { outputLimit: 256 * 1024 },
  );
  const paths = untracked.stdout.split('\0').filter(Boolean);
  if (untracked.truncated) paths.pop();
  let truncated = untracked.truncated || paths.length > MAX_UNTRACKED_FILES;
  let patch = tracked.stdout;

  for (const path of paths.slice(0, MAX_UNTRACKED_FILES)) {
    const remaining = MAX_PATCH_BYTES - Buffer.byteLength(patch);
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const result = await runGit(
      repositoryRoot,
      [
        'diff',
        '--no-index',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--',
        '/dev/null',
        path,
      ],
      { allowedExitCodes: [0, 1], outputLimit: remaining },
    );
    patch += result.stdout;
    if (result.truncated) {
      truncated = true;
      break;
    }
  }

  if (!patch && !truncated && head.exitCode === 0) {
    const latestCommit = await runGit(repositoryRoot, [
      'show',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--find-renames',
      '--diff-merges=first-parent',
      '--format=medium',
      'HEAD',
      '--',
    ]);
    return {
      patch: latestCommit.stdout,
      truncated: latestCommit.truncated,
      source: 'latest-commit',
    };
  }

  return { patch, truncated, source: 'working-tree' };
}
