// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { PiSettingsInfo } from '../shared/types';
import { PiSettingsDetails } from './PiSettingsDetails';

afterEach(() => cleanup());

function openDisclosure(): HTMLDetailsElement {
  const summary = screen.getByText('Read-only Pi settings');
  const details = summary.closest('details') as HTMLDetailsElement | null;
  expect(details).not.toBeNull();
  if (details && !details.open) fireEvent.click(summary);
  return details!;
}

describe('PiSettingsDetails', () => {
  it('is collapsed by default and renders subagent defaults, sorted overrides, extra fields, and no editable controls', () => {
    const info: PiSettingsInfo = {
      subagents: {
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
            defaultProvider: null,
            thinking: false,
            extra: [
              { key: 'disabled', value: true },
              { key: 'tools', value: ['read', 'bash'] },
            ],
          },
        ],
        extra: [{ key: 'modelScope', value: 'all' }],
      },
      entries: [],
    };
    render(<PiSettingsDetails info={info} />);

    const summary = screen.getByText('Read-only Pi settings');
    const details = summary.closest('details') as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);

    openDisclosure();
    expect(details?.open).toBe(true);

    const subagents = screen.getByRole('region', { name: 'Subagents' });
    expect(within(subagents).getByRole('heading', { name: 'Subagents' })).toBeTruthy();
    expect(within(subagents).getByText('Default model')).toBeTruthy();
    expect(within(subagents).getAllByText('Default provider')).toHaveLength(2);
    expect(within(subagents).getByText('Default thinking')).toBeTruthy();
    expect(within(subagents).getByText('Max thinking')).toBeTruthy();
    expect(within(subagents).getByText('Disable thinking')).toBeTruthy();
    expect(within(subagents).getAllByText('anthropic/claude-sonnet-5')).toHaveLength(2);
    expect(within(subagents).getAllByText('openrouter')).toHaveLength(2);
    expect(within(subagents).getByText('high')).toBeTruthy();
    expect(within(subagents).getByText('xhigh')).toBeTruthy();
    expect(within(subagents).getByText('No')).toBeTruthy();
    expect(within(subagents).getByText('modelScope')).toBeTruthy();
    expect(within(subagents).getByText('"all"')).toBeTruthy();

    expect(within(subagents).getByRole('heading', { name: 'Agent overrides' })).toBeTruthy();
    expect(within(subagents).getByText('architect')).toBeTruthy();
    expect(within(subagents).getByText('medium')).toBeTruthy();
    expect(within(subagents).getByText('reviewer')).toBeTruthy();
    expect(within(subagents).getByText('off')).toBeTruthy();
    expect(within(subagents).getByText('disabled')).toBeTruthy();
    expect(within(subagents).getByText('true')).toBeTruthy();
    expect(within(subagents).getByText('tools')).toBeTruthy();
    expect(within(subagents).getByText('["read","bash"]')).toBeTruthy();

    expect(document.querySelectorAll('input, textarea, select')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });

  it('renders muted fallbacks, thinking false as off, and the empty overrides message', () => {
    render(
      <PiSettingsDetails
        info={{
          subagents: {
            defaultModel: null,
            defaultProvider: null,
            defaultThinking: false,
            maxThinking: null,
            disableThinking: true,
            overrides: [],
            extra: [],
          },
          entries: [],
        }}
      />,
    );

    openDisclosure();
    const subagents = screen.getByRole('region', { name: 'Subagents' });
    expect(within(subagents).getByText('Pi default')).toBeTruthy();
    expect(within(subagents).getAllByText('Not set')).toHaveLength(2);
    expect(within(subagents).getByText('off')).toBeTruthy();
    expect(within(subagents).getByText('Yes')).toBeTruthy();
    expect(within(subagents).getByText('No agent overrides configured.')).toBeTruthy();
  });

  it('renders other top-level entries in file order with inline values and JsonBlock containers', () => {
    render(
      <PiSettingsDetails
        info={{
          entries: [
            { key: 'theme', value: 'dark' },
            { key: 'packages', value: ['npm:pi-subagents'] },
            { key: 'retry', value: { provider: { timeoutMs: 5000 } } },
            { key: 'nestedList', value: [{ name: 'a' }] },
            { key: 'openaiApiKey', value: '[redacted]' },
            {
              key: 'demoPlugin',
              value: { endpoint: 'https://example.test', apiKey: '[redacted]', retries: 3 },
            },
          ],
        }}
      />,
    );

    expect(screen.queryByRole('region', { name: 'Subagents' })).toBeNull();
    openDisclosure();
    expect(screen.getByRole('heading', { name: 'Other Pi settings (5)' })).toBeTruthy();
    expect(screen.getByText('"dark"')).toBeTruthy();
    expect(screen.getByText('["npm:pi-subagents"]')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'retry' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'nestedList' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'demoPlugin' })).toBeTruthy();

    const text = screen.getByText('Read-only Pi settings').closest('details')?.textContent ?? '';
    expect(text).not.toContain('[redacted]');
    expect(text).not.toContain('openaiApiKey');
    expect(text).not.toContain('"apiKey"');
    expect(text.indexOf('theme')).toBeLessThan(text.indexOf('packages'));
    expect(text.indexOf('packages')).toBeLessThan(text.indexOf('retry'));
    expect(text.indexOf('retry')).toBeLessThan(text.indexOf('nestedList'));
    expect(text.indexOf('nestedList')).toBeLessThan(text.indexOf('demoPlugin'));
  });

  it('hides redacted key/value pairs in subagent extras and overrides', () => {
    render(
      <PiSettingsDetails
        info={{
          subagents: {
            defaultModel: '[redacted]',
            defaultProvider: 'openrouter',
            defaultThinking: 'high',
            maxThinking: null,
            disableThinking: false,
            overrides: [
              {
                agent: 'worker',
                model: '[redacted]',
                defaultProvider: '[redacted]',
                thinking: '[redacted]',
                extra: [
                  { key: 'apiKey', value: '[redacted]' },
                  { key: 'tools', value: ['read'] },
                ],
              },
            ],
            extra: [
              { key: 'secret', value: '[redacted]' },
              { key: 'modelScope', value: 'all' },
            ],
          },
          entries: [],
        }}
      />,
    );

    openDisclosure();
    const subagents = screen.getByRole('region', { name: 'Subagents' });
    const text = subagents.textContent ?? '';
    expect(text).not.toContain('[redacted]');
    expect(text).not.toContain('Default model');
    expect(text).not.toContain('apiKey');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('Model');
    expect(text).not.toContain('Thinking');
    expect(within(subagents).getByText('tools')).toBeTruthy();
    expect(within(subagents).getByText('["read"]')).toBeTruthy();
  });

  it('omits sections when no subagents or entries are returned', () => {
    render(<PiSettingsDetails info={{ entries: [] }} />);

    expect(screen.queryByRole('region', { name: 'Subagents' })).toBeNull();
    expect(screen.queryByText(/Other Pi settings/)).toBeNull();
    expect(screen.getByText('Read-only Pi settings')).toBeTruthy();
    expect(screen.getByText(/Read-only from Pi/)).toBeTruthy();
    expect(document.querySelectorAll('input, textarea, select')).toHaveLength(0);
  });
});
