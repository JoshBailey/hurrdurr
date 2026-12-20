import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_SESSION_CLEANUP, type ModelInfo, type SessionSummary } from '../shared/types';
import { ServiceError } from './errors';
import type { HerdrAgent, HerdrSnapshot } from './herdr';
import { HerdrClient } from './herdr';
import { PiSessionStore } from './pi-sessions';
import { PromptAttachmentStore } from './prompt-attachments';
import { PiCommandCatalog } from './pi-commands';
import { SessionService, type ModelCatalog } from './session-service';
import { SessionWorkspaceStore } from './session-workspaces';
import { SubagentRunStore } from './subagent-run-state';

const exec = promisify(execFile);
const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function catalog(models: ModelInfo[] = []): ModelCatalog {
  return { list: vi.fn().mockResolvedValue(models) };
}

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

function serviceWith(status: HerdrAgent['agent_status'], mapped = true, attachmentRoot?: string) {
  const piAgent = agent(status);
  if (!mapped) {
    piAgent.agent_session = {
      agent: 'pi',
      source: 'herdr-core:pi',
      kind: 'id',
      value: 'pending-session',
    };
  }
  const snapshot: HerdrSnapshot = {
    version: '0.9.5',
    protocol: 22,
    agents: [piAgent],
    workspaces: [],
  };
  const herdr = {
    snapshot: vi.fn().mockResolvedValue(snapshot),
    prompt: vi.fn().mockResolvedValue(undefined),
    sendKeys: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
  } as unknown as HerdrClient;
  const store = new PiSessionStore('/sessions');
  return {
    service: new SessionService(
      '/projects',
      herdr,
      store,
      new SessionWorkspaceStore('/unused'),
      catalog(),
      new PromptAttachmentStore(attachmentRoot),
    ),
    herdr,
  };
}

describe('SessionService controls', () => {
  it('rejects prompts while working', async () => {
    const { service, herdr } = serviceWith('working');
    await expect(service.prompt('w1:p1', 'test')).rejects.toMatchObject({
      code: 'agent_not_idle',
    });
    expect(herdr.prompt).not.toHaveBeenCalled();
  });

  it.each(['idle', 'done', 'error'] as const)('submits prompts while %s', async (status) => {
    const { service, herdr } = serviceWith(status);
    await service.prompt('w1:p1', 'test');
    expect(herdr.prompt).toHaveBeenCalledWith('w1:p1', 'test');
  });

  it.each(['/name renamed', '  /model openai/gpt-test', '!ls', '!!pwd'])(
    'rejects command-shaped prompt text %s instead of typing it into Pi',
    async (text) => {
      const { service, herdr } = serviceWith('idle');
      await expect(service.prompt('w1:p1', text)).rejects.toMatchObject({
        code: text.trim().startsWith('/')
          ? 'command_requires_command_route'
          : 'shell_command_not_allowed',
      });
      expect(herdr.prompt).not.toHaveBeenCalled();
    },
  );

  it('revalidates the live session after staging attachments', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-prompt-staging-'));
    tempDirs.push(root);
    const { service, herdr } = serviceWith('idle', true, root);
    const current = await herdr.snapshot();
    const replaced = {
      ...current,
      agents: current.agents.map((candidate) => ({
        ...candidate,
        agent_status: 'working' as const,
      })),
    };
    vi.mocked(herdr.snapshot)
      .mockReset()
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(replaced);

    await expect(
      service.prompt(
        'w1:p1',
        'Read this',
        [
          {
            name: 'notes.txt',
            mimeType: 'text/plain',
            data: Buffer.from('attachment').toString('base64'),
          },
        ],
        '/sessions/a.jsonl',
      ),
    ).rejects.toMatchObject({ code: 'agent_not_idle' });
    expect(herdr.prompt).not.toHaveBeenCalled();
    expect(vi.mocked(herdr.snapshot)).toHaveBeenCalledTimes(2);
    expect(await readdir(root)).toEqual([]);
  });

  it('rejects approval keys while a mapped session is idle', async () => {
    const { service, herdr } = serviceWith('idle');
    await expect(service.approvalKeys('w1:p1', ['1'])).rejects.toMatchObject({
      code: 'agent_not_blocked',
    });
    expect(herdr.sendKeys).not.toHaveBeenCalled();
  });

  it('allows terminal fallback keys while an unmapped session is idle', async () => {
    const { service, herdr } = serviceWith('idle', false);
    await service.approvalKeys('w1:p1', ['1', 'enter']);
    expect(herdr.sendKeys).toHaveBeenCalledWith('w1:p1', ['1', 'enter']);
  });
});

describe('SessionService rename', () => {
  it.each(['idle', 'working', 'done', 'error'] as const)(
    'persists a name through Pi and the Core label while %s',
    async (status) => {
      const { service, herdr } = serviceWith(status);

      await service.rename('w1:p1', '  New session name  ');

      expect(herdr.prompt).toHaveBeenCalledWith('w1:p1', '/name New session name');
      expect(herdr.rename).toHaveBeenCalledWith('w1:p1', 'New session name');
    },
  );

  it.each(['blocked', 'unknown'] as const)('rejects renaming while %s', async (status) => {
    const { service, herdr } = serviceWith(status);

    await expect(service.rename('w1:p1', 'New name')).rejects.toMatchObject({
      code: 'agent_not_ready',
    });
    expect(herdr.prompt).not.toHaveBeenCalled();
    expect(herdr.rename).not.toHaveBeenCalled();
  });

  it('rejects empty names and control characters', async () => {
    const { service, herdr } = serviceWith('idle');

    await expect(service.rename('w1:p1', '   ')).rejects.toMatchObject({
      code: 'invalid_session_name',
    });
    await expect(service.rename('w1:p1', 'line one\nline two')).rejects.toMatchObject({
      code: 'invalid_session_name',
    });
    expect(herdr.prompt).not.toHaveBeenCalled();
    expect(herdr.rename).not.toHaveBeenCalled();
  });
});

