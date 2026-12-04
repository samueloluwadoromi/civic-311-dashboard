import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { addDays } from '../src/aggregate.ts';
import { cities, dataPath, pagePath, settings, type CityConfig } from '../src/config.ts';
import { daysRange, yearRange, type CityIndex, type Period } from '../src/period.ts';

const transparentPixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const dataService = '**/resource/*.json*';

const status = (page: Page) => page.locator('#status');
const filter = (page: Page, name: 'range' | 'area' | 'type' | 'compare') =>
  page.locator(`#filter-${name}`);

/**
 * Stricter than "no serious or critical": any violation fails, best practices included.
 *
 * Axe skips a rule for the whole page when the rule crashes, and still reports no violations.
 * So this also fails when a rule crashed or when hardly any contrast was measured.
 */
async function expectNoViolations(page: Page): Promise<void> {
  // Leaflet blends its tiles in a mode that crashes axe's contrast rule. Opaque tiles look the same without it.
  await page.addStyleTag({ content: '.leaflet-tile { mix-blend-mode: normal !important; }' });

  const { violations, incomplete, passes } = await new AxeBuilder({ page }).analyze();
  const summarize = (results: typeof violations) =>
    results.map(({ id, impact, help, nodes }) => ({
      id,
      impact,
      help,
      nodes: nodes.map(({ target, failureSummary }) => `${target.join(' ')}: ${failureSummary}`),
    }));
  expect(summarize(violations)).toEqual([]);

  const crashed = incomplete.filter(({ nodes }) =>
    nodes.some(({ none }) => none.some(({ id }) => id === 'error-occurred')),
  );
  expect(summarize(crashed), 'rules that crashed').toEqual([]);
  const contrast = passes.find(({ id }) => id === 'color-contrast');
  expect(contrast?.nodes.length, 'elements with enough contrast').toBeGreaterThan(40);
}

/** The range the page opens on, and the shortest one. */
const initialRange = daysRange(Math.max(...settings.rangeDays));
const shortRange = daysRange(Math.min(...settings.rangeDays));

