import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// styles.css gives each colour as light-dark(#light, #dark), or once for both.
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const readColors = (theme: 'light' | 'dark') =>
  new Map(
    [...css.matchAll(/^ {2}--([\w-]+): (?:light-dark\((#\w{6}), (#\w{6})\)|(#\w{6}));$/gm)].map(
      ([, name = '', light, dark, both]) =>
        [name, both ?? (theme === 'light' ? light : dark) ?? ''] as const,
    ),
  );

const luminance = (hex: string) => {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
const contrast = (one: string, other: string) => {
  const [high = 0, low = 0] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
};

describe.each(['light', 'dark'] as const)('in the %s theme', (theme) => {
  const colors = readColors(theme);
  const color = (name: string) => {
    const value = colors.get(name);
    if (!value) throw new Error(`styles.css has no colour "${name}"`);
    return value;
  };

  it(`has a ${theme} page`, () => {
    expect(luminance(color('page')) < luminance(color('ink'))).toBe(theme === 'dark');
  });

  // WCAG 1.4.3. Axe checks this on the page too, but not inside the charts.
  it.each([
    ['ink', 'page'],
    ['ink', 'surface'],
    ['ink-muted', 'page'],
    ['ink-muted', 'surface'],
    ['link', 'page'],
    ['link', 'surface'],
    ['error', 'surface'],
    ['on-brand', 'brand'],
    ['brand', 'accent'],
  ])('%s is readable on %s', (text, background) => {
    expect(contrast(color(text), color(background))).toBeGreaterThanOrEqual(4.5);
  });

  // WCAG 1.4.11. Axe does not check this.
  it.each([
    ['series', 'surface'],
    ['series-muted', 'surface'],
    ['control-border', 'surface'],
    ['control-border', 'page'],
    ['focus', 'surface'],
    ['focus', 'page'],
    ['accent', 'brand'],
  ])('%s is visible on %s', (shape, background) => {
    expect(contrast(color(shape), color(background))).toBeGreaterThanOrEqual(3);
  });
});