describe('SessionService changeModel', () => {
  const models: ModelInfo[] = [
    { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' },
    { provider: 'openai', id: 'gpt-test' },
  ];

  function serviceForChange(status: HerdrAgent['agent_status'] = 'idle') {
    const snapshot: HerdrSnapshot = {
      version: '0.9.5',
      protocol: 22,
      agents: [agent(status)],
      workspaces: [],
    };
    const herdr = {
      snapshot: vi.fn().mockResolvedValue(snapshot),
      fire: vi.fn().mockResolvedValue(undefined),
    } as unknown as HerdrClient;
    return {
      service: new SessionService(
        '/projects',
        herdr,
        new PiSessionStore('/sessions'),
        new SessionWorkspaceStore('/unused'),
        catalog(models),
      ),
      herdr,
    };
  }

  it('types the model before the effort so Pi clamps against the new model', async () => {
    const { service, herdr } = serviceForChange('idle');

    const { delivery } = await service.changeModel('w1:p1', {
      model: 'openrouter/anthropic/claude-sonnet-5',
      thinkingLevel: 'high',
    });
    await delivery;

    expect(vi.mocked(herdr.fire).mock.calls).toEqual([
      ['w1:p1', '/model openrouter/anthropic/claude-sonnet-5'],
      ['w1:p1', '/thinking high'],
    ]);
  });

  it('changes only the effort when no model is given', async () => {
    const { service, herdr } = serviceForChange('done');

    const { delivery } = await service.changeModel('w1:p1', { thinkingLevel: 'xhigh' });
    await delivery;

    expect(herdr.fire).toHaveBeenCalledOnce();
    expect(herdr.fire).toHaveBeenCalledWith('w1:p1', '/thinking xhigh');
  });

  it('queues a second change behind the first pane delivery', async () => {
    const { service, herdr } = serviceForChange('idle');
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(herdr.fire).mockImplementationOnce(async () => gate);

    const first = await service.changeModel('w1:p1', {
      model: 'openrouter/anthropic/claude-sonnet-5',
      thinkingLevel: 'low',
    });
    const second = await service.changeModel('w1:p1', { thinkingLevel: 'high' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Only the first command has been typed; /thinking low must finish before the
    // second request's /thinking high is typed, or Pi would clamp out of order.
    expect(vi.mocked(herdr.fire).mock.calls).toEqual([
      ['w1:p1', '/model openrouter/anthropic/claude-sonnet-5'],
    ]);

    release?.();
    await Promise.all([first.delivery, second.delivery]);
    expect(vi.mocked(herdr.fire).mock.calls).toEqual([
      ['w1:p1', '/model openrouter/anthropic/claude-sonnet-5'],
      ['w1:p1', '/thinking low'],
      ['w1:p1', '/thinking high'],
    ]);
  });

  it('rejects a model that Pi would have to resolve with its own picker', async () => {
    const { service, herdr } = serviceForChange('idle');

    await expect(service.changeModel('w1:p1', { model: 'sonnet' })).rejects.toMatchObject({
      code: 'unknown_model',
    });
    expect(herdr.fire).not.toHaveBeenCalled();
  });

  it('rejects a change while Pi is working or blocked', async () => {
    for (const status of ['working', 'blocked'] as const) {
      const { service, herdr } = serviceForChange(status);
      await expect(service.changeModel('w1:p1', { thinkingLevel: 'low' })).rejects.toMatchObject({
        code: 'agent_not_idle',
      });
      expect(herdr.fire).not.toHaveBeenCalled();
    }
  });

  it('rejects an empty change', async () => {
    const { service, herdr } = serviceForChange('idle');

    await expect(service.changeModel('w1:p1', {})).rejects.toMatchObject({
      code: 'invalid_model_change',
    });
    expect(herdr.fire).not.toHaveBeenCalled();
  });

  it('refuses to send a model it cannot verify against the catalog', async () => {
    const snapshot: HerdrSnapshot = {
      version: '0.9.5',
      protocol: 22,
      agents: [agent('idle')],
      workspaces: [],
    };
    const herdr = {
      snapshot: vi.fn().mockResolvedValue(snapshot),
      fire: vi.fn().mockResolvedValue(undefined),
    } as unknown as HerdrClient;
    const service = new SessionService(
      '/projects',
      herdr,
      new PiSessionStore('/sessions'),
      new SessionWorkspaceStore('/unused'),
      { list: vi.fn().mockRejectedValue(new Error('pi missing')) },
    );

    await expect(
      service.changeModel('w1:p1', { model: 'openrouter/anthropic/claude-sonnet-5' }),
    ).rejects.toMatchObject({ code: 'model_catalog_unavailable' });
    expect(herdr.fire).not.toHaveBeenCalled();
  });
});

describe('SessionService structured commands', () => {
  const models: ModelInfo[] = [{ provider: 'openrouter', id: 'anthropic/claude-sonnet-5' }];

  async function commandService(status: HerdrAgent['agent_status'] = 'idle') {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-command-service-'));
    tempDirs.push(root);
    const cwd = join(root, 'project');
    const agentDir = join(root, 'agent');
    await mkdir(join(cwd, '.pi', 'prompts'), { recursive: true });
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(cwd, '.pi', 'prompts', 'review.md'), 'Review this change.\n');
    const piAgent = { ...agent(status), cwd, foreground_cwd: cwd };
    const herdr = {
      snapshot: vi.fn().mockResolvedValue({
        version: '0.9.5',
        protocol: 22,
        agents: [piAgent],
        workspaces: [],
      } satisfies HerdrSnapshot),
      prompt: vi.fn().mockResolvedValue(undefined),
      fire: vi.fn().mockResolvedValue(undefined),
      rename: vi.fn().mockResolvedValue(undefined),
    } as unknown as HerdrClient;
    const service = new SessionService(
      '/projects',
      herdr,
      new PiSessionStore('/sessions'),
      new SessionWorkspaceStore('/unused'),
      catalog(models),
      undefined,
      new PiCommandCatalog(agentDir),
    );
    return { service, herdr, cwd };
  }

  it('discovers builtins and project templates for a session', async () => {
    const { service } = await commandService();
    const commands = await service.commands('w1:p1');
    expect(commands.find((command) => command.name === 'compact')).toMatchObject({
      policy: 'confirm',
    });
    expect(commands.find((command) => command.name === 'review')).toMatchObject({
      source: 'prompt',
      policy: 'run',
    });
  });

  it('runs /name through the validated rename path', async () => {
    const { service, herdr } = await commandService();
    await service.runCommand('w1:p1', { name: 'name', argument: 'Renamed via palette' });
    expect(herdr.prompt).toHaveBeenCalledWith('w1:p1', '/name Renamed via palette');
    expect(herdr.rename).toHaveBeenCalledWith('w1:p1', 'Renamed via palette');
  });

  it('requires confirmation for compact and sends it on the per-pane chain', async () => {
    const { service, herdr } = await commandService();
    await expect(
      service.runCommand('w1:p1', { name: 'compact', argument: 'focus on bugs' }),
    ).rejects.toMatchObject({ code: 'confirmation_required' });
    expect(herdr.fire).not.toHaveBeenCalled();

    const { delivery } = await service.runCommand('w1:p1', {
      name: 'compact',
      argument: 'focus on bugs',
      confirm: true,
    });
    await delivery;
    expect(herdr.fire).toHaveBeenCalledWith('w1:p1', '/compact focus on bugs');
  });

  it('rejects unavailable, unknown, and malformed commands before touching Pi', async () => {
    const { service, herdr } = await commandService();
    await expect(service.runCommand('w1:p1', { name: 'share' })).rejects.toMatchObject({
      code: 'command_unavailable',
    });
    await expect(service.runCommand('w1:p1', { name: 'does-not-exist' })).rejects.toMatchObject({
      code: 'unknown_command',
    });
    await expect(
      service.runCommand('w1:p1', { name: 'name', argument: '  ' }),
    ).rejects.toMatchObject({ code: 'argument_required' });
    await expect(
      service.runCommand('w1:p1', { name: 'model', argument: 'sonnet' }),
    ).rejects.toMatchObject({ code: 'unknown_model' });
    await expect(
      service.runCommand('w1:p1', { name: 'thinking', argument: 'enormous' }),
    ).rejects.toMatchObject({ code: 'invalid_thinking_level' });
    await expect(
      service.runCommand('w1:p1', { name: 'reload', argument: 'extra' }),
    ).rejects.toMatchObject({ code: 'argument_not_supported' });
    expect(herdr.prompt).not.toHaveBeenCalled();
    expect(herdr.fire).not.toHaveBeenCalled();
    expect(herdr.rename).not.toHaveBeenCalled();
  });

  it('runs a discovered prompt template as a normal prompt', async () => {
    const { service, herdr } = await commandService();
    await service.runCommand('w1:p1', { name: 'review', argument: 'the diff' });
    expect(herdr.prompt).toHaveBeenCalledWith('w1:p1', '/review the diff');
    expect(herdr.fire).not.toHaveBeenCalled();
  });

  it('rejects commands while Pi is working or blocked', async () => {
    for (const status of ['working', 'blocked'] as const) {
      const { service, herdr } = await commandService(status);
      await expect(
        service.runCommand('w1:p1', { name: 'thinking', argument: 'low' }),
      ).rejects.toMatchObject({ code: 'agent_not_idle' });
      expect(herdr.fire).not.toHaveBeenCalled();
    }
  });
});

describe('SessionService project commands', () => {
  async function projectCommandService() {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-project-commands-'));
    tempDirs.push(root);
    const projectsRoot = join(root, 'projects');
    const project = join(projectsRoot, 'demo');
    const nested = join(project, 'nested');
    const outside = join(root, 'outside');
    const agentDir = join(root, 'agent');
    await mkdir(nested, { recursive: true });
    await mkdir(outside, { recursive: true });
    await mkdir(join(project, '.pi', 'prompts'), { recursive: true });
    await mkdir(join(project, '.agents', 'skills', 'release-notes'), { recursive: true });
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(project, '.pi', 'prompts', 'review.md'),
      [
        '---',
        'description: Review project changes',
        'argument-hint: "[focus]"',
        '---',
        'Review.',
      ].join('\n'),
    );
    await writeFile(
      join(project, '.agents', 'skills', 'release-notes', 'SKILL.md'),
      ['---', 'name: release-notes', 'description: Draft release notes', '---', '# Notes'].join(
        '\n',
      ),
    );
    const list = vi.fn((cwd: string) => new PiCommandCatalog(agentDir).list(cwd));
    const herdr = { snapshot: vi.fn() } as unknown as HerdrClient;
    const service = new SessionService(
      projectsRoot,
      herdr,
      new PiSessionStore('/sessions'),
      new SessionWorkspaceStore('/unused'),
      catalog(),
      undefined,
      { list } as unknown as PiCommandCatalog,
    );
    return { service, herdr, list, project, nested, outside };
  }

  it('discovers builtins, prompt templates, and skills for a project without Herdr Core', async () => {
    const { service, herdr, list, project } = await projectCommandService();

    const commands = await service.projectCommands(project);

    expect(list).toHaveBeenCalledWith(await realpath(project));
    expect(commands.find((command) => command.name === 'compact')).toMatchObject({
      source: 'builtin',
      policy: 'confirm',
    });
    expect(commands.find((command) => command.name === 'review')).toMatchObject({
      source: 'prompt',
      policy: 'run',
      description: 'Review project changes',
      argumentHint: '[focus]',
    });
    expect(commands.find((command) => command.name === 'skill:release-notes')).toMatchObject({
      source: 'skill',
      policy: 'run',
      description: 'Draft release notes',
    });
    expect(herdr.snapshot).not.toHaveBeenCalled();
  });

  it('rejects missing, nested, and outside-root paths without discovery', async () => {
    const { service, list, project, nested, outside } = await projectCommandService();

    await expect(service.projectCommands(join(project, 'missing'))).rejects.toMatchObject({
      code: 'project_not_found',
    });
    await expect(service.projectCommands(nested)).rejects.toMatchObject({
      code: 'invalid_project',
    });
    await expect(service.projectCommands(outside)).rejects.toMatchObject({
      code: 'invalid_project',
    });
    expect(list).not.toHaveBeenCalled();
  });
});

describe('SessionService async subagent activity', () => {
  it('pulses liveRevision when an active run status changes and repeats when idle', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-live-revision-'));
    tempDirs.push(root);
    const runsRoot = join(root, 'async-subagent-runs');
    const runId = 'run-revision';
    await mkdir(join(runsRoot, runId), { recursive: true });
    await mkdir(join(runsRoot, '.active-runs'), { recursive: true });
    await writeFile(join(runsRoot, '.active-runs', runId), '');
    const statusPath = join(runsRoot, runId, 'status.json');
    await writeFile(
      statusPath,
      JSON.stringify({ state: 'running', sessionId: '/sessions/a.jsonl', steps: [] }),
    );
    const snapshot: HerdrSnapshot = {
      version: '0.9.5',
      protocol: 22,
      agents: [agent('idle')],
      workspaces: [],
    };
    const herdr = { snapshot: vi.fn().mockResolvedValue(snapshot) } as unknown as HerdrClient;
    const service = new SessionService(
      '/projects',
      herdr,
      new PiSessionStore('/sessions'),
      new SessionWorkspaceStore('/unused'),
      catalog(),
      undefined,
      undefined,
      new SubagentRunStore(runsRoot),
    );

    const first = await service.liveRevision();
    expect(JSON.parse(first)).toEqual([
      ['w1:p1', 'idle', 1, '/sessions/a.jsonl', expect.stringContaining(runId)],
    ]);
    expect(await service.liveRevision()).toBe(first);

    await writeFile(
      statusPath,
      JSON.stringify({
        state: 'running',
        sessionId: '/sessions/a.jsonl',
        currentStep: 0,
        steps: [{ label: 'Updated step', status: 'running' }],
      }),
    );
    const updated = await service.liveRevision();
    expect(updated).not.toBe(first);
    expect(JSON.parse(updated)).toEqual([
      ['w1:p1', 'idle', 1, '/sessions/a.jsonl', expect.stringContaining(runId)],
    ]);
  });

  it('changes liveRevision when the alphabetically-first of more than ten active runs advances', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-live-revision-many-'));
    tempDirs.push(root);
    const runsRoot = join(root, 'async-subagent-runs');
    await mkdir(join(runsRoot, '.active-runs'), { recursive: true });
    const ids = Array.from(
      { length: 12 },
      (_, index) => `run-${String(index + 1).padStart(2, '0')}`,
    );
    for (const runId of ids) {
      await mkdir(join(runsRoot, runId), { recursive: true });
      await writeFile(
        join(runsRoot, runId, 'status.json'),
        JSON.stringify({ state: 'running', sessionId: '/sessions/a.jsonl', steps: [] }),
      );
      await writeFile(join(runsRoot, '.active-runs', runId), '');
    }
    const snapshot: HerdrSnapshot = {
      version: '0.9.5',
      protocol: 22,
      agents: [agent('idle')],
      workspaces: [],
    };
    const herdr = { snapshot: vi.fn().mockResolvedValue(snapshot) } as unknown as HerdrClient;
    const service = new SessionService(
      '/projects',
      herdr,
      new PiSessionStore('/sessions'),
      new SessionWorkspaceStore('/unused'),
      catalog(),
      undefined,
      undefined,
      new SubagentRunStore(runsRoot),
    );

    const first = await service.liveRevision();
    const firstFingerprint = (JSON.parse(first) as string[][])[0]?.[4] ?? '';
    expect(firstFingerprint.split('|')).toHaveLength(ids.length);
    expect(firstFingerprint).toContain('run-01');

    await writeFile(
      join(runsRoot, 'run-01', 'status.json'),
      JSON.stringify({
        state: 'completed',
        sessionId: '/sessions/a.jsonl',
        steps: [{ label: 'Finished with a longer status payload', status: 'completed' }],
      }),
    );

    const updated = await service.liveRevision();
    expect(updated).not.toBe(first);
    const updatedFingerprint = (JSON.parse(updated) as string[][])[0]?.[4] ?? '';
    expect(updatedFingerprint).toContain('run-01');
  });
});

