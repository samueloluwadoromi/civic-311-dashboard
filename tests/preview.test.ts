import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { cities, previewPath, settings } from '../src/config.ts';

it.each(cities)('$name has a link preview picture of the announced size', (city) => {
  const file = new URL(`../public/${previewPath(city)}`, import.meta.url);
  expect(existsSync(file), `Run "npm run previews" to make ${previewPath(city)}`).toBe(true);
  const picture = readFileSync(file);
  expect(picture.toString('latin1', 1, 4)).toBe('PNG');
  const { width, height } = settings.preview;
  expect([picture.readUInt32BE(16), picture.readUInt32BE(20)]).toEqual([width, height]);
  // Some apps skip larger pictures.
  expect(picture.length).toBeLessThan(300_000);
});