/** Reloads the page with a changed copy of one of its data files. */
async function reloadWith<Content>(
  page: Page,
  city: CityConfig,
  name: string,
  change: (content: Content) => Content,
) {
  await page.route(`**/${dataPath(city, name)}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: change((await response.json()) as Content) });
  });
  await page.reload();
}

/** Shows a single request on the map, because whether real ones stand apart differs per snapshot. */
async function openWithOnePoint(page: Page, city: CityConfig) {
  await reloadWith<Period>(page, city, initialRange, (period) => ({
    ...period,
    points: period.points.slice(-1),
  }));
  const point = page.locator('.map-point');
  await expect(point).toHaveCount(1);
  return point;
}

/** Picks a date range and waits until its figures are on the page. */
async function chooseRange(page: Page, range: string) {
  await filter(page, 'range').selectOption(range);
  await expect(status(page)).toContainText('from the saved snapshot');
}

for (const city of cities) {
  test.describe(city.name, () => {
    // The snapshot is refreshed every week, so no test may depend on the figures or types in it.
    // No test depends on the city's service or on the map's tile server either.
    test.beforeEach(async ({ page }) => {
      await page.route('https://tile.openstreetmap.org/**', (route) =>
        route.fulfill({ contentType: 'image/png', body: transparentPixel }),
      );
      await page.route(dataService, (route) => route.abort());
      await page.goto(`./${pagePath(city)}`);
      await expect(status(page)).toContainText('from the saved snapshot');
    });

    test.describe('axe finds no violations', () => {
      test('on the first view', async ({ page }) => {
        await expectNoViolations(page);
      });

      test('with filters applied and every table open', async ({ page }) => {
        await chooseRange(page, shortRange);
        await filter(page, 'area').selectOption({ index: city.areas.length });
        await filter(page, 'type').selectOption({ index: 2 });
        for (const toggle of await page.locator('summary').all()) await toggle.click();
        await expect(page.locator('#timeline-table')).toBeVisible();
        await expectNoViolations(page);
      });

      test('with 12 months shown', async ({ page }) => {
        await chooseRange(page, yearRange);
        for (const toggle of await page.locator('summary').all()) await toggle.click();
        await expect(page.locator('#timeline-table tbody tr')).toHaveCount(12);
        await expectNoViolations(page);
      });

      test('with a comparison and every table open', async ({ page }) => {
        await filter(page, 'compare').selectOption('last-year');
        await expect(status(page)).toContainText('Compared with');
        for (const toggle of await page.locator('summary').all()) await toggle.click();
        await expect(page.locator('#timeline-legend')).toBeVisible();
        await expectNoViolations(page);
      });

      test('after a date range fails to load', async ({ page }) => {
        const initial = (await status(page).textContent()) ?? '';
        await page.route(`**/${dataPath(city, yearRange)}`, (route) => route.abort());
        await filter(page, 'range').selectOption(yearRange);
        await expect(page.getByRole('alert')).toContainText('could not be loaded');
        await expect(filter(page, 'range')).toHaveValue(initialRange);
        await expect(status(page)).toHaveText(initial);
        await expectNoViolations(page);
      });

      test('with a map popup open', async ({ page }) => {
        const point = await openWithOnePoint(page, city);
        await point.press('Enter');
        await expect(page.locator('.leaflet-popup')).toHaveCSS('opacity', '1'); // Faded in.
        await expectNoViolations(page);
      });

      if (city.live) {
        test('while live data is loading', async ({ page }) => {
          await page.route(dataService, () => {}); // Never answers.
          await page.getByRole('radio', { name: 'Live data' }).check();
          await expect(page.getByRole('progressbar')).toBeVisible();
          await expectNoViolations(page);
        });

        test('after live data fails', async ({ page }) => {
          await page.route(dataService, (route) => route.fulfill({ status: 400, json: {} }));
          await page.getByRole('radio', { name: 'Live data' }).click();
          await expect(page.getByRole('alert')).toContainText('Live data could not be loaded');
          await expect(page.getByRole('radio', { name: 'Snapshot' })).toBeChecked();
          await expect(status(page)).toContainText('from the saved snapshot');
          await expectNoViolations(page);
        });
      }
    });

    test.describe('keyboard', () => {
      test('the first Tab stop skips to the main content', async ({ page }) => {
        await page.keyboard.press('Tab');
        const skipLink = page.getByRole('link', { name: 'Skip to main content' });
        await expect(skipLink).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.locator('main')).toBeFocused();
      });

      test('Tab reaches every control and leaves the map again', async ({ page }) => {
        const reached = new Set<string>();
        for (let presses = 0; presses < 200; presses += 1) {
          await page.keyboard.press('Tab');
          const focused = await page.evaluate(() => {
            const element = document.activeElement;
            if (!element || element === document.body) return null;
            const { outlineStyle } = getComputedStyle(element);
            return {
              name: element.id || element.textContent.trim().replace(/\s+/g, ' '),
              hasOutline: outlineStyle !== 'none',
            };
          });
          if (!focused) break; // Past the last control, so nothing trapped the focus.
          expect(focused.hasOutline, `"${focused.name}" shows its focus`).toBe(true);
          reached.add(focused.name);
        }
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        for (const name of [
          'filter-range',
          'filter-area',
          'filter-type',
          'filter-compare',
          'Reset filters',
          'View as table: top complaint types',
          'Skip the map',
          'map-canvas',
        ]) {
          expect([...reached]).toContain(name);
        }
      });

      test('a popup opens with Enter and closes with Escape, keeping the focus', async ({
        page,
      }) => {
        const point = await openWithOnePoint(page, city);
        await point.press('Enter');
        await expect(page.locator('.leaflet-popup')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('.leaflet-popup')).toHaveCount(0);
        await expect(point).toBeFocused();
      });
    });

    test('every chart has a name and a table with its figures', async ({ page }) => {
      const rows = {
        types: settings.topTypeCount,
        areas: city.areas.length,
        timeline: Math.max(...settings.rangeDays),
      };
      for (const [chart, count] of Object.entries(rows)) {
        await expect(page.locator(`#${chart}-chart`)).toHaveAccessibleName(/chart of/);
        const table = page.locator(`#${chart}-table`);
        await expect(table).toBeHidden();
        await page.locator('details', { has: table }).locator('summary').press('Enter');
        await expect(table).toBeVisible();
        await expect(table.locator('tbody tr')).toHaveCount(count);
        await expect(table.locator('caption')).not.toBeEmpty();
      }
    });

    test('filter changes are announced and reset returns to the start', async ({ page }) => {
      await expect(status(page)).toHaveRole('status');
      const initial = (await status(page).textContent()) ?? '';
      await filter(page, 'area').selectOption({ index: 1 });
      await expect(status(page)).toContainText(city.areas[0]?.label ?? '');
      await page.getByRole('button', { name: 'Reset filters' }).click();
      await expect(status(page)).toHaveText(initial);
    });

    test('months and the year are shown, named and described as such', async ({ page }) => {
      const heading = page.locator('#timeline-heading');
      const estimateNote = page.locator('#estimate-note');
      await expect(heading).toHaveText('Requests per day');
      await expect(estimateNote).toBeHidden();

      await chooseRange(page, yearRange);
      await expect(heading).toHaveText('Requests per month');
      await expect(page.locator('#timeline-chart')).toHaveAccessibleName(/requests per month/);
      await expect(estimateNote).toContainText('close estimates');

      const months = filter(page, 'range').locator('optgroup option');
      await expect(months).toHaveCount(settings.historyMonths);
      const month = (await months.last().getAttribute('value')) ?? '';
      await chooseRange(page, month);
      await expect(heading).toHaveText('Requests per day');
      await expect(estimateNote).toBeHidden();
      const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0));
      await expect(page.locator('#timeline-table tbody tr')).toHaveCount(lastDay.getUTCDate());
    });

    test('a comparison is written out next to the figures, the chart and the tables', async ({
      page,
    }) => {
      const earlierDays = page.locator('#timeline-table tbody td:nth-child(3)');
      await expect(page.locator('#kpi-total-change')).toBeHidden();
      await expect(page.locator('#timeline-legend')).toBeHidden();
      await expect(earlierDays).toHaveCount(0);

      await filter(page, 'compare').selectOption('previous');
      await expect(status(page)).toContainText('Compared with');
      await expect(page.locator('#kpi-total-change')).toContainText(/from [\d,]+$/);
      await expect(page.locator('#kpi-week-change')).toContainText(/from [\d.]+%$/);
      await expect(page.locator('#timeline-chart')).toHaveAccessibleName(/as a dashed line/);
      await expect(page.locator('#timeline-legend span')).toHaveText([/\d{4}/, /\d{4}/]);
      await expect(earlierDays).toHaveCount(Math.max(...settings.rangeDays));
      for (const table of ['types', 'timeline', 'map']) {
        await expect(page.locator(`#${table}-table caption`)).toContainText('Earlier:');
      }

      await page.getByRole('button', { name: 'Reset filters' }).click();
      await expect(page.locator('#kpi-total-change')).toBeHidden();
      await expect(filter(page, 'compare')).toHaveValue('none');
    });

    test('the page says so when there is no earlier period', async ({ page }) => {
      const oldest = filter(page, 'range').locator('optgroup option').last();
      await chooseRange(page, (await oldest.getAttribute('value')) ?? '');
      await filter(page, 'compare').selectOption('previous');
      await expect(status(page)).toContainText('nothing to compare with');
      await expect(page.locator('#kpi-total-change')).toBeHidden();
    });

    test('a comparison that fails to load leaves the figures as they were', async ({ page }) => {
      const initial = (await status(page).textContent()) ?? '';
      await page.route(`**/${dataPath(city, `${initialRange}-previous`)}`, (route) =>
        route.abort(),
      );
      await filter(page, 'compare').selectOption('previous');
      await expect(page.getByRole('alert')).toContainText('could not be loaded');
      await expect(filter(page, 'compare')).toHaveValue('none');
      await expect(status(page)).toHaveText(initial);
    });

    if (city.live) {
      test('live data is off for comparisons', async ({ page }) => {
        await filter(page, 'compare').selectOption('previous');
        await expect(page.getByRole('radio', { name: 'Live data' })).toBeDisabled();
      });

      test('live data is off for months, and choosing one returns to the snapshot', async ({
        page,
      }) => {
        await page.route(dataService, () => {}); // Never answers.
        const live = page.getByRole('radio', { name: 'Live data' });
        await live.check();
        await chooseRange(page, yearRange);
        await expect(live).toBeDisabled();
        await expect(live).toHaveAccessibleDescription(/not months/);
        await expect(page.getByRole('radio', { name: 'Snapshot' })).toBeChecked();
        await expect(page.locator('#progress')).toBeHidden();
        await chooseRange(page, initialRange);
        await expect(live).toBeEnabled();
      });
    }

    // Devices differ in their system font. Verdana and its Linux twin are among the widest.
    for (const font of ['system-ui', 'Verdana, "DejaVu Sans"']) {
      test(`nothing scrolls sideways with any area or type, tables open, in ${font}`, async ({
        page,
      }) => {
        await page.addStyleTag({ content: `body { font-family: ${font} !important; }` });
        for (const toggle of await page.locator('summary').all()) await toggle.click();
        const month = await filter(page, 'range')
          .locator('optgroup option')
          .first()
          .getAttribute('value');
        const tooWide: string[] = [];
        const ranges = [...settings.rangeDays.map(daysRange), yearRange, month ?? ''];
        const choices = ranges.flatMap((range) => [
          { range, compare: 'none' },
          { range, compare: 'last-year' },
        ]);
        for (const { range, compare } of choices) {
          await filter(page, 'compare').selectOption(compare);
          await chooseRange(page, range);
          if (compare !== 'none') await expect(status(page)).toContainText('Compared with');
          // The figures of this range are loaded now, so the other filters apply at once.
          const found = await page.evaluate(() => {
            const form = document.getElementById('filter-form') as HTMLFormElement;
            const wide: string[] = [];
            // One filter at a time: the longest names and largest numbers show when the other is "All".
            for (const name of ['area', 'type']) {
              const select = form.elements.namedItem(name) as HTMLSelectElement;
              for (const { value } of [...select.options].reverse()) {
                select.value = value;
                form.dispatchEvent(new Event('change'));
                const { scrollWidth, clientWidth } = document.documentElement;
                if (scrollWidth > clientWidth) wide.push(`${name} ${value}`);
              }
            }
            return wide;
          });
          tooWide.push(...found.map((filters) => `${range}, ${compare}: ${filters}`));
        }
        expect(tooWide).toEqual([]);
      });
    }

    test('text spacing overrides do not cut off text', async ({ page }) => {
      // The values WCAG 2.1 criterion 1.4.12 asks pages to tolerate.
      await page.addStyleTag({
        content: `* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
      p { margin-bottom: 2em !important; }`,
      });
      const clipped = await page.evaluate(() =>
        [...document.querySelectorAll('h1, h2, h3, p, dt, dd, label, a, button, summary, th, td')]
          .filter((element) => !element.closest('#map-canvas') && element.checkVisibility())
          .filter(
            (element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0,
          )
          .map((element) => element.textContent.trim()),
      );
      expect(clipped).toEqual([]);
    });

    test.describe('with reduced motion', () => {
      test.use({ contextOptions: { reducedMotion: 'reduce' } });

      test('the map does not animate', async ({ page }) => {
        await expect(page.locator('#map-canvas')).not.toHaveClass(/leaflet-(zoom|fade)-anim/);
      });

      if (city.live) {
        test('loading shows as text, without the moving bar', async ({ page }) => {
          await page.route(dataService, () => {}); // Never answers.
          await page.getByRole('radio', { name: 'Live data' }).check();
          await expect(status(page)).toContainText('Loading live data');
          await expect(page.locator('#progress')).toBeHidden();
        });
      }
    });

    test('old figures come with a warning, and current ones do not', async ({ page }) => {
      const notice = page.locator('#data-age');

      await reloadWith<CityIndex>(page, city, 'index', (index) => ({
        ...index,
        generated_at: `${addDays(index.data_end, 56)}T12:00:00Z`,
      }));
      await expect(notice).toContainText('The city’s data is behind');
      await expectNoViolations(page);

      await reloadWith<CityIndex>(page, city, 'index', (index) => {
        const today = new Date().toISOString();
        return { ...index, generated_at: today, data_end: addDays(today.slice(0, 10), -2) };
      });
      await expect(status(page)).toContainText('from the saved snapshot');
      await expect(notice).toBeHidden();
    });

    test('live data is offered only where the city has it', async ({ page }) => {
      await expect(page.getByRole('radio')).toHaveCount(city.live ? 2 : 0);
    });

    test('the page names its city and links to the others', async ({ page }) => {
      await expect(page).toHaveTitle(`${city.name} 311 Dashboard`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        `${city.name} 311 Dashboard`,
      );
      const picker = page.getByRole('navigation', { name: 'Cities' });
      await expect(picker.getByRole('link')).toHaveText(cities.map(({ name }) => name));
      await expect(picker.locator('[aria-current="page"]')).toHaveText(city.name);
      for (const other of cities) {
        await picker.getByRole('link', { name: other.name }).click();
        await expect(page).toHaveTitle(`${other.name} 311 Dashboard`);
        await expect(status(page)).toContainText(`all complaint types, ${other.name}`);
      }
    });
  });
}