describe('bootstrap repository labels', () => {
  it('uses managed workspace metadata instead of opaque worktree directory names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-repository-label-'));
    tempDirs.push(root);
    await mkdir(join(root, 'demo'), { recursive: true });
    const historical: SessionSummary = {
      id: 'history:old',
      kind: 'history',
      sessionId: 'session-old',
      path: '/sessions/old.jsonl',
      name: 'Session A',
      cwd: '/opaque/worktree-id',
      preview: '',
      messageCount: 0,
      modified: '2026-01-01T00:00:00.000Z',
    };
    const store = {
      listHistory: vi.fn().mockResolvedValue([
        {
          ...historical,
          id: 'history:a',
          sessionId: 'session-a',
          path: '/sessions/a.jsonl',
        },
        historical,
      ]),
    } as unknown as PiSessionStore;
    const workspaces = {
      get: vi.fn().mockResolvedValue({ repositoryRoot: join(root, 'demo') }),
    } as unknown as SessionWorkspaceStore;
    const snapshot: HerdrSnapshot = {
      version: '0.9.5',
      protocol: 22,
      agents: [agent('idle')],
      workspaces: [],
    };
    const herdr = { snapshot: vi.fn().mockResolvedValue(snapshot) } as unknown as HerdrClient;
    const service = new SessionService(root, herdr, store, workspaces, catalog());

    const bootstrap = await service.bootstrap();

    expect(bootstrap.liveSessions[0]?.repositoryName).toBe('demo');
    expect(bootstrap.historicalSessions[0]?.repositoryName).toBe('demo');
    expect(workspaces.get).toHaveBeenCalledWith('session-a');
    expect(workspaces.get).toHaveBeenCalledWith('session-old');
  });

  it('excludes live sessions from history by path and stable session ID', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-live-history-'));
    tempDirs.push(root);
    await mkdir(join(root, 'demo'), { recursive: true });
    const historical = ['a', 'b', 'archived'].map((sessionId): SessionSummary => ({
      id: `history:${sessionId}`,
      kind: 'history',
      sessionId: `session-${sessionId}`,
      path: `/sessions/${sessionId}.jsonl`,
      name: `Session ${sessionId}`,
      cwd: '/projects/demo',
      preview: '',
      messageCount: 0,
      modified: '2026-01-01T00:00:00.000Z',
    }));
    const store = {
      listHistory: vi.fn().mockResolvedValue(historical),
    } as unknown as PiSessionStore;
    const idOnlyAgent = {
      ...agent('done'),
      pane_id: 'w1:p2',
      agent_session: {
        agent: 'pi',
        source: 'herdr-core:pi',
        kind: 'id' as const,
        value: 'session-b',
      },
    };
    const snapshot: HerdrSnapshot = {
      version: '0.9.5',
      protocol: 22,
      agents: [agent('idle'), idOnlyAgent],
      workspaces: [],
    };
    const herdr = { snapshot: vi.fn().mockResolvedValue(snapshot) } as unknown as HerdrClient;
    const workspaces = {
      get: vi.fn().mockResolvedValue(undefined),
    } as unknown as SessionWorkspaceStore;
    const service = new SessionService(root, herdr, store, workspaces, catalog());

    const bootstrap = await service.bootstrap();

    expect(bootstrap.liveSessions.map((session) => session.paneId)).toEqual(['w1:p1', 'w1:p2']);
    expect(bootstrap.historicalSessions.map((session) => session.path)).toEqual([
      '/sessions/archived.jsonl',
    ]);
  });
});

