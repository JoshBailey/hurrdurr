// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { PiSettingsInfo } from '../shared/types';
import { PiSettingsDetails } from './PiSettingsDetails';

afterEach(() => cleanup());

function openDisclosure(): HTMLDetailsElement {
  const summary = screen.getByText('Other Pi settings');
  const details = summary.closest('details') as HTMLDetailsElement | null;
  expect(details).not.toBeNull();
  if (details && !details.open) fireEvent.click(summary);
  return details!;
}

describe('PiSettingsDetails', () => {
  it('is collapsed by default and renders only remaining global entries in file order', () => {
    const info: PiSettingsInfo = {
      subagents: {
        defaultModel: 'anthropic/claude-sonnet-5',
        defaultProvider: 'openrouter',
        defaultThinking: 'high',
        maxThinking: 'xhigh',
        disableThinking: false,
        overrides: [],
        extra: [],
      },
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
    };
    render(<PiSettingsDetails info={info} />);

    const summary = screen.getByText('Other Pi settings');
    const details = summary.closest('details') as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);

    openDisclosure();
    expect(details?.open).toBe(true);

    expect(screen.queryByRole('heading', { name: 'Subagents' })).toBeNull();
    expect(screen.queryByText('anthropic/claude-sonnet-5')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Other Pi settings (5)' })).toBeTruthy();
    expect(screen.getByText('"dark"')).toBeTruthy();
    expect(screen.getByText('["npm:pi-subagents"]')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'retry' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'nestedList' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'demoPlugin' })).toBeTruthy();

    const text = details?.textContent ?? '';
    expect(text).not.toContain('[redacted]');
    expect(text).not.toContain('openaiApiKey');
    expect(text).not.toContain('"apiKey"');
    expect(text.indexOf('theme')).toBeLessThan(text.indexOf('packages'));
    expect(text.indexOf('packages')).toBeLessThan(text.indexOf('retry'));
    expect(text.indexOf('retry')).toBeLessThan(text.indexOf('nestedList'));
    expect(text.indexOf('nestedList')).toBeLessThan(text.indexOf('demoPlugin'));
  });

  it('omits the entries section when no remaining entries are returned', () => {
    render(<PiSettingsDetails info={{ entries: [] }} />);

    expect(screen.queryByText(/Other Pi settings \(/)).toBeNull();
    expect(screen.getByText('Other Pi settings')).toBeTruthy();
    expect(screen.getByText(/Read-only from Pi/)).toBeTruthy();
    expect(document.querySelectorAll('input, textarea, select')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });
});
