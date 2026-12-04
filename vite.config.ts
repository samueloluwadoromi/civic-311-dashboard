import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { cities, pagePath, type CityConfig } from './src/config.ts';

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
  const values: Record<string, string> = {
    slug: city.slug,
    cityName: city.name,
    datasetName: city.dataset.name,
    datasetUrl: city.dataset.pageUrl,
    publisher: city.dataset.publisher,
    areaLabel: city.areaLabel,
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
