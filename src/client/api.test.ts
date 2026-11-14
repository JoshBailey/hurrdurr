import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionSummary } from '../shared/types';
import { api, ApiError } from './api';

const session: SessionSummary = {
  id: 'live:t99',
  kind: 'live',
  paneId: 't99',
  path: '/tmp/session.jsonl',
  name: 'Test session',
  cwd: '/tmp/project',
  preview: '',
  messageCount: 0,
  modified: '2026-01-01T00:00:00.000Z',
};

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api.sessionDiff', () => {
  it('rejects the legacy response instead of letting the diff panel crash', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          patch: 'diff --git a/old.ts b/old.ts',
          truncated: false,
          source: 'working-tree',
        }),
      ),
    );

    const result = api.sessionDiff(session);
    await expect(result).rejects.toBeInstanceOf(ApiError);
    await expect(result).rejects.toMatchObject({
      code: 'incompatible_diff_response',
      status: 502,
    });
  });

  it('accepts a valid managed-workspace diff', async () => {
    const diff = {
      patch: '',
      truncated: false,
      workspace: {
        projectPath: '/tmp/project',
        worktreePath: '/tmp/state/worktrees/test',
        branch: 'hurrdurr/session-test',
        archived: false,
      },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(diff)));

    await expect(api.sessionDiff(session)).resolves.toEqual(diff);
  });
});
