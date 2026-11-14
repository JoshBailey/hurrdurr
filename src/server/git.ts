import { spawn } from 'node:child_process';

import { ServiceError } from './errors';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export interface GitResult {
  stdout: string;
  exitCode: number | null;
  truncated: boolean;
}

export interface GitOptions {
  allowedExitCodes?: number[];
  outputLimit?: number;
  timeoutMs?: number;
}

export async function runGit(
  cwd: string,
  args: string[],
  options: GitOptions = {},
): Promise<GitResult> {
  const allowedExitCodes = options.allowedExitCodes ?? [0];
  const outputLimit = options.outputLimit ?? 1024 * 1024;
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
      finish(() => reject(new ServiceError(504, 'git_timeout', 'Git operation timed out.')));
    }, options.timeoutMs ?? 10_000);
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
        reject(
          new ServiceError(
            409,
            'git_command_failed',
            `Git command failed${detail.trim() ? `: ${detail.trim().slice(0, 500)}` : '.'}`,
          ),
        ),
      );
    });
  });
}
