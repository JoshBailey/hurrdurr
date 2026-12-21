import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ModelInfo, UpdatePiSettingsInput } from '../shared/types';
import { PiSettingsStore } from './pi-settings';
import type { ModelCatalog } from './session-service';

const catalogModels: ModelInfo[] = [
  { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' },
  { provider: 'openrouter', id: 'z-ai/glm-latest' },
  { provider: 'anthropic', id: 'claude-sonnet-5' },
  { provider: 'openrouter', id: 'shared-model' },
  { provider: 'anthropic', id: 'shared-model' },
];
const models: ModelCatalog = { list: async () => [] };
const catalog: ModelCatalog = { list: async () => catalogModels };

let agentDir: string;

beforeEach(async () => {
  agentDir = await mkdtemp(join(tmpdir(), 'hurrdurr-pi-settings-'));
});

afterEach(async () => {
  await rm(agentDir, { recursive: true, force: true });
});

function store(): PiSettingsStore {
  return new PiSettingsStore(agentDir, models);
}

function catalogStore(catalogOverride: ModelCatalog = catalog): PiSettingsStore {
  return new PiSettingsStore(agentDir, catalogOverride);
}

describe('PiSettingsStore.read', () => {
  it('returns empty defaults and info when settings.json is missing', async () => {
    await expect(store().read()).resolves.toEqual({
      defaults: { model: null, thinkingLevel: null },
      info: { entries: [] },
    });
  });

  it('projects subagents and keeps remaining top-level keys in file order', async () => {
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({
        theme: 'dark',
        packages: ['npm:pi-subagents'],
        defaultProvider: 'openrouter',
        retry: { provider: { timeoutMs: 5000 } },
        defaultModel: 'z-ai/glm-latest',
        openaiApiKey: 'sk-openai-raw-secret',
        searxngHeaders: { 'CF-Access-Client-Secret': 'cf-access-raw-secret' },
        cloudflare: { cloudflareApiToken: 'cf-token-raw-secret' },
        helperCommand: '!op read op://vault/helper',
        defaultThinkingLevel: 'low',
        subagents: {
          defaultModel: ' anthropic/claude-sonnet-5 ',
          defaultProvider: 'openrouter',
          defaultThinking: 'high',
          maxThinking: 'xhigh',
          disableThinking: false,
          modelScope: 'all',
          agentOverrides: {
            reviewer: {
              model: 'anthropic/claude-sonnet-5',
              defaultProvider: 'openrouter',
              thinking: false,
              disabled: true,
              tools: ['read', 'bash'],
            },
            architect: {
              model: 'z-ai/glm-latest',
              defaultProvider: 'openrouter',
              thinking: 'medium',
            },
            scribe: 'inherit',
          },
        },
      }),
    );

    const result = await store().read();

    expect(result.defaults).toEqual({ model: 'openrouter/z-ai/glm-latest', thinkingLevel: 'low' });
    expect(result.info.subagents).toEqual({
      defaultModel: 'anthropic/claude-sonnet-5',
      defaultProvider: 'openrouter',
      defaultThinking: 'high',
      maxThinking: 'xhigh',
      disableThinking: false,
      overrides: [
        {
          agent: 'architect',
          model: 'z-ai/glm-latest',
          defaultProvider: 'openrouter',
          thinking: 'medium',
          extra: [],
        },
        {
          agent: 'reviewer',
          model: 'anthropic/claude-sonnet-5',
          defaultProvider: 'openrouter',
          thinking: false,
          extra: [
            { key: 'disabled', value: true },
            { key: 'tools', value: ['read', 'bash'] },
          ],
        },
        {
          agent: 'scribe',
          model: null,
          defaultProvider: null,
          thinking: null,
          extra: [{ key: 'value', value: 'inherit' }],
        },
      ],
      extra: [{ key: 'modelScope', value: 'all' }],
    });
    expect(result.info.entries).toEqual([
      { key: 'theme', value: 'dark' },
      { key: 'packages', value: ['npm:pi-subagents'] },
      { key: 'retry', value: { provider: { timeoutMs: 5000 } } },
      { key: 'openaiApiKey', value: '[redacted]' },
      { key: 'searxngHeaders', value: { 'CF-Access-Client-Secret': '[redacted]' } },
      { key: 'cloudflare', value: { cloudflareApiToken: '[redacted]' } },
      { key: 'helperCommand', value: '[redacted]' },
    ]);

    const serialized = JSON.stringify(result);
    for (const secret of [
      'sk-openai-raw-secret',
      'cf-access-raw-secret',
      'cf-token-raw-secret',
      '!op read',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('leaves a non-object subagents value in entries', async () => {
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({
        theme: 'dark',
        defaultProvider: 'openrouter',
        defaultModel: 'z-ai/glm-latest',
        subagents: ['disabled'],
      }),
    );

    const result = await store().read();

    expect(result.info.subagents).toBeUndefined();
    expect(result.info.entries).toEqual([
      { key: 'theme', value: 'dark' },
      { key: 'subagents', value: ['disabled'] },
    ]);
  });

  it('preserves false thinking settings and default subagents fields', async () => {
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({
        subagents: { defaultThinking: false, disableThinking: true },
      }),
    );

    const result = await store().read();

    expect(result.info.subagents).toEqual({
      defaultModel: null,
      defaultProvider: null,
      defaultThinking: false,
      maxThinking: null,
      disableThinking: true,
      overrides: [],
      extra: [],
    });
  });
});

describe('PiSettingsStore.update subagents', () => {
  it('updates and clears subagent defaults while preserving unrelated keys and redacted values', async () => {
    const settingsPath = join(agentDir, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({
        theme: 'dark',
        packages: ['npm:pi-subagents'],
        defaultProvider: 'openrouter',
        defaultModel: 'z-ai/glm-latest',
        defaultThinkingLevel: 'low',
        openaiApiKey: 'sk-openai-raw-secret',
        helperCommand: '!op read op://vault/helper',
        subagents: {
          modelScope: 'all',
          commandSource: '!op read op://vault/subagent',
          apiToken: 'subagent-raw-secret',
          agentOverrides: {
            reviewer: { model: 'anthropic/claude-sonnet-5', disabled: true },
          },
        },
      }),
    );

    const result = await catalogStore().update({
      subagents: {
        defaultModel: 'anthropic/claude-sonnet-5',
        defaultProvider: 'openrouter',
        defaultThinking: 'high',
        maxThinking: 'xhigh',
        disableThinking: true,
      },
    });

    expect(result.defaults).toEqual({
      model: 'openrouter/z-ai/glm-latest',
      thinkingLevel: 'low',
    });
    expect(result.info).toEqual({
      subagents: {
        defaultModel: 'anthropic/claude-sonnet-5',
        defaultProvider: 'openrouter',
        defaultThinking: 'high',
        maxThinking: 'xhigh',
        disableThinking: true,
        overrides: [
          {
            agent: 'reviewer',
            model: 'anthropic/claude-sonnet-5',
            defaultProvider: null,
            thinking: null,
            extra: [{ key: 'disabled', value: true }],
          },
        ],
        extra: [
          { key: 'modelScope', value: 'all' },
          { key: 'commandSource', value: '[redacted]' },
          { key: 'apiToken', value: '[redacted]' },
        ],
      },
      entries: [
        { key: 'theme', value: 'dark' },
        { key: 'packages', value: ['npm:pi-subagents'] },
        { key: 'openaiApiKey', value: '[redacted]' },
        { key: 'helperCommand', value: '[redacted]' },
      ],
    });
    const serialized = JSON.stringify(result);
    for (const secret of ['sk-openai-raw-secret', '!op read', 'subagent-raw-secret']) {
      expect(serialized).not.toContain(secret);
    }

    const saved = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(saved.theme).toBe('dark');
    expect(saved.packages).toEqual(['npm:pi-subagents']);
    expect(saved.openaiApiKey).toBe('sk-openai-raw-secret');
    expect(saved.helperCommand).toBe('!op read op://vault/helper');
    expect(saved.subagents.modelScope).toBe('all');
    expect(saved.subagents.commandSource).toBe('!op read op://vault/subagent');
    expect(saved.subagents.apiToken).toBe('subagent-raw-secret');
    expect(saved.subagents.agentOverrides).toEqual({
      reviewer: { model: 'anthropic/claude-sonnet-5', disabled: true },
    });

    const cleared = await catalogStore().update({
      subagents: {
        defaultModel: null,
        defaultProvider: null,
        defaultThinking: null,
        maxThinking: null,
      },
    });
    expect(cleared.info.subagents).toMatchObject({
      defaultModel: null,
      defaultProvider: null,
      defaultThinking: null,
      maxThinking: null,
      disableThinking: true,
    });
    const clearedFile = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(clearedFile.subagents.defaultModel).toBeUndefined();
    expect(clearedFile.subagents.defaultProvider).toBeUndefined();
    expect(clearedFile.subagents.defaultThinking).toBeUndefined();
    expect(clearedFile.subagents.maxThinking).toBeUndefined();
    expect(clearedFile.subagents.disableThinking).toBe(true);
    expect(clearedFile.subagents.apiToken).toBe('subagent-raw-secret');
    expect(clearedFile.subagents.commandSource).toBe('!op read op://vault/subagent');
    expect(clearedFile.helperCommand).toBe('!op read op://vault/helper');
  });

  it('adds, edits, and removes overrides while preserving per-override extras', async () => {
    const settingsPath = join(agentDir, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({
        subagents: {
          defaultProvider: 'openrouter',
          agentOverrides: {
            reviewer: {
              model: 'anthropic/claude-sonnet-5',
              thinking: 'high',
              disabled: true,
              tools: ['read'],
              note: 'keep me',
            },
          },
        },
      }),
    );

    const added = await catalogStore().update({
      subagents: {
        overrides: [
          {
            agent: ' architect ',
            model: 'shared-model',
            defaultProvider: 'anthropic',
            thinking: 'low',
          },
          {
            agent: 'scribe',
            model: false,
            defaultProvider: false,
            thinking: false,
          },
          { agent: 'inherited', model: 'inherit' },
          { agent: 'exact', model: 'openrouter/anthropic/claude-sonnet-5' },
        ],
      },
    });
    expect(added.info.subagents?.overrides).toEqual([
      {
        agent: 'architect',
        model: 'shared-model',
        defaultProvider: 'anthropic',
        thinking: 'low',
        extra: [],
      },
      {
        agent: 'exact',
        model: 'openrouter/anthropic/claude-sonnet-5',
        defaultProvider: null,
        thinking: null,
        extra: [],
      },
      {
        agent: 'inherited',
        model: 'inherit',
        defaultProvider: null,
        thinking: null,
        extra: [],
      },
      {
        agent: 'reviewer',
        model: 'anthropic/claude-sonnet-5',
        defaultProvider: null,
        thinking: 'high',
        extra: [
          { key: 'disabled', value: true },
          { key: 'tools', value: ['read'] },
          { key: 'note', value: 'keep me' },
        ],
      },
      {
        agent: 'scribe',
        model: null,
        defaultProvider: null,
        thinking: false,
        extra: [],
      },
    ]);
    let saved = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(saved.subagents.agentOverrides.scribe).toEqual({
      model: false,
      defaultProvider: false,
      thinking: false,
    });

    const edited = await catalogStore().update({
      subagents: {
        overrides: [
          { agent: 'reviewer', model: 'z-ai/glm-latest', thinking: false },
          { agent: 'architect', thinking: null, defaultProvider: null },
        ],
      },
    });
    expect(edited.info.subagents?.overrides).toEqual([
      {
        agent: 'architect',
        model: 'shared-model',
        defaultProvider: null,
        thinking: null,
        extra: [],
      },
      {
        agent: 'exact',
        model: 'openrouter/anthropic/claude-sonnet-5',
        defaultProvider: null,
        thinking: null,
        extra: [],
      },
      {
        agent: 'inherited',
        model: 'inherit',
        defaultProvider: null,
        thinking: null,
        extra: [],
      },
      {
        agent: 'reviewer',
        model: 'z-ai/glm-latest',
        defaultProvider: null,
        thinking: false,
        extra: [
          { key: 'disabled', value: true },
          { key: 'tools', value: ['read'] },
          { key: 'note', value: 'keep me' },
        ],
      },
      {
        agent: 'scribe',
        model: null,
        defaultProvider: null,
        thinking: false,
        extra: [],
      },
    ]);
    saved = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(saved.subagents.agentOverrides.reviewer).toEqual({
      model: 'z-ai/glm-latest',
      thinking: false,
      disabled: true,
      tools: ['read'],
      note: 'keep me',
    });
    expect(saved.subagents.agentOverrides.architect).toEqual({ model: 'shared-model' });

    const removedAll = await catalogStore().update({
      subagents: {
        overrides: [
          { agent: 'architect', remove: true },
          { agent: 'exact', remove: true },
          { agent: 'inherited', remove: true },
          { agent: 'reviewer', remove: true },
          { agent: 'scribe', remove: true },
          { agent: 'missing', remove: true },
        ],
      },
    });
    expect(removedAll.info.subagents?.overrides).toEqual([]);
    saved = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(saved.subagents.agentOverrides).toBeUndefined();
    expect(saved.subagents.defaultProvider).toBe('openrouter');
  });

  it('resolves bare model IDs uniquely or through the effective default provider', async () => {
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({}));

    const result = await catalogStore().update({
      subagents: {
        defaultProvider: 'anthropic',
        defaultModel: 'shared-model',
        overrides: [
          { agent: 'reviewer', defaultProvider: 'openrouter', model: 'shared-model' },
          { agent: 'writer', model: 'claude-sonnet-5' },
        ],
      },
    });

    expect(result.info.subagents).toMatchObject({
      defaultProvider: 'anthropic',
      defaultModel: 'shared-model',
      overrides: [
        {
          agent: 'reviewer',
          defaultProvider: 'openrouter',
          model: 'shared-model',
        },
        { agent: 'writer', defaultProvider: null, model: 'claude-sonnet-5' },
      ],
    });
  });

  it('does not use disabled or top-level providers to disambiguate bare models', async () => {
    const settingsPath = join(agentDir, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({
        defaultProvider: 'openrouter',
        defaultModel: 'z-ai/glm-latest',
        subagents: { defaultProvider: 'openrouter' },
      }),
    );
    const rawBefore = await readFile(settingsPath, 'utf8');

    // An explicit override defaultProvider: false disables the pi-subagents fallback, so
    // a bare ambiguous model must be rejected rather than scoped to the subagents provider.
    await expect(
      catalogStore().update({
        subagents: {
          overrides: [{ agent: 'reviewer', defaultProvider: false, model: 'shared-model' }],
        },
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'ambiguous_model' });
    expect(await readFile(settingsPath, 'utf8')).toBe(rawBefore);

    // A pre-existing override defaultProvider: false also gives no hint.
    await writeFile(
      settingsPath,
      JSON.stringify({
        subagents: {
          defaultProvider: 'openrouter',
          agentOverrides: { reviewer: { defaultProvider: false } },
        },
      }),
    );
    const falseProviderBefore = await readFile(settingsPath, 'utf8');
    await expect(
      catalogStore().update({
        subagents: { overrides: [{ agent: 'reviewer', model: 'shared-model' }] },
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'ambiguous_model' });
    expect(await readFile(settingsPath, 'utf8')).toBe(falseProviderBefore);

    // Pi's top-level defaultProvider (pre-existing or set in the same request) is not a
    // subagent provider hint.
    await writeFile(settingsPath, JSON.stringify({ defaultProvider: 'openrouter' }));
    const topLevelOnly = await readFile(settingsPath, 'utf8');
    await expect(
      catalogStore().update({ subagents: { defaultModel: 'shared-model' } }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'ambiguous_model' });
    await expect(
      catalogStore().update({
        subagents: { overrides: [{ agent: 'reviewer', model: 'shared-model' }] },
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'ambiguous_model' });
    await expect(
      catalogStore().update({
        defaultModel: 'openrouter/z-ai/glm-latest',
        subagents: { defaultModel: 'shared-model' },
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'ambiguous_model' });
    expect(await readFile(settingsPath, 'utf8')).toBe(topLevelOnly);

    // Unique bare IDs stay accepted with defaultProvider: false, and an absent override
    // provider still falls back to subagents.defaultProvider.
    await writeFile(settingsPath, JSON.stringify({ subagents: { defaultProvider: 'openrouter' } }));
    const accepted = await catalogStore().update({
      subagents: {
        overrides: [
          { agent: 'scribe', defaultProvider: false, model: 'claude-sonnet-5' },
          { agent: 'reviewer', model: 'shared-model' },
        ],
      },
    });
    expect(accepted.info.subagents?.overrides).toEqual([
      {
        agent: 'reviewer',
        model: 'shared-model',
        defaultProvider: null,
        thinking: null,
        extra: [],
      },
      {
        agent: 'scribe',
        model: 'claude-sonnet-5',
        defaultProvider: null,
        thinking: null,
        extra: [],
      },
    ]);
  });

  it('rejects invalid subagent updates without modifying the file', async () => {
    const settingsPath = join(agentDir, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({
        theme: 'dark',
        openaiApiKey: 'sk-raw-secret',
        subagents: {
          defaultModel: 'z-ai/glm-latest',
          agentOverrides: {
            reviewer: { model: 'anthropic/claude-sonnet-5', disabled: true },
            scribe: 'inherit',
          },
        },
      }),
    );
    const rawBefore = await readFile(settingsPath, 'utf8');
    const update = (input: unknown) => catalogStore().update(input as UpdatePiSettingsInput);

    const rejected: Array<[unknown, number, string]> = [
      [{ subagents: { overrides: [{ agent: '', thinking: 'low' }] } }, 400, 'invalid_request'],
      [{ subagents: { overrides: [{ agent: '   ', thinking: 'low' }] } }, 400, 'invalid_request'],
      [
        { subagents: { overrides: [{ agent: 'a'.repeat(101), thinking: 'low' }] } },
        400,
        'invalid_request',
      ],
      [
        { subagents: { overrides: [{ agent: '__proto__', thinking: 'low' }] } },
        400,
        'invalid_request',
      ],
      [
        { subagents: { overrides: [{ agent: 'bad agent', thinking: 'low' }] } },
        400,
        'invalid_request',
      ],
      [
        { subagents: { overrides: [{ agent: '!command', thinking: 'low' }] } },
        400,
        'invalid_request',
      ],
      [
        {
          subagents: {
            overrides: [
              { agent: 'reviewer', thinking: 'low' },
              { agent: ' reviewer ', thinking: 'high' },
            ],
          },
        },
        400,
        'invalid_request',
      ],
      [
        { subagents: { overrides: [{ agent: 'reviewer', remove: true, thinking: 'low' }] } },
        400,
        'invalid_request',
      ],
      [{ subagents: { defaultThinking: false } }, 400, 'invalid_request'],
      [{ subagents: { maxThinking: false } }, 400, 'invalid_request'],
      [{ subagents: { defaultThinking: 'ultra' } }, 400, 'invalid_request'],
      [{ subagents: { maxThinking: 'ultra' } }, 400, 'invalid_request'],
      [{ subagents: { disableThinking: 'yes' } }, 400, 'invalid_request'],
      [{ subagents: { defaultModel: '[redacted]' } }, 400, 'invalid_request'],
      [{ subagents: { defaultProvider: '[redacted]' } }, 400, 'invalid_request'],
      [
        { subagents: { overrides: [{ agent: 'reviewer', model: '[redacted]' }] } },
        400,
        'invalid_request',
      ],
      [
        {
          subagents: {
            overrides: [{ agent: 'reviewer', defaultProvider: '[redacted]' }],
          },
        },
        400,
        'invalid_request',
      ],
      [
        { subagents: { overrides: [{ agent: 'reviewer', thinking: '[redacted]' }] } },
        400,
        'invalid_request',
      ],
      [{ subagents: { defaultModel: 'not-in-catalog' } }, 400, 'unknown_model'],
      [
        { subagents: { overrides: [{ agent: 'reviewer', model: 'not-in-catalog' }] } },
        400,
        'unknown_model',
      ],
      [
        { subagents: { overrides: [{ agent: 'reviewer', model: 'shared-model' }] } },
        400,
        'ambiguous_model',
      ],
      [{ subagents: { defaultProvider: 'unknown-provider' } }, 400, 'unknown_provider'],
      [
        {
          subagents: {
            overrides: [{ agent: 'reviewer', defaultProvider: 'unknown-provider' }],
          },
        },
        400,
        'unknown_provider',
      ],
      [
        { subagents: { overrides: [{ agent: 'scribe', thinking: 'low' }] } },
        409,
        'subagent_settings_invalid',
      ],
      [
        { subagents: { overrides: [{ agent: 'scribe', remove: true }] } },
        409,
        'subagent_settings_invalid',
      ],
    ];

    for (const [input, statusCode, code] of rejected) {
      await expect(update(input), JSON.stringify(input)).rejects.toMatchObject({
        statusCode,
        code,
      });
    }
    expect(await readFile(settingsPath, 'utf8')).toBe(rawBefore);

    await writeFile(settingsPath, JSON.stringify({ theme: 'dark', subagents: ['disabled'] }));
    const nonObjectSubagents = await readFile(settingsPath, 'utf8');
    await expect(update({ subagents: { defaultThinking: 'low' } })).rejects.toMatchObject({
      statusCode: 409,
      code: 'subagent_settings_invalid',
    });
    expect(await readFile(settingsPath, 'utf8')).toBe(nonObjectSubagents);

    await writeFile(settingsPath, JSON.stringify({ subagents: { agentOverrides: ['disabled'] } }));
    const nonObjectOverrides = await readFile(settingsPath, 'utf8');
    await expect(update({ subagents: { defaultThinking: 'low' } })).rejects.toMatchObject({
      statusCode: 409,
      code: 'subagent_settings_invalid',
    });
    expect(await readFile(settingsPath, 'utf8')).toBe(nonObjectOverrides);
  });

  it('reports catalog failures without modifying the file and allows non-catalog edits', async () => {
    const settingsPath = join(agentDir, 'settings.json');
    await writeFile(settingsPath, JSON.stringify({ theme: 'dark' }));
    const rawBefore = await readFile(settingsPath, 'utf8');
    const unavailable: ModelCatalog = {
      list: async () => {
        throw new Error('catalog down');
      },
    };

    await expect(
      catalogStore(unavailable).update({ subagents: { defaultModel: 'z-ai/glm-latest' } }),
    ).rejects.toMatchObject({ statusCode: 503, code: 'model_catalog_unavailable' });
    expect(await readFile(settingsPath, 'utf8')).toBe(rawBefore);

    const thinkingOnly = await catalogStore(unavailable).update({
      subagents: { defaultThinking: 'low', disableThinking: true },
    });
    expect(thinkingOnly.info.subagents).toMatchObject({
      defaultThinking: 'low',
      disableThinking: true,
    });
  });

  it('persists subagent updates atomically with the existing file mode', async () => {
    const settingsPath = join(agentDir, 'settings.json');
    await writeFile(settingsPath, JSON.stringify({ theme: 'dark' }));
    await chmod(settingsPath, 0o640);

    await catalogStore().update({ subagents: { defaultThinking: 'low' } });

    expect((await stat(settingsPath)).mode & 0o777).toBe(0o640);
    expect(await readdir(agentDir)).toEqual(['settings.json']);
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({
      theme: 'dark',
      subagents: { defaultThinking: 'low' },
    });
  });
});
