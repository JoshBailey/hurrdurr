import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PiCommandCatalog } from './pi-commands';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(): Promise<{ cwd: string; agentDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'hurrdurr-commands-'));
  roots.push(root);
  const cwd = join(root, 'project');
  const agentDir = join(root, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  return { cwd, agentDir };
}

describe('PiCommandCatalog', () => {
  it('classifies built-in commands and keeps unsafe interactive commands unavailable', async () => {
    const { cwd, agentDir } = await fixture();
    const commands = await new PiCommandCatalog(agentDir).list(cwd);
    const byName = new Map(commands.map((command) => [command.name, command]));

    expect(byName.get('name')).toMatchObject({
      source: 'builtin',
      policy: 'run',
      argumentHint: '<name>',
    });
    expect(byName.get('model')).toMatchObject({ policy: 'run', argumentHint: '<provider/model>' });
    expect(byName.get('thinking')).toMatchObject({ policy: 'run', argumentHint: '<level>' });
    expect(byName.get('compact')).toMatchObject({ policy: 'confirm' });
    expect(byName.get('reload')).toMatchObject({ policy: 'confirm' });
    expect(byName.get('settings')).toMatchObject({ policy: 'unavailable' });
    expect(byName.get('settings')?.reason).toContain('terminal');
    expect(byName.get('quit')).toMatchObject({ policy: 'unavailable' });
    expect(byName.get('share')?.reason).toContain('uploads');
  });

  it('discovers user and project prompt templates with descriptions and argument hints', async () => {
    const { cwd, agentDir } = await fixture();
    await mkdir(join(agentDir, 'prompts'), { recursive: true });
    await mkdir(join(cwd, '.pi', 'prompts'), { recursive: true });
    await writeFile(
      join(agentDir, 'prompts', 'review.md'),
      [
        '---',
        'description: Review staged changes',
        'argument-hint: "[focus]"',
        '---',
        'Review the staged changes. ${1:-correctness}',
        '',
      ].join('\n'),
    );
    await writeFile(
      join(cwd, '.pi', 'prompts', 'first-line.md'),
      'Explain this repository briefly.\n',
    );
    // A project template colliding with a builtin must not replace the builtin policy.
    await writeFile(join(cwd, '.pi', 'prompts', 'model.md'), 'pretend model command\n');

    const commands = await new PiCommandCatalog(agentDir).list(cwd);
    const review = commands.find((command) => command.name === 'review');
    expect(review).toMatchObject({
      source: 'prompt',
      policy: 'run',
      description: 'Review staged changes',
      argumentHint: '[focus]',
    });
    expect(commands.find((command) => command.name === 'first-line')).toMatchObject({
      source: 'prompt',
      description: 'Explain this repository briefly.',
    });
    expect(commands.filter((command) => command.name === 'model')).toHaveLength(1);
    expect(commands.find((command) => command.name === 'model')?.source).toBe('builtin');
  });

  it('discovers skills as /skill:name commands', async () => {
    const { cwd, agentDir } = await fixture();
    await mkdir(join(agentDir, 'skills', 'release-notes'), { recursive: true });
    await writeFile(
      join(agentDir, 'skills', 'release-notes', 'SKILL.md'),
      ['---', 'name: release-notes', 'description: Draft release notes', '---', '# Notes', ''].join(
        '\n',
      ),
    );

    const commands = await new PiCommandCatalog(agentDir).list(cwd);
    expect(commands.find((command) => command.name === 'skill:release-notes')).toMatchObject({
      source: 'skill',
      policy: 'run',
      description: 'Draft release notes',
    });
  });
});
