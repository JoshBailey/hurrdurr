import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HerdrAgent, HerdrSnapshot } from './herdr';
import { HerdrClient } from './herdr';
import { PiSessionStore } from './pi-sessions';
import { SessionService } from './session-service';

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function agent(status: HerdrAgent['agent_status']): HerdrAgent {
  return {
    pane_id: 'w1:p1',
    terminal_id: 't1',
    workspace_id: 'w1',
    tab_id: 'w1:t1',
    agent_status: status,
    revision: 1,
    agent: 'pi',
    agent_session: { agent: 'pi', source: 'herdr:pi', kind: 'path', value: '/sessions/a.jsonl' },
  };
}

function serviceWith(status: HerdrAgent['agent_status']) {
  const snapshot: HerdrSnapshot = {
    version: '0.9.5',
    protocol: 22,
    agents: [agent(status)],
    workspaces: [],
  };
  const herdr = {
    snapshot: vi.fn().mockResolvedValue(snapshot),
    prompt: vi.fn().mockResolvedValue(undefined),
    sendKeys: vi.fn().mockResolvedValue(undefined),
  } as unknown as HerdrClient;
  const store = new PiSessionStore('/sessions');
  return { service: new SessionService('/projects', herdr, store), herdr };
}

describe('SessionService controls', () => {
  it('rejects prompts while working', async () => {
    const { service, herdr } = serviceWith('working');
    await expect(service.prompt('w1:p1', 'test')).rejects.toMatchObject({
      code: 'agent_not_idle',
    });
    expect(herdr.prompt).not.toHaveBeenCalled();
  });

  it('submits prompts while idle', async () => {
    const { service, herdr } = serviceWith('idle');
    await service.prompt('w1:p1', 'test');
    expect(herdr.prompt).toHaveBeenCalledWith('w1:p1', 'test');
  });

  it('allows approval keys only at a blocked dialog', async () => {
    const { service, herdr } = serviceWith('idle');
    await expect(service.approvalKeys('w1:p1', ['1'])).rejects.toMatchObject({
      code: 'agent_not_blocked',
    });
    expect(herdr.sendKeys).not.toHaveBeenCalled();
  });
});

describe('project boundaries', () => {
  it('allows immediate children and rejects nested directories', async () => {
    const root = await mkdtemp(join(tmpdir(), 'herdr-pwa-projects-'));
    tempDirs.push(root);
    await mkdir(join(root, 'one', 'nested'), { recursive: true });
    const herdr = {
      startSession: vi.fn().mockResolvedValue({ paneId: 'w1:p1', agent: agent('idle') }),
    } as unknown as HerdrClient;
    const service = new SessionService(root, herdr, new PiSessionStore('/sessions'));

    await service.create({ cwd: join(root, 'one') });
    expect(herdr.startSession).toHaveBeenCalledOnce();
    await expect(service.create({ cwd: join(root, 'one', 'nested') })).rejects.toMatchObject({
      code: 'invalid_project',
    });
  });
});

describe('PiSessionStore path validation', () => {
  it('accepts JSONL beneath the session root and rejects outside files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'herdr-pwa-sessions-'));
    tempDirs.push(root);
    const inside = join(root, 'session.jsonl');
    const outside = join(root, '..', 'outside.jsonl');
    await writeFile(inside, '');
    await writeFile(outside, '');
    const store = new PiSessionStore(root);

    await expect(store.validatePath(inside)).resolves.toBe(inside);
    await expect(store.validatePath(outside)).rejects.toMatchObject({
      code: 'invalid_session_path',
    });
  });
});
