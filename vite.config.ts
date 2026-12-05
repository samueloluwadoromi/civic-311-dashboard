import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import {
  cities,
  dataPath,
  pagePath,
  previewPath,
  settings,
  type CityConfig,
} from './src/config.ts';
import { formatDay } from './src/format.ts';
import type { CityIndex } from './src/period.ts';
import { dataAgeNotice } from './src/state.ts';

/** Link previews need complete addresses. deploy.yml sets this to the address of the repository's owner. */
const siteOrigin = process.env.SITE_ORIGIN ?? 'https://samueloluwadoromi.github.io';

const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** Fills the {{placeholders}}, so every city's page has real text and links before JavaScript runs. */
function fillTemplate(html: string, city: CityConfig, base: string): string {
  const cityLinks = cities.map((other) => {
    const current = other === city ? ' aria-current="page"' : '';
    return `<li><a href="${escapeHtml(base + pagePath(other))}"${current}>${escapeHtml(other.name)}</a></li>`;
  });
  const index = JSON.parse(
    readFileSync(new URL(`public/${dataPath(city, 'index')}`, import.meta.url), 'utf8'),
  ) as CityIndex;
  const values: Record<string, string> = {
    dataEnd: index.data_end,
    dataEndText: formatDay(index.data_end),
    // As of the day it was saved. The page itself adds the warning about old copies.
    dataAge: dataAgeNotice(index, index.generated_at.slice(0, 10)) ?? '',
    slug: city.slug,
    description: `What people in ${city.name} report to 311, where, and how fast the city resolves it.`,
    pageUrl: siteOrigin + base + pagePath(city),
    previewUrl: siteOrigin + base + previewPath(city),
    previewWidth: String(settings.preview.width),
    previewHeight: String(settings.preview.height),
    themeKey: settings.themeKey,
    cityName: city.name,
    datasetName: city.dataset.name,
    datasetUrl: city.dataset.pageUrl,
    publisher: city.dataset.publisher,
    areaLabel: city.areaLabel,
    // The charts and the table get their final size before the data arrives.
    areaCount: String(city.areas.length),
    typeCount: String(settings.topTypeCount),
    scopeNote: city.notes?.scope ?? '',
    typesNote: city.notes?.types ?? '',
    areasNote: city.notes?.areas ?? '',
    footerNote: city.notes?.footer ?? '',
  };
  return html
    .replace('{{{sourceHidden}}}', city.live ? '' : 'hidden')
    .replace('{{{cityLinks}}}', () => cityLinks.join('\n            '))
    .replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
      const value = values[key];
      if (value === undefined) throw new Error(`index.html uses unknown placeholder "${key}"`);
      return escapeHtml(value);
    });
}

/** Makes one page per city out of index.html. */
function cityPages(): Plugin {
  let base = '/';
  return {
    name: 'city-pages',
    configResolved(config) {
      base = config.base;
    },
    // The development server answers every address with index.html, so pick the city by address.
    transformIndexHtml(html, { server, originalUrl = '' }) {
      if (!server) return html;
      const { pathname } = new URL(originalUrl, 'http://localhost');
      const [home] = cities;
      const city = cities.find((candidate) => pathname === base + pagePath(candidate)) ?? home;
      return city && fillTemplate(html, city, base);
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const template = bundle['index.html'];
        if (template?.type !== 'asset') throw new Error('The build has no index.html');
        const html = String(template.source);
        for (const city of cities) {
          const source = fillTemplate(html, city, base);
          const fileName = `${pagePath(city)}index.html`;
          if (fileName === template.fileName) template.source = source;
          else this.emitFile({ type: 'asset', fileName, source });
        }
      },
    },
  };
}

export default defineConfig({
  // GitHub Pages serves a project site from /<repository-name>/. Set BASE_PATH=/ for a root domain.
  base: process.env.BASE_PATH ?? '/civic-311-dashboard/',
  plugins: [cityPages()],
  // The .spec.ts files belong to Playwright.
  test: { include: ['tests/**/*.test.ts'] },
});
