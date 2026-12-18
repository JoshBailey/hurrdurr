import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PiSettingsStore } from './pi-settings';
import type { ModelCatalog } from './session-service';

const models: ModelCatalog = { list: async () => [] };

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
