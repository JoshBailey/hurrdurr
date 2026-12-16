import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve('src/client/styles.css'), 'utf8');
const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const lightCss = css.slice(0, darkStart);
const darkCss = css.slice(darkStart, css.indexOf('\n}\n', darkStart) + 3);

function tokensIn(source: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of source.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    tokens.set(match[1]!, match[2]!.trim());
  }
  return tokens;
}

const light = tokensIn(lightCss);
const dark = tokensIn(darkCss);

// Canonical values from https://rosepinetheme.com/palette/ and the
// @rose-pine/palette / rose-pine-bloom data files.
const DAWN = {
  base: '#faf4ed',
  surface: '#fffaf3',
  overlay: '#f2e9e1',
  muted: '#9893a5',
  subtle: '#797593',
  text: '#464261',
  love: '#b4637a',
  gold: '#ea9d34',
  rose: '#d7827e',
  pine: '#286983',
  foam: '#56949f',
  iris: '#907aa9',
  'highlight-low': '#f4ede8',
  'highlight-med': '#dfdad9',
  'highlight-high': '#cecacd',
} as const;

const ROSEPINE = {
  base: '#191724',
  surface: '#1f1d2e',
  overlay: '#26233a',
  muted: '#6e6a86',
  subtle: '#908caa',
  text: '#e0def4',
  love: '#eb6f92',
  gold: '#f6c177',
  rose: '#ebbcba',
  pine: '#31748f',
  foam: '#9ccfd8',
  iris: '#c4a7e7',
  'highlight-low': '#21202e',
  'highlight-med': '#403d52',
  'highlight-high': '#524f67',
} as const;

describe('Rosé Pine theme tokens', () => {
  it('declares the canonical Dawn and Rosé Pine palette values', () => {
    for (const [role, value] of Object.entries(DAWN)) {
      expect(light.get(`--rp-${role}`)).toBe(value);
    }
    for (const [role, value] of Object.entries(ROSEPINE)) {
      expect(dark.get(`--rp-${role}`)).toBe(value);
    }
  });

  it('binds surfaces and status roles to their documented palette roles', () => {
    expect(light.get('--sidebar')).toBe('var(--rp-base)');
    expect(light.get('--surface')).toBe('var(--rp-surface)');
    expect(light.get('--surface-raised')).toBe('var(--rp-overlay)');
    expect(light.get('--border')).toBe('var(--rp-highlight-high)');
    // Dark surfaces are dark enough for the raw roles, so status fills must not
    // regress to the light-mode mixes toward `--rp-text`.
    expect(dark.get('--warning')).toBe('var(--rp-gold)');
    expect(dark.get('--warning-fill')).toBe('var(--rp-gold)');
    expect(dark.get('--danger-fill')).toBe('var(--rp-love)');
    expect(dark.get('--info-fill')).toBe('var(--rp-foam)');
    expect(dark.get('--iris-fill')).toBe('var(--rp-iris)');
    expect(dark.get('--syntax-function')).toBe('var(--rp-rose)');
  });

  it('uses the raw Dawn roles in light mode instead of derived role mixes', () => {
    expect(light.get('--danger-fill')).toBe('var(--rp-love)');
    expect(light.get('--warning')).toBe('var(--rp-gold)');
    expect(light.get('--warning-fill')).toBe('var(--rp-gold)');
    expect(light.get('--info')).toBe('var(--rp-foam)');
    expect(light.get('--info-fill')).toBe('var(--rp-foam)');
    expect(light.get('--iris-fill')).toBe('var(--rp-iris)');
    expect(light.get('--neutral-fill')).toBe('var(--rp-subtle)');
    expect(light.get('--syntax-function')).toBe('var(--rp-rose)');
    expect(light.get('--code-bg')).toBe('var(--rp-base)');
    expect(light.get('--border-strong')).toBe('var(--rp-highlight-high)');
  });

  it('gives code blocks and file chips an explicit text foreground', () => {
    const rule = (selector: string) => {
      const start = css.lastIndexOf(`${selector} {`);
      return css.slice(start, css.indexOf('}', start));
    };
    expect(rule('.code-block')).toContain('color: var(--text);');
    expect(rule('.file-path-chip')).toContain('color: var(--text);');
  });
});