describe('SessionService create initial input', () => {
  const models: ModelInfo[] = [{ provider: 'openrouter', id: 'anthropic/claude-sonnet-5' }];

  async function createFixture(
    options: {
      status?: HerdrAgent['agent_status'];
      promptError?: Error;
      fireError?: Error;
      commandCatalog?: PiCommandCatalog;
    } = {},
  ) {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-create-'));
    tempDirs.push(root);
    const projectsRoot = join(root, 'projects');
    const project = join(projectsRoot, 'demo');
    const agentDir = join(root, 'agent');
    await mkdir(project, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const started = {
      ...agent(options.status ?? 'idle'),
      cwd: project,
      foreground_cwd: project,
    };
    const herdr = {
      snapshot: vi.fn().mockResolvedValue({
        version: '0.9.5',
        protocol: 22,
        agents: [started],
        workspaces: [],
      } satisfies HerdrSnapshot),
      startSession: vi.fn().mockResolvedValue({ paneId: started.pane_id, agent: started }),
      prompt: options.promptError
        ? vi.fn().mockRejectedValue(options.promptError)
        : vi.fn().mockResolvedValue(undefined),
      fire: options.fireError
        ? vi.fn().mockRejectedValue(options.fireError)
        : vi.fn().mockResolvedValue(undefined),
      rename: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as HerdrClient;
    const workspaces = {
      create: vi.fn().mockResolvedValue({ worktreePath: project }),
      cwd: vi.fn().mockReturnValue(project),
      rollback: vi.fn().mockResolvedValue(undefined),
    } as unknown as SessionWorkspaceStore;
    const service = new SessionService(
      projectsRoot,
      herdr,
      new PiSessionStore('/sessions'),
      workspaces,
      catalog(models),
      undefined,
      options.commandCatalog ?? new PiCommandCatalog(agentDir),
    );
    return { service, herdr, workspaces, project };
  }

  it('rejects invalid prompts and commands before creating a workspace or terminal', async () => {
    const { service, herdr, workspaces, project } = await createFixture();
    const cases: Array<{ input: Parameters<SessionService['create']>[0]; code: string }> = [
      { input: { cwd: project, initialPrompt: '/share' }, code: 'command_requires_command_route' },
      { input: { cwd: project, initialPrompt: '  !id' }, code: 'shell_command_not_allowed' },
      {
        input: {
          cwd: project,
          initialPrompt: 'plain text',
          initialCommand: { name: 'name', argument: 'Both' },
        },
        code: 'invalid_request',
      },
      { input: { cwd: project, initialCommand: { name: 'quit' } }, code: 'command_unavailable' },
      { input: { cwd: project, initialCommand: { name: 'mystery' } }, code: 'unknown_command' },
      {
        input: { cwd: project, initialCommand: { name: 'compact' } },
        code: 'confirmation_required',
      },
      {
        input: { cwd: project, initialCommand: { name: 'name', argument: '  ' } },
        code: 'argument_required',
      },
      {
        input: { cwd: project, initialCommand: { name: 'name', argument: 'a'.repeat(101) } },
        code: 'invalid_session_name',
      },
      {
        input: { cwd: project, initialCommand: { name: 'thinking', argument: 'enormous' } },
        code: 'invalid_thinking_level',
      },
      {
        input: { cwd: project, initialCommand: { name: 'model', argument: 'sonnet' } },
        code: 'unknown_model',
      },
      {
        input: { cwd: project, initialCommand: { name: 'reload', argument: 'extra' } },
        code: 'argument_not_supported',
      },
      {
        input: { cwd: project, initialCommand: { name: 'bad/name' } },
        code: 'invalid_command',
      },
    ];

    for (const { input, code } of cases) {
      await expect(service.create(input)).rejects.toMatchObject({ code });
    }
    expect(workspaces.create).not.toHaveBeenCalled();
    expect(herdr.startSession).not.toHaveBeenCalled();
    expect(herdr.prompt).not.toHaveBeenCalled();
    expect(herdr.fire).not.toHaveBeenCalled();
  });

  it.each(['idle', 'done', 'error'] as const)(
    'sends a plain initial prompt after startup while %s',
    async (status) => {
      const { service, herdr, workspaces, project } = await createFixture({ status });

      const result = await service.create({ cwd: project, initialPrompt: '  Start working  ' });

      expect(result).toEqual({ paneId: 'w1:p1' });
      expect(herdr.prompt).toHaveBeenCalledWith('w1:p1', 'Start working');
      expect(herdr.close).not.toHaveBeenCalled();
      expect(workspaces.rollback).not.toHaveBeenCalled();
    },
  );

  it('runs a structured initial command through the live command path', async () => {
    const { service, herdr, workspaces, project } = await createFixture();

    await service.create({
      cwd: project,
      initialCommand: { name: 'name', argument: 'Palette session' },
    });

    expect(herdr.prompt).toHaveBeenCalledWith('w1:p1', '/name Palette session');
    expect(herdr.rename).toHaveBeenCalledWith('w1:p1', 'Palette session');
    expect(herdr.close).not.toHaveBeenCalled();
    expect(workspaces.rollback).not.toHaveBeenCalled();
  });

  it('returns background delivery for a confirmed compact initial command', async () => {
    const { service, herdr, project } = await createFixture();

    const { delivery } = await service.create({
      cwd: project,
      initialCommand: { name: 'compact', argument: 'keep decisions', confirm: true },
    });
    await delivery;

    expect(herdr.fire).toHaveBeenCalledWith('w1:p1', '/compact keep decisions');
  });

  it.each(['blocked', 'unknown'] as const)(
    'closes the new pane and rolls back when the terminal is %s',
    async (status) => {
      const { service, herdr, workspaces, project } = await createFixture({ status });

      await expect(service.create({ cwd: project, initialPrompt: 'hello' })).rejects.toMatchObject({
        code: 'agent_not_idle',
      });

      const sessionId = vi.mocked(workspaces.create).mock.calls[0]?.[0];
      expect(herdr.prompt).not.toHaveBeenCalled();
      expect(herdr.close).toHaveBeenCalledWith('w1:p1');
      expect(workspaces.rollback).toHaveBeenCalledWith(sessionId);
    },
  );

  it('re-checks the command catalog after startup before typing anything', async () => {
    const command = {
      name: 'review',
      description: 'Review',
      source: 'prompt' as const,
      policy: 'run' as const,
    };
    const commandCatalog = {
      find: vi.fn().mockResolvedValueOnce(command).mockResolvedValueOnce(undefined),
    } as unknown as PiCommandCatalog;
    const { service, herdr, workspaces, project } = await createFixture({ commandCatalog });

    await expect(
      service.create({ cwd: project, initialCommand: { name: 'review' } }),
    ).rejects.toMatchObject({ code: 'unknown_command' });
    expect(herdr.prompt).not.toHaveBeenCalled();
    expect(herdr.close).toHaveBeenCalledWith('w1:p1');
    expect(workspaces.rollback).toHaveBeenCalled();
  });

  it('closes the new pane and rolls back when command delivery fails', async () => {
    const { service, herdr, workspaces, project } = await createFixture({
      promptError: new Error('send failed'),
    });

    await expect(
      service.create({
        cwd: project,
        initialCommand: { name: 'name', argument: 'Palette session' },
      }),
    ).rejects.toThrow('send failed');

    expect(herdr.close).toHaveBeenCalledWith('w1:p1');
    expect(workspaces.rollback).toHaveBeenCalled();
  });

  it('leaves the session live when a background initial command delivery fails', async () => {
    const { service, herdr, workspaces, project } = await createFixture({
      fireError: new Error('fire failed'),
    });

    const { delivery } = await service.create({
      cwd: project,
      initialCommand: { name: 'compact', confirm: true },
    });
    await expect(delivery).rejects.toThrow('fire failed');

    expect(herdr.fire).toHaveBeenCalledWith('w1:p1', '/compact');
    expect(herdr.close).not.toHaveBeenCalled();
    expect(workspaces.rollback).not.toHaveBeenCalled();
  });

  it('surfaces workspace_cleanup_failed when post-start cleanup fails', async () => {
    const { service, herdr, workspaces, project } = await createFixture({
      promptError: new Error('send failed'),
    });
    vi.mocked(workspaces.rollback).mockRejectedValue(new Error('workspace busy'));

    await expect(service.create({ cwd: project, initialPrompt: 'hello' })).rejects.toMatchObject({
      code: 'workspace_cleanup_failed',
    });
    expect(herdr.close).toHaveBeenCalledWith('w1:p1');
    expect(workspaces.rollback).toHaveBeenCalled();
  });

  it('still rolls back the workspace when closing the failed pane rejects', async () => {
    const { service, herdr, workspaces, project } = await createFixture({
      promptError: new Error('send failed'),
    });
    vi.mocked(herdr.close).mockRejectedValue(new Error('pane gone'));

    await expect(service.create({ cwd: project, initialPrompt: 'hello' })).rejects.toMatchObject({
      code: 'workspace_cleanup_failed',
    });
    const sessionId = vi.mocked(workspaces.create).mock.calls[0]?.[0];
    expect(herdr.close).toHaveBeenCalledWith('w1:p1');
    expect(workspaces.rollback).toHaveBeenCalledWith(sessionId);
  });
});

describe('project boundaries', () => {
  it('allows immediate children and rejects nested directories', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-projects-'));
    tempDirs.push(root);
    await mkdir(join(root, 'one', 'nested'), { recursive: true });
    await writeFile(join(root, 'one', 'nested', '.gitignore'), 'nested/\n');
    await exec('git', ['init', '--quiet', join(root, 'one')]);
    await exec('git', ['-C', join(root, 'one'), 'config', 'user.email', 'tests@example.invalid']);
    await exec('git', ['-C', join(root, 'one'), 'config', 'user.name', 'Hurrdurr Tests']);
    await exec('git', ['-C', join(root, 'one'), 'add', '.']);
    await exec('git', ['-C', join(root, 'one'), 'commit', '--quiet', '-m', 'base']);
    const herdr = {
      startSession: vi.fn().mockResolvedValue({ paneId: 'w1:p1', agent: agent('idle') }),
    } as unknown as HerdrClient;
    const service = new SessionService(
      root,
      herdr,
      new PiSessionStore('/sessions'),
      new SessionWorkspaceStore(join(root, 'state')),
      catalog(),
    );

    await service.create({ cwd: join(root, 'one') });
    expect(herdr.startSession).toHaveBeenCalledOnce();
    expect(herdr.startSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: expect.any(String) }),
    );
    await expect(service.create({ cwd: join(root, 'one', 'nested') })).rejects.toMatchObject({
      code: 'invalid_project',
    });
  });
});

