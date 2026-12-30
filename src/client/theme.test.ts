import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve('src/client/styles.css'), 'utf8');
const html = readFileSync(resolve('index.html'), 'utf8');
const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const lightCss = css.slice(0, darkStart);
const darkEnd = css.indexOf('\n}\n', darkStart) + 3;
const darkCss = css.slice(darkStart, darkEnd);
const componentCss = css.slice(darkEnd);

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

// Canonical ef-dream palette entries from ef-dream-theme.el in
// https://github.com/protesilaos/ef-themes (ef-dream-palette-partial).
const EF_DREAM = {
  'bg-main': '#232025',
  'bg-dim': '#322f34',
  'bg-alt': '#3b393e',
  'fg-main': '#efd5c5',
  'fg-dim': '#8f8886',
  'fg-alt': '#b0a0cf',
  border: '#635850',
  red: '#ff6f6f',
  'red-faint': '#f3a0a0',
  'green-cooler': '#3fc489',
  'yellow-warmer': '#d09950',
  'yellow-cooler': '#deb07a',
  'blue-warmer': '#80aadf',
  cyan: '#6fb3c0',
  'cyan-warmer': '#8fcfd0',
  magenta: '#ffaacf',
  'magenta-cooler': '#d0b0ff',
  'bg-region': '#544a50',
} as const;

describe('Rosé Pine Dawn (light) and ef-dream (dark) theme tokens', () => {
  it('declares the canonical Dawn palette values in light mode', () => {
    for (const [role, value] of Object.entries(DAWN)) {
      expect(light.get(`--rp-${role}`)).toBe(value);
    }
  });

  it('declares the canonical ef-dream palette values in dark mode', () => {
    for (const [role, value] of Object.entries(EF_DREAM)) {
      expect(dark.get(`--ef-${role}`)).toBe(value);
    }
    // Dark mode overrides the semantic roles from --ef-* directly; it must
    // not redefine the Dawn --rp-* palette, or component rules referencing
    // semantic tokens would silently fall back to Dawn colours.
    expect(darkCss).not.toContain('--rp-');
    expect(css).not.toContain('#191724');
  });

  it('binds light surfaces and status roles to their Dawn palette roles', () => {
    expect(light.get('--sidebar')).toBe('var(--rp-base)');
    expect(light.get('--surface')).toBe('var(--rp-surface)');
    expect(light.get('--surface-raised')).toBe('var(--rp-overlay)');
    expect(light.get('--border')).toBe('var(--rp-highlight-high)');
    expect(light.get('--danger-fill')).toBe('var(--rp-love)');
    expect(light.get('--warning')).toBe('var(--rp-gold)');
    expect(light.get('--warning-fill')).toBe('var(--rp-gold)');
    expect(light.get('--info')).toBe('var(--rp-foam)');
    expect(light.get('--info-fill')).toBe('var(--rp-foam)');
    expect(light.get('--iris-fill')).toBe('var(--rp-iris)');
    expect(light.get('--neutral-fill')).toBe('var(--rp-subtle)');
    expect(light.get('--syntax-function')).toBe('var(--rp-rose)');
    expect(light.get('--syntax-string')).toBe('var(--rp-gold)');
    expect(light.get('--selection')).toBe('var(--rp-highlight-med)');
    expect(light.get('--code-bg')).toBe('var(--rp-base)');
    expect(light.get('--border-strong')).toBe('var(--rp-highlight-high)');
  });

  it('binds dark surfaces and status roles to ef-dream palette entries', () => {
    expect(dark.get('--sidebar')).toBe('var(--ef-bg-main)');
    expect(dark.get('--surface')).toBe('var(--ef-bg-dim)');
    expect(dark.get('--surface-raised')).toBe('var(--ef-bg-alt)');
    expect(dark.get('--border')).toBe('var(--ef-border)');
    expect(dark.get('--muted')).toBe('var(--ef-fg-alt)');
    expect(dark.get('--text')).toBe('var(--ef-fg-main)');
    // The primary is ef-dream accent-3 blue-warmer (accent-0 gold read too
    // yellow across the filled surfaces); warning/info follow ef-dream's
    // warning and info mappings.
    expect(dark.get('--accent')).toBe('var(--ef-blue-warmer)');
    expect(dark.get('--link')).toBe('var(--ef-blue-warmer)');
    expect(dark.get('--success')).toBe('var(--ef-green-cooler)');
    expect(dark.get('--success-fill')).toBe('var(--ef-green-cooler)');
    // Danger text uses red-faint for contrast on the raised surface while
    // the fill stays ef-dream red; both carry bg-main ink.
    expect(dark.get('--danger')).toBe('var(--ef-red-faint)');
    expect(dark.get('--danger-fill')).toBe('var(--ef-red)');
    expect(dark.get('--warning')).toBe('var(--ef-yellow-warmer)');
    expect(dark.get('--warning-fill')).toBe('var(--ef-yellow-warmer)');
    expect(dark.get('--info')).toBe('var(--ef-cyan)');
    expect(dark.get('--info-fill')).toBe('var(--ef-cyan)');
    expect(dark.get('--iris-fill')).toBe('var(--ef-magenta-cooler)');
    expect(dark.get('--neutral-fill')).toBe('var(--ef-fg-dim)');
    expect(dark.get('--accent-ink')).toBe('var(--ef-bg-main)');
    expect(dark.get('--filled-ink')).toBe('var(--ef-bg-main)');
    expect(dark.get('--warning-ink')).toBe('var(--ef-bg-main)');
    // ef-dream fnname/string mappings keep code functions cyan and strings
    // pink now that the gold accent sits next to the amber warning role.
    expect(dark.get('--syntax-function')).toBe('var(--ef-cyan-warmer)');
    expect(dark.get('--syntax-string')).toBe('var(--ef-red-faint)');
    expect(dark.get('--selection')).toBe('var(--ef-bg-region)');
    expect(dark.get('--code-bg')).toBe('var(--ef-bg-main)');
  });

  it('keeps component rules on semantic tokens, never a palette prefix', () => {
    expect(componentCss).not.toContain('var(--rp-');
    expect(componentCss).not.toContain('var(--ef-');
  });

  it('matches the dark browser chrome colour to ef-dream bg-main', () => {
    const match = html.match(
      /theme-color" content="(#[0-9a-fA-F]+)" media="\(prefers-color-scheme: dark\)"/,
    );
    expect(match?.[1]?.toLowerCase()).toBe(EF_DREAM['bg-main']);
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
