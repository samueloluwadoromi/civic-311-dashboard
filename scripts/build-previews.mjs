/**
 * Draws the pictures that apps show with a link to a city's page, in public/previews.
 *
 * Run it after adding a city or changing the colours. The pictures have no figures,
 * so the weekly refresh does not make them outdated.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { cities, previewPath, settings } from '../src/config.ts';

const root = new URL('../', import.meta.url);
const styles = await readFile(new URL('src/styles.css', root), 'utf8');
const template = await readFile(new URL('index.html', root), 'utf8');
const [, icon] = template.match(/href="data:image\/svg\+xml,([^"]+)"/) ?? [];
if (!icon) throw new Error('index.html has no icon');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: settings.preview, colorScheme: 'light' });
for (const city of cities) {
  await page.setContent(`<!doctype html><style>${styles}
    body { display: grid; place-content: center; justify-items: center; gap: 1.5rem; text-align: center; height: 100vh; padding: 5rem;
      border-bottom: 1.5rem solid var(--accent); background: var(--brand); color: var(--on-brand); }
    svg { width: 8rem; height: 8rem; }
    h1 { font-size: 5rem; line-height: 1.1; }
    p { font-size: 2.25rem; line-height: 1.35; text-wrap: balance; }
  </style>${decodeURIComponent(icon)}<h1></h1>
  <p>What people report, where, and how fast it gets resolved</p>`);
  await page.locator('h1').evaluate((heading, name) => {
    heading.textContent = `${name} 311 Dashboard`;
  }, city.name);
  const path = fileURLToPath(new URL(`public/${previewPath(city)}`, root));
  await page.screenshot({ path });
  console.log(path);
}
await browser.close();