describe('live mutation guards', () => {
  function sessionAgent(paneId: string, path: string): HerdrAgent {
    return {
      ...agent('idle'),
      pane_id: paneId,
      agent_session: { agent: 'pi', source: 'herdr-core:pi', kind: 'path', value: path },
    };
  }

  function serviceWithAgents(agents: HerdrAgent[], store: PiSessionStore, workspaces: unknown) {
    const herdr = {
      snapshot: vi.fn().mockResolvedValue({
        version: 'herdr-core',
        protocol: 1,
        agents,
        workspaces: [],
      } satisfies HerdrSnapshot),
      prompt: vi.fn().mockResolvedValue(undefined),
      startSession: vi.fn(),
    } as unknown as HerdrClient;
    return {
      service: new SessionService(
        '/projects',
        herdr,
        store,
        workspaces as SessionWorkspaceStore,
        catalog(),
      ),
      herdr,
    };
  }

  it('rejects a prompt when the pane now hosts a different session', async () => {
    const { service, herdr } = serviceWithAgents(
      [sessionAgent('w1:p1', '/sessions/current.jsonl')],
      new PiSessionStore('/sessions'),
      {},
    );

    await expect(
      service.prompt('w1:p1', 'hello', [], '/sessions/expected.jsonl'),
    ).rejects.toMatchObject({ code: 'session_changed' });
    expect(herdr.prompt).not.toHaveBeenCalled();
  });

  it('rejects a prompt when two panes report the expected session', async () => {
    const path = '/sessions/duplicated.jsonl';
    const { service, herdr } = serviceWithAgents(
      [sessionAgent('w1:p1', path), sessionAgent('w1:p2', path)],
      new PiSessionStore('/sessions'),
      {},
    );

    await expect(service.prompt('w1:p1', 'hello', [], path)).rejects.toMatchObject({
      code: 'ambiguous_session',
    });
    expect(herdr.prompt).not.toHaveBeenCalled();
  });

  it('rejects resuming a session that is already live', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-already-live-'));
    tempDirs.push(root);
    const sessions = join(root, 'sessions');
    const project = join(root, 'project');
    const group = join(sessions, '--demo--');
    await mkdir(group, { recursive: true });
    await mkdir(project, { recursive: true });
    const sessionPath = join(group, 'live-session.jsonl');
    await writeFile(
      sessionPath,
      `${JSON.stringify({ type: 'session', version: 3, id: 'live-session', timestamp: '2026-01-01T00:00:00.000Z', cwd: project })}\n`,
    );
    const { service } = serviceWithAgents(
      [sessionAgent('w1:p1', sessionPath)],
      new PiSessionStore(sessions),
      { activate: vi.fn(), cwd: () => project },
    );

    await expect(service.resume(sessionPath)).rejects.toMatchObject({ code: 'already_live' });
  });

  it('serializes concurrent resumes so only one pane starts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-resume-race-'));
    tempDirs.push(root);
    const sessions = join(root, 'sessions');
    const project = join(root, 'project');
    const group = join(sessions, '--demo--');
    await mkdir(group, { recursive: true });
    await mkdir(project, { recursive: true });
    const sessionPath = join(group, 'race.jsonl');
    await writeFile(
      sessionPath,
      `${JSON.stringify({ type: 'session', version: 3, id: 'race', timestamp: '2026-01-01T00:00:00.000Z', cwd: project })}\n`,
    );

    let live = false;
    let starts = 0;
    const herdr = {
      // Reflects the state the first resume leaves behind, like a real Core snapshot.
      snapshot: vi.fn(async () => ({
        version: 'herdr-core',
        protocol: 1,
        agents: live ? [sessionAgent('w1:p9', sessionPath)] : [],
        workspaces: [],
      })),
      startSession: vi.fn(async () => {
        starts += 1;
        // Without serialization both resumes pass the liveness check during this wait.
        await new Promise((resolve) => setTimeout(resolve, 25));
        live = true;
        return { paneId: 'w1:p9' };
      }),
    } as unknown as HerdrClient;
    const service = new SessionService(
      '/projects',
      herdr,
      new PiSessionStore(sessions),
      {
        activate: vi.fn(async () => ({})),
        cwd: () => project,
      } as unknown as SessionWorkspaceStore,
      catalog(),
    );

    const results = await Promise.allSettled([
      service.resume(sessionPath),
      service.resume(sessionPath),
    ]);

    // Which caller acquires the lock first is not deterministic, so assert the outcome
    // shape rather than result order.
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toMatchObject([
      { reason: { code: 'already_live' } },
    ]);
    expect(starts).toBe(1);
  });

  it('does not read a symlinked session file that escapes Pi storage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-symlink-'));
    tempDirs.push(root);
    const sessions = join(root, 'sessions');
    const group = join(sessions, '--demo--');
    await mkdir(group, { recursive: true });
    const realPath = join(group, 'real.jsonl');
    const outsidePath = join(root, 'outside.jsonl');
    const linkPath = join(group, 'escape.jsonl');
    const record = (id: string, text: string) =>
      `${JSON.stringify({ type: 'session', version: 3, id, timestamp: '2026-01-01T00:00:00.000Z', cwd: '/projects/demo' })}\n${JSON.stringify({ type: 'message', id: `${id}-m`, parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: text, timestamp: 1 } })}\n`;
    await writeFile(realPath, record('real', 'inside content'));
    await writeFile(outsidePath, record('outside', 'outside secret'));
    await symlink(outsidePath, linkPath);

    const { service } = serviceWithAgents(
      [sessionAgent('w1:p1', realPath), sessionAgent('w1:p2', linkPath)],
      new PiSessionStore(sessions),
      {},
    );

    const inside = await service.liveDetail('w1:p1');
    const escaped = await service.liveDetail('w1:p2');

    expect(inside.items.length).toBeGreaterThan(0);
    // The transcript body is never read through an escaping symlink. Residual exposure:
    // history scanning still follows the link, so a planted symlink can leak the first
    // user message as a summary preview/name. That requires write access inside Pi's own
    // session storage, which is outside this endpoint's trust boundary.
    expect(escaped.items).toEqual([]);
  });
});

describe('SessionService cleanupSessions', () => {
  async function cleanupFixture() {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-cleanup-'));
    tempDirs.push(root);
    const sessions = join(root, 'sessions');
    const group = join(sessions, '--demo--');
    await mkdir(group, { recursive: true });
    const writeSession = async (name: string, id = name) => {
      const path = join(group, `${name}.jsonl`);
      await writeFile(
        path,
        `${JSON.stringify({ type: 'session', version: 3, id, timestamp: '2026-01-01T00:00:00.000Z', cwd: '/projects/demo' })}\n`,
      );
      return path;
    };
    let liveAgents: HerdrAgent[] = [];
    const herdr = {
      snapshot: vi.fn(async () => ({
        version: 'herdr-core',
        protocol: 1,
        agents: liveAgents,
        workspaces: [],
      })),
    } as unknown as HerdrClient;
    const workspaceEntries = new Map<string, unknown>();
    const removed: Array<{ sessionId: string; discard: boolean }> = [];
    let refuseWorkspace:
      ((sessionId: string, discard: boolean) => ServiceError | undefined) | undefined;
    const workspaces = {
      get: vi.fn(async (sessionId: string) => workspaceEntries.get(sessionId)),
      remove: vi.fn(async (sessionId: string, discard = false) => {
        const refusal = refuseWorkspace?.(sessionId, discard);
        if (refusal) throw refusal;
        removed.push({ sessionId, discard });
      }),
    } as unknown as SessionWorkspaceStore;
    const store = new PiSessionStore(sessions);
    const service = new SessionService('/projects', herdr, store, workspaces, catalog());
    return {
      root,
      sessions,
      group,
      writeSession,
      store,
      service,
      workspaces,
      workspaceEntries,
      removed,
      setLiveAgents: (agents: HerdrAgent[]) => {
        liveAgents = agents;
      },
      refuseWorkspace: (
        refusal: (sessionId: string, discard: boolean) => ServiceError | undefined,
      ) => {
        refuseWorkspace = refusal;
      },
    };
  }

  it('rejects empty and over-limit batches before validating paths', async () => {
    const { service, store } = await cleanupFixture();
    const validate = vi.spyOn(store, 'validatePath');

    await expect(service.cleanupSessions([])).rejects.toMatchObject({ code: 'invalid_request' });
    const overLimit = Array.from(
      { length: MAX_SESSION_CLEANUP + 1 },
      (_, index) => `/sessions/${index}.jsonl`,
    );
    await expect(service.cleanupSessions(overLimit)).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(validate).not.toHaveBeenCalled();
  });

  it('rejects any invalid or escaping path before deleting sessions in the batch', async () => {
    const { root, writeSession, service, store, group } = await cleanupFixture();
    const first = await writeSession('first');
    const second = await writeSession('second');
    const outside = join(root, 'outside.jsonl');
    await writeFile(outside, '');
    const notJsonl = join(group, 'notes.txt');
    await writeFile(notJsonl, 'notes');
    const escape = join(group, 'escape.jsonl');
    await symlink(outside, escape);
    const remove = vi.spyOn(store, 'remove');

    for (const invalid of [outside, notJsonl, escape]) {
      await expect(service.cleanupSessions([first, invalid, second])).rejects.toMatchObject({
        code: 'invalid_session_path',
      });
      await expect(stat(first)).resolves.toBeDefined();
      await expect(stat(second)).resolves.toBeDefined();
    }
    expect(remove).not.toHaveBeenCalled();
  });

  it('deletes valid sessions and artifacts while skipping missing paths', async () => {
    const { group, writeSession, service } = await cleanupFixture();
    const first = await writeSession('first');
    const second = await writeSession('second');
    const artifacts = join(group, 'first');
    await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, 'run.txt'), 'artifact');
    const missing = join(group, 'missing.jsonl');

    const result = await service.cleanupSessions([first, missing, second]);

    expect(result).toEqual({
      deleted: [first, second],
      skipped: [
        { path: missing, code: 'session_not_found', message: 'Pi session file not found.' },
      ],
    });
    await expect(stat(first)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(second)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(artifacts)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('processes duplicate and symlinked equivalent paths only once', async () => {
    const { group, writeSession, service, store } = await cleanupFixture();
    const real = await writeSession('real');
    const alias = join(group, 'alias.jsonl');
    await symlink(real, alias);
    const remove = vi.spyOn(store, 'remove');

    const result = await service.cleanupSessions([real, alias, real]);

    expect(result).toEqual({ deleted: [real], skipped: [] });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(real);
  });

  it('skips a live session and keeps processing later sessions', async () => {
    const { writeSession, service, setLiveAgents } = await cleanupFixture();
    const live = await writeSession('live');
    const other = await writeSession('other');
    setLiveAgents([
      {
        ...agent('idle'),
        pane_id: 'w1:p7',
        agent_session: { agent: 'pi', source: 'herdr:pi', kind: 'path', value: live },
      },
    ]);

    const result = await service.cleanupSessions([live, other]);

    expect(result.deleted).toEqual([other]);
    expect(result.skipped).toMatchObject([{ path: live, code: 'session_active' }]);
    await expect(stat(live)).resolves.toBeDefined();
    await expect(stat(other)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('skips refused workspaces and forwards discard on a retry', async () => {
    const { writeSession, service, workspaceEntries, removed, refuseWorkspace } =
      await cleanupFixture();
    const blocked = await writeSession('blocked');
    const clean = await writeSession('clean');
    workspaceEntries.set('blocked', {});
    refuseWorkspace((sessionId, discard) =>
      sessionId === 'blocked' && !discard
        ? new ServiceError(409, 'unmerged_session_changes', 'This session has unmerged commits.')
        : undefined,
    );

    const firstPass = await service.cleanupSessions([blocked, clean]);

    expect(firstPass).toEqual({
      deleted: [clean],
      skipped: [
        {
          path: blocked,
          code: 'unmerged_session_changes',
          message: 'This session has unmerged commits.',
        },
      ],
    });
    expect(removed).toEqual([]);
    await expect(stat(blocked)).resolves.toBeDefined();
    await expect(stat(clean)).rejects.toMatchObject({ code: 'ENOENT' });

    const secondPass = await service.cleanupSessions([blocked], true);

    expect(secondPass).toEqual({ deleted: [blocked], skipped: [] });
    expect(removed).toEqual([{ sessionId: 'blocked', discard: true }]);
    await expect(stat(blocked)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('PiSessionStore path validation', () => {
  it('accepts JSONL beneath the session root and rejects outside files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-sessions-'));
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
