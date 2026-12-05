import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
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
  // Markers fade in for a moment after the map zooms. Half transparent text has no contrast yet.
  await expect
    .poll(() =>
      page
        .locator('.leaflet-marker-icon')
        .evaluateAll((markers) => markers.every((icon) => getComputedStyle(icon).opacity === '1')),
    )
    .toBe(true);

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

/** The zoom level of the map's background. */
const mapZoom = (page: Page) =>
  page.locator('#map-canvas').evaluate((element) => {
    const tiles = [...element.querySelectorAll<HTMLImageElement>('img.leaflet-tile')];
    return Math.max(...tiles.map(({ src }) => Number(new URL(src).pathname.split('/')[1])));
  });

/** The colour that fills most of the chart of complaint types. */
const chartColor = (page: Page) =>
  page.locator('#types-chart').evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const counts = new Map<string, number>();
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] !== 255) continue;
      const color = `rgb(${data.slice(index, index + 3).join(', ')})`;
      counts.set(color, (counts.get(color) ?? 0) + 1);
    }
    return [...counts].sort(([, one], [, other]) => other - one)[0]?.[0];
  });
/** The colour it should have in the current theme. */
const seriesColor = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--series)';
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  });

/** The colours of the axis labels of the timeline: the ones left of it and the ones below it. */
const axisLabelColors = (page: Page) =>
  page.locator('#timeline-chart').evaluate((canvas: HTMLCanvasElement) => {
    // Opaque pixels are the cores of the letters, which have the exact colour of the text.
    const mostCommon = (x: number, y: number, width: number, height: number) => {
      const { data } = canvas.getContext('2d')!.getImageData(x, y, width, height);
      const counts = new Map<string, number>();
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] !== 255) continue;
        const color = `rgb(${data.slice(index, index + 3).join(', ')})`;
        counts.set(color, (counts.get(color) ?? 0) + 1);
      }
      return [...counts].sort(([, one], [, other]) => other - one)[0]?.[0];
    };
    const ratio = canvas.width / canvas.clientWidth;
    return [
      mostCommon(0, 0, Math.round(24 * ratio), canvas.height),
      mostCommon(0, canvas.height - Math.round(10 * ratio), canvas.width, Math.round(10 * ratio)),
    ];
  });
/** The colour of a design token in the current theme. */
const tokenColor = (page: Page, name: string) =>
  page.evaluate((token) => {
    const probe = document.createElement('i');
    probe.style.color = `var(--${token})`;
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  }, name);

/** On phones, the filters are behind a button. */
async function openFilters(page: Page) {
  const toggle = page.locator('#filter-toggle');
  if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) === 'false') {
    await toggle.click();
  }
}

async function choose(
  page: Page,
  name: Parameters<typeof filter>[1],
  option: Parameters<Locator['selectOption']>[0],
) {
  await openFilters(page);
  await filter(page, name).selectOption(option);
}

async function chooseLive(page: Page) {
  await openFilters(page);
  await page.getByRole('radio', { name: 'Live data' }).check();
}

/** Picks a date range and waits until its figures are on the page. */
async function chooseRange(page: Page, range: string) {
  await choose(page, 'range', range);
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

    for (const colorScheme of ['light', 'dark'] as const) {
      test.describe(`axe finds no violations in the ${colorScheme} theme`, () => {
        test.use({ colorScheme });

        test('on the first view', async ({ page }) => {
          await expectNoViolations(page);
        });

        test('with filters applied and every table open', async ({ page }) => {
          await chooseRange(page, shortRange);
          await choose(page, 'area', { index: city.areas.length });
          await choose(page, 'type', { index: 2 });
          for (const toggle of await page.locator('summary').all()) await toggle.click();
          await expect(page.locator('#timeline-table')).toBeVisible();
          await expectNoViolations(page);
        });

        test('with filter tags and another area chart', async ({ page }) => {
          await choose(page, 'area', { index: 1 });
          await choose(page, 'compare', 'last-year');
          await page.getByRole('radio', { name: 'Within 7 days' }).check();
          await expect(page.locator('#active-filters button')).toHaveCount(2);
          await expectNoViolations(page);
        });

        test('with the map expanded', async ({ page }) => {
          await page.getByRole('button', { name: 'Expand map' }).click();
          await expectNoViolations(page);
        });

        test('with an explanation open', async ({ page }) => {
          await page.locator('[popovertarget=help-median]').click();
          await expect(page.locator('#help-median')).toBeVisible();
          await expectNoViolations(page);
        });

        test('with 12 months shown', async ({ page }) => {
          await chooseRange(page, yearRange);
          for (const toggle of await page.locator('summary').all()) await toggle.click();
          await expect(page.locator('#timeline-table tbody tr')).toHaveCount(12);
          await expectNoViolations(page);
        });

        test('with a comparison and every table open', async ({ page }) => {
          await choose(page, 'compare', 'last-year');
          await expect(status(page)).toContainText('Compared with');
          for (const toggle of await page.locator('summary').all()) await toggle.click();
          await expect(page.locator('#timeline-legend')).toBeVisible();
          await expectNoViolations(page);
        });

        test('after a date range fails to load', async ({ page }) => {
          const initial = (await status(page).textContent()) ?? '';
          await page.route(`**/${dataPath(city, yearRange)}`, (route) => route.abort());
          await choose(page, 'range', yearRange);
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
            await chooseLive(page);
            await expect(page.getByRole('progressbar')).toBeVisible();
            await expectNoViolations(page);
          });

          test('after live data fails', async ({ page }) => {
            await page.route(dataService, (route) => route.fulfill({ status: 400, json: {} }));
            await openFilters(page);
            await page.getByRole('radio', { name: 'Live data' }).click();
            await expect(page.getByRole('alert')).toContainText('Live data could not be loaded');
            await expect(page.getByRole('radio', { name: 'Snapshot' })).toBeChecked();
            await expect(status(page)).toContainText('from the saved snapshot');
            await expectNoViolations(page);
          });
        }
      });
    }

    test.describe('keyboard', () => {
      test('the first Tab stop skips to the main content', async ({ page }) => {
        await page.keyboard.press('Tab');
        const skipLink = page.getByRole('link', { name: 'Skip to main content' });
        await expect(skipLink).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.locator('main')).toBeFocused();
      });

      test('Tab reaches every control and leaves the map again', async ({ page }) => {
        await openFilters(page);
        await page.evaluate(() => {
          // Where Tab starts from. Without this it goes on after the button that opened the filters.
          document.querySelector<HTMLElement>('.skip-link')?.focus();
        });
        const reached = new Set<string>();
        for (let presses = 0; presses < 200; presses += 1) {
          await page.keyboard.press('Tab');
          const readFocus = () =>
            page.evaluate(() => {
              const element = document.activeElement;
              if (!element || element === document.body) return null;
              const { outlineStyle } = getComputedStyle(element);
              const { left, top, width, height } = element.getBoundingClientRect();
              return {
                name: element.id || element.textContent.trim().replace(/\s+/g, ' '),
                hasOutline: outlineStyle !== 'none',
                // Something else is on top when the filter bar covers the control.
                isCovered: !document
                  .elementsFromPoint(left + Math.min(width, innerWidth) / 2, top + height / 2)
                  .slice(0, 1)
                  .some((topmost) => element.contains(topmost) || topmost.contains(element)),
              };
            });
          let focused = await readFocus();
          // The map glides until the marker with the focus is clear of its edges.
          for (let checks = 0; focused?.isCovered && checks < 10; checks += 1) {
            await page.waitForTimeout(100);
            focused = await readFocus();
          }
          if (!focused) break; // Past the last control, so nothing trapped the focus.
          expect(focused.hasOutline, `"${focused.name}" shows its focus`).toBe(true);
          expect(focused.isCovered, `"${focused.name}" is covered`).toBe(false);
          reached.add(focused.name);
        }
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        for (const name of [
          'filter-range',
          'filter-area',
          'filter-type',
          'filter-compare',
          'Reset filters',
          'theme-toggle',
          'download',
          'Minneapolis',
          'About this data',
          'View as table: top complaint types',
          'Skip the map',
          'map-size',
          'map-canvas',
        ]) {
          expect([...reached]).toContain(name);
        }
      });

      test('a control under the filter bar moves into view when it gets focus', async ({
        page,
      }) => {
        const { hidden, checked } = await page.evaluate(() => {
          const bar = document.getElementById('filters');
          const controls = [
            ...document.querySelectorAll<HTMLElement>('main :is(a, button, summary)'),
          ].filter(
            (element) =>
              element.checkVisibility() && !element.closest('#map-canvas, .skip-link, [popover]'),
          );
          const isHidden = (element: HTMLElement) => {
            element.blur();
            scrollBy(0, element.getBoundingClientRect().top - 5);
            element.focus();
            const barEnd = bar?.getBoundingClientRect().bottom ?? 0;
            return element.getBoundingClientRect().top < barEnd;
          };
          return {
            hidden: controls
              .filter(isHidden)
              .map(({ ariaLabel, textContent }) => ariaLabel ?? textContent),
            checked: controls.length,
          };
        });
        expect(checked).toBeGreaterThan(5);
        expect(hidden).toEqual([]);
      });

      test('a question mark opens its explanation, and Escape closes it', async ({ page }) => {
        for (const button of await page.locator('main .help').all()) {
          const text = page.locator(`#${(await button.getAttribute('popovertarget')) ?? ''}`);
          await expect(button).toHaveAccessibleName(/^(About|How)/);
          await expect(text).toBeHidden();
          await button.press('Enter');
          await expect(text).toBeVisible();
          await expect(text).toBeInViewport({ ratio: 0.99 });
          await page.keyboard.press('Escape');
          await expect(text).toBeHidden();
          await expect(button).toBeFocused();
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

    test('phones fold the filters behind a button that says what is chosen', async ({ page }) => {
      const toggle = page.locator('#filter-toggle');
      test.skip(!(await toggle.isVisible()), 'There is room for the filters.');
      await expect(toggle).toHaveText('Filters: Latest 30 days');
      await expect(filter(page, 'area')).toBeHidden();
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await filter(page, 'area').selectOption({ index: 1 });
      await expect(toggle).toContainText(city.areas[0]?.label ?? '');
      await filter(page, 'area').press('Escape');
      await expect(filter(page, 'area')).toBeHidden();
      await expect(toggle).toBeFocused();
    });

    test('the filter bar stays on screen, except on low screens', async ({ page }) => {
      const barTop = () =>
        page.evaluate(() => {
          scrollTo(0, 1000);
          return document.getElementById('filters')?.getBoundingClientRect().top;
        });
      expect(await barTop()).toBe(0);
      // A laptop window at 200% zoom, or a phone on its side.
      await page.setViewportSize({ width: 720, height: 400 });
      expect(await barTop()).toBeLessThan(-100);
    });

    test('cards next to each other have the same height, and the page is centred', async ({
      page,
    }) => {
      for (const compare of ['none', 'previous']) {
        await choose(page, 'compare', compare);
        await expect(status(page)).toContainText(
          compare === 'none' ? 'saved snapshot' : 'Compared',
        );
        const uneven = await page.evaluate(() => {
          const problems: string[] = [];
          const cards = [...document.querySelectorAll<HTMLElement>('main .card')];
          const boxes = cards.map((card) => ({ card, box: card.getBoundingClientRect() }));
          const first = boxes[0]?.box.left ?? 0;
          for (const { card, box } of boxes) {
            const name = card.querySelector('dt, h2, h3')?.textContent.trim() ?? '';
            const row = boxes.filter((other) => Math.abs(other.box.top - box.top) < 2);
            if (row.some((other) => Math.abs(other.box.height - box.height) > 1)) {
              problems.push(`${name}: height`);
            }
            const left = Math.min(...row.map((other) => other.box.left));
            const right = Math.max(...row.map((other) => other.box.right));
            const width = document.documentElement.clientWidth;
            if (left !== first || Math.abs(left - (width - right)) > 1) {
              problems.push(`${name}: margins`);
            }
            // The padding above the first and below the last line.
            const lines = [...card.querySelectorAll(':scope > :not(.skip-link)')]
              .map((child) => child.getBoundingClientRect())
              .filter(({ height }) => height > 0);
            const above = Math.min(...lines.map(({ top }) => top)) - box.top;
            const below = box.bottom - Math.max(...lines.map(({ bottom }) => bottom));
            if (Math.abs(above - below) > 10)
              problems.push(`${name}: ${above} above, ${below} below`);
          }
          return problems;
        });
        expect(uneven, `compared with ${compare}`).toEqual([]);
      }
    });

    test('the page hardly moves while it loads', async ({ page }) => {
      await page.addInitScript(() => {
        const shifts = { total: 0 };
        Object.assign(window, { shifts });
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            shifts.total += (entry as PerformanceEntry & { value: number }).value;
          }
        }).observe({ type: 'layout-shift', buffered: true });
      });
      await page.reload();
      await expect(status(page)).toContainText('from the saved snapshot');
      await page.waitForTimeout(500);
      const total = await page.evaluate(
        () => (window as unknown as { shifts: { total: number } }).shifts.total,
      );
      expect(total).toBeLessThan(0.1); // What Google calls good.
    });

    test('filter changes are announced and reset returns to the start', async ({ page }) => {
      await expect(status(page)).toHaveRole('status');
      const initial = (await status(page).textContent()) ?? '';
      await choose(page, 'area', { index: 1 });
      await expect(status(page)).toContainText(city.areas[0]?.label ?? '');
      await openFilters(page);
      await page.getByRole('button', { name: 'Reset filters' }).click();
      await expect(status(page)).toHaveText(initial);
    });

    test('the address holds the choices, so a link or a reload shows the same', async ({
      page,
    }) => {
      expect(new URL(page.url()).search).toBe('');
      await choose(page, 'area', { index: 1 });
      await choose(page, 'type', { index: 2 });
      await choose(page, 'compare', 'last-year');
      await chooseRange(page, yearRange);
      await page.getByRole('radio', { name: 'Requests', exact: true }).check();
      const { searchParams } = new URL(page.url());
      expect([...searchParams.keys()].sort()).toEqual([
        'area',
        'compare',
        'measure',
        'range',
        'type',
      ]);
      const shown = (await status(page).textContent()) ?? '';

      await page.reload();
      await expect(status(page)).toHaveText(shown);
      await expect(filter(page, 'range')).toHaveValue(yearRange);
      await expect(filter(page, 'area')).toHaveValue(city.areas[0]?.value ?? '');
      await expect(page.getByRole('radio', { name: 'Requests', exact: true })).toBeChecked();
      await expect(page.locator('#areas-heading')).toContainText('Number of requests');

      await openFilters(page);
      await page.getByRole('button', { name: 'Reset filters' }).click();
      await expect(filter(page, 'range')).toHaveValue(initialRange);
      await expect(page).toHaveURL((url) => url.search === '');
    });

    test('going back keeps the filters and the address in step', async ({ page }) => {
      await choose(page, 'area', { index: 1 });
      await page.getByRole('link', { name: 'About this data' }).click();
      await choose(page, 'area', { index: 2 });
      await expect(status(page)).toContainText(city.areas[1]?.label ?? '');
      await page.goBack();
      await expect(filter(page, 'area')).toHaveValue(city.areas[0]?.value ?? '');
      await expect(status(page)).toContainText(city.areas[0]?.label ?? '');
    });

    test('a link works for types outside the menu, and not for made-up values', async ({
      page,
    }) => {
      const read = async <Content>(name: string) =>
        (await (await page.request.get(`./${dataPath(city, name)}`)).json()) as Content;
      const { types: offered } = await read<CityIndex>('index');
      const { types } = await read<Period>(initialRange);
      const rare = types.find((type) => !offered.includes(type)) ?? '';
      expect(rare).not.toBe('');
      await page.goto(`./${pagePath(city)}?${new URLSearchParams({ type: rare }).toString()}`);
      await expect(filter(page, 'type')).toHaveValue(rare);
      await expect(status(page)).toContainText(rare);
      await expect(page.getByRole('alert')).toBeEmpty();

      for (const query of ['type=Made+up', 'area=made-up', 'range=1999-01', 'measure=made-up']) {
        await page.goto(`./${pagePath(city)}?compare=previous&${query}`);
        await expect(page.getByRole('alert')).toContainText('Part of this link');
        await expect(status(page)).toContainText(`all complaint types, ${city.name}`);
        await expect(status(page)).toContainText('Compared with');
        await expect(page).toHaveURL((url) => url.search === '?compare=previous');
        await expect(page.getByText('Made up')).toHaveCount(0);
      }
    });

    test('clicking a bar or its name filters by it, and clicking it again shows all', async ({
      page,
    }) => {
      for (const [name, chart] of [
        ['type', 'types'],
        ['area', 'areas'],
      ] as const) {
        const canvas = page.locator(`#${chart}-chart`);
        const rows = page.locator(`#${chart}-table tbody tr`);
        const second = (await rows.nth(1).locator('th').textContent()) ?? '';
        const clickSecond = async (x: number) => {
          const { height } = (await canvas.boundingBox()) ?? { height: 0 };
          await canvas.click({ position: { x, y: (height / (await rows.count())) * 1.5 } });
        };
        await clickSecond(20); // The name.
        await expect(filter(page, name).locator('option:checked')).toHaveText(second);
        await expect(status(page)).toContainText(second);
        await clickSecond(150); // The bar's row.
        await expect(filter(page, name)).toHaveValue('all');
      }
    });

    test('every choice gets a tag that removes it, without losing the focus', async ({ page }) => {
      const tags = page.locator('#active-filters button');
      await expect(page.locator('#active-filters')).toBeHidden();
      await choose(page, 'area', { index: 1 });
      await choose(page, 'compare', 'previous');
      await chooseRange(page, yearRange);
      await expect(tags).toHaveCount(3);
      await expect(tags.nth(0)).toHaveAccessibleName(/^Remove Date range: Latest 12 full months/);
      await expect(tags.nth(1)).toContainText(city.areas[0]?.label ?? '');

      await tags.nth(0).press('Enter');
      await expect(filter(page, 'range')).toHaveValue(initialRange);
      await expect(tags).toHaveCount(2);
      await expect(tags.nth(0)).toBeFocused();
      await tags.nth(1).press('Enter');
      await expect(tags).toHaveCount(1);
      await expect(tags.nth(0)).toBeFocused();
      await tags.nth(0).press('Enter');
      await expect(page.locator('#active-filters')).toBeHidden();
      await expect(status(page)).toBeFocused();
    });

    test('the area chart switches between three figures, and so does its table', async ({
      page,
    }) => {
      const heading = page.locator('#areas-heading');
      const chart = page.locator('#areas-chart');
      const columns = page.locator('#areas-table thead');
      await expect(heading).toContainText('Median hours to close');
      for (const [choice, title, column] of [
        ['Requests', 'Number of requests', 'Share'],
        ['Within 7 days', 'Share closed within 7 days', 'Within 7 days'],
        ['Median time', 'Median hours to close', 'Median hours'],
      ] as const) {
        await page.getByRole('radio', { name: choice, exact: true }).check();
        await expect(heading).toContainText(title);
        await expect(chart).toHaveAccessibleName(new RegExp(title, 'i'));
        await expect(columns).toContainText(column);
      }
      // None of the latest 7 days is 7 days old, so nothing can be said yet.
      await page.getByRole('radio', { name: 'Within 7 days' }).check();
      await chooseRange(page, shortRange);
      await expect(page.locator('#areas-summary')).toContainText('at least 7 days old');
    });

    // Leaflet starts a zoom on the next frame: 0 changes the area before that, 60 while it runs.
    for (const delay of [0, 60]) {
      test(`the map follows a change of the area ${delay} ms after a zoom`, async ({ page }) => {
        const map = page.locator('#map-canvas');
        await map.scrollIntoViewIfNeeded();
        await expect(map.locator('.leaflet-tile-loaded').first()).toBeAttached();
        const before = await mapZoom(page);
        await choose(page, 'area', { index: 1 });
        await page.waitForTimeout(400);
        await page.evaluate(async (time) => {
          document.querySelector<HTMLElement>('.leaflet-control-zoom-in')?.click();
          if (time > 0) await new Promise((resolve) => setTimeout(resolve, time));
          const select = document.querySelector<HTMLSelectElement>('#filter-area');
          if (select) select.selectedIndex = 0;
          select?.dispatchEvent(new Event('change', { bubbles: true }));
        }, delay);
        await page.waitForTimeout(600); // A zoom takes 250 ms, and must not come back after it.
        await expect.poll(() => mapZoom(page)).toBe(before);
      });
    }

    test('the map expands with its content, and goes back to how it was', async ({ page }) => {
      const map = page.locator('#map-canvas');
      const size = async () => (await map.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
      const zoomOf = () => mapZoom(page);
      await map.scrollIntoViewIfNeeded();
      await expect(map.locator('.leaflet-tile-loaded').first()).toBeAttached();
      const before = { ...(await size()), zoom: await zoomOf() };

      await page.getByRole('button', { name: 'Expand map' }).press('Enter');
      const smaller = page.getByRole('button', { name: 'Make map smaller' });
      await expect(smaller).toBeFocused();
      await expect(smaller).toBeInViewport({ ratio: 1 });
      await expect(map).toBeInViewport({ ratio: 0.95 });
      const after = await size();
      const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
      expect(after.height).toBeGreaterThan(height * 0.6);
      expect(after.width).toBeGreaterThan(width * 0.8);
      expect(after.width * after.height).toBeGreaterThan(before.width * before.height * 1.2);
      await expect.poll(zoomOf).toBeGreaterThanOrEqual(before.zoom);
      // The other filters still work, and the page still fits.
      await choose(page, 'area', { index: 1 });
      await expect(status(page)).toContainText(city.areas[0]?.label ?? '');
      await choose(page, 'area', { index: 0 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(0);

      await smaller.press('Enter');
      await expect(page.getByRole('button', { name: 'Expand map' })).toBeFocused();
      const restored = await size();
      expect([restored.width, restored.height]).toEqual([before.width, before.height]);
      await expect.poll(zoomOf).toBe(before.zoom);
    });

    test.describe('on a sharp screen', () => {
      test.use({ deviceScaleFactor: 2, colorScheme: 'dark' });

      test('the map shows no lines between its tiles, wherever it starts', async ({ page }) => {
        const gray = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 256;
          const context = canvas.getContext('2d');
          if (context) context.fillStyle = 'rgb(128, 128, 128)';
          context?.fillRect(0, 0, 256, 256);
          return canvas.toDataURL().split(',')[1] ?? '';
        });
        await page.route('https://tile.openstreetmap.org/**', (route) =>
          route.fulfill({ contentType: 'image/png', body: Buffer.from(gray, 'base64') }),
        );
        const map = page.locator('#map-canvas');
        await page.reload();
        // Text above the map can end between two pixels, and so can the map.
        await page.addStyleTag({
          content: `#map-canvas { top: 0.3px; left: 0.3px; }
            .leaflet-marker-pane, .leaflet-control-container, .map-size { display: none; }`,
        });
        await map.scrollIntoViewIfNeeded();
        await expect(map.locator('.leaflet-tile-loaded')).not.toHaveCount(0);
        for (const zoom of ['in', 'out', 'out']) {
          await page.waitForTimeout(600); // Until the tiles faded in.
          const picture = (await map.screenshot()).toString('base64');
          const lines = await page.evaluate(async (data) => {
            const image = new Image();
            image.src = `data:image/png;base64,${data}`;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext('2d');
            context?.drawImage(image, 0, 0);
            const pixels = context?.getImageData(0, 0, image.width, image.height).data ?? [];
            const centre =
              (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)) * 4;
            const reference = [0, 1, 2].map((offset) => pixels[centre + offset] ?? 0);
            let differing = 0;
            // Leaves out the rounded corners.
            for (let y = 16; y < image.height - 16; y += 1) {
              for (let x = 16; x < image.width - 16; x += 1) {
                const start = (y * image.width + x) * 4;
                const distance = Math.max(
                  ...reference.map((value, offset) =>
                    Math.abs((pixels[start + offset] ?? 0) - value),
                  ),
                );
                if (distance > 2) differing += 1;
              }
            }
            return differing;
          }, picture);
          expect(lines, `pixels that differ from the tiles, before zooming ${zoom}`).toBe(0);
          await page
            .locator(`.leaflet-control-zoom-${zoom}`)
            .evaluate((button: HTMLElement) => button.click());
        }
      });
    });

    test('months and the year are shown, named and described as such', async ({ page }) => {
      const heading = page.locator('#timeline-heading');
      const medianNote = page.locator('#kpi-median-note');
      await expect(heading).toHaveText('Requests per day');
      await expect(medianNote).not.toContainText('Estimate');

      await chooseRange(page, yearRange);
      await expect(heading).toHaveText('Requests per month');
      await expect(page.locator('#timeline-chart')).toHaveAccessibleName(/requests per month/);
      await expect(medianNote).toContainText('Estimate');

      const months = filter(page, 'range').locator('optgroup option');
      await expect(months).toHaveCount(settings.historyMonths);
      const month = (await months.last().getAttribute('value')) ?? '';
      await chooseRange(page, month);
      await expect(heading).toHaveText('Requests per day');
      await expect(medianNote).not.toContainText('Estimate');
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

      await choose(page, 'compare', 'previous');
      await expect(status(page)).toContainText('Compared with');
      await expect(page.locator('#kpi-total-change')).toContainText(/from [\d,]+$/);
      await expect(page.locator('#kpi-week-change')).toContainText(/from [\d.]+%$/);
      await expect(page.locator('#timeline-chart')).toHaveAccessibleName(/as a dashed line/);
      await expect(page.locator('#timeline-legend span')).toHaveText([/\d{4}/, /\d{4}/]);
      await expect(earlierDays).toHaveCount(Math.max(...settings.rangeDays));
      for (const table of ['types', 'timeline', 'map']) {
        await expect(page.locator(`#${table}-table caption`)).toContainText('Earlier:');
      }

      await openFilters(page);
      await page.getByRole('button', { name: 'Reset filters' }).click();
      await expect(page.locator('#kpi-total-change')).toBeHidden();
      await expect(filter(page, 'compare')).toHaveValue('none');
    });

    test('the page says so when there is no earlier period', async ({ page }) => {
      const oldest = filter(page, 'range').locator('optgroup option').last();
      await chooseRange(page, (await oldest.getAttribute('value')) ?? '');
      await choose(page, 'compare', 'previous');
      await expect(status(page)).toContainText('nothing to compare with');
      await expect(page.locator('#kpi-total-change')).toBeHidden();
    });

    test('a comparison that fails to load leaves the figures as they were', async ({ page }) => {
      const initial = (await status(page).textContent()) ?? '';
      await page.route(`**/${dataPath(city, `${initialRange}-previous`)}`, (route) =>
        route.abort(),
      );
      await choose(page, 'compare', 'previous');
      await expect(page.getByRole('alert')).toContainText('could not be loaded');
      await expect(filter(page, 'compare')).toHaveValue('none');
      await expect(status(page)).toHaveText(initial);
    });

    if (city.live) {
      test('live data is off for comparisons', async ({ page }) => {
        await choose(page, 'compare', 'previous');
        await expect(page.getByRole('radio', { name: 'Live data' })).toBeDisabled();
      });

      test('live data is off for months, and choosing one returns to the snapshot', async ({
        page,
      }) => {
        await page.route(dataService, () => {}); // Never answers.
        const live = page.getByRole('radio', { name: 'Live data' });
        await chooseLive(page);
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
          await choose(page, 'compare', compare);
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
            for (const measure of document.querySelectorAll<HTMLElement>('[name=measure]')) {
              measure.click();
              const { scrollWidth, clientWidth } = document.documentElement;
              if (scrollWidth > clientWidth) wide.push(`measure ${measure.id}`);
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
          .filter((element) => !element.closest('#map-canvas, .visually-hidden'))
          .filter((element) => element.checkVisibility())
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
          await chooseLive(page);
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
      await openFilters(page);
      await expect(page.locator('#source-form').getByRole('radio')).toHaveCount(city.live ? 2 : 0);
    });

    test('the theme follows the device until the button changes it', async ({ page }) => {
      const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      const chartColors = () => chartColor(page);
      const series = () => seriesColor(page);

      const light = await background();
      const lightSeries = await series();
      await expect.poll(chartColors).toBe(lightSeries);
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect.poll(background).not.toBe(light);
      const dark = await background();
      const darkSeries = await series();
      expect(darkSeries).not.toBe(lightSeries);
      await expect.poll(chartColors).toBe(darkSeries);

      await page.getByRole('button', { name: 'Light mode' }).press('Enter');
      await expect(page.getByRole('button', { name: 'Dark mode' })).toBeFocused();
      expect(await background()).toBe(light);
      await expect.poll(chartColors).toBe(lightSeries);
      // The choice stays, also on the pages of the other cities.
      await page.reload();
      expect(await background()).toBe(light);
      await page.goto(`./${pagePath(cities.find((other) => other !== city) ?? city)}`);
      expect(await background()).toBe(light);

      // Back to what the device uses, so the page follows the device again.
      await page.getByRole('button', { name: 'Dark mode' }).click();
      expect(await background()).toBe(dark);
      await page.emulateMedia({ colorScheme: 'light' });
      await expect.poll(background).toBe(light);
    });

    test('the axis labels change colour with the theme', async ({ page }) => {
      const labels = async () => {
        const expected = await tokenColor(page, 'ink-muted');
        return (await axisLabelColors(page)).every((color) => color === expected);
      };
      await expect.poll(labels).toBe(true);
      await page.getByRole('button', { name: 'Dark mode' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect.poll(labels).toBe(true);
    });

    // The same code for every city, and slow.
    if (city === cities[0]) {
      test('a change of theme while the charts appear does not get lost', async ({ page }) => {
        // Chart.js ends its first animation, after 300 ms, by putting back the options it began with.
        const stale: number[] = [];
        for (let delay = 240; delay <= 340; delay += 10) {
          await page.evaluate(() => localStorage.clear());
          await page.reload();
          await page.evaluate(async (time) => {
            const main = document.getElementById('main');
            while (main?.dataset.loading !== undefined) await new Promise(requestAnimationFrame);
            await new Promise((resolve) => setTimeout(resolve, time));
            document.getElementById('theme-toggle')?.click();
          }, delay);
          await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
          await page.waitForTimeout(400);
          if ((await chartColor(page)) !== (await seriesColor(page))) stale.push(delay);
        }
        expect(stale).toEqual([]);
      });
    }

    test('the theme is there before the page is drawn', async ({ page }) => {
      await page.getByRole('button', { name: 'Dark mode' }).click();
      await page.route('**/*.js', (route) => route.abort());
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      expect(
        await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
      ).toBe('dark');
    });

    test('the figures on the page can be downloaded', async ({ page }) => {
      await choose(page, 'area', { index: 1 });
      await expect(status(page)).toContainText(city.areas[0]?.label ?? '');
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Download these figures (CSV)' }).press('Enter'),
      ]);
      expect(download.suggestedFilename()).toMatch(
        new RegExp(`^311-${city.slug}-[\\d-]{10}-to-[\\d-]{10}\\.csv$`),
      );
      const text = await readFile(await download.path(), 'utf8');
      const total = (await page.locator('#kpi-total').textContent())?.replaceAll(',', '');
      const [, totals] = text.split('\r\n');
      expect(totals).toContain(`${city.name},Saved snapshot,Current,Total,`);
      expect(totals).toContain(`,${city.areas[0]?.label},All,${total},`);
    });

    test('a shared link has a picture and a description', async ({ page, request }) => {
      const meta = (name: string) =>
        page.locator(`meta[property="${name}"], meta[name="${name}"]`).getAttribute('content');
      expect(await meta('og:title')).toBe(`${city.name} 311 Dashboard`);
      expect(await meta('og:description')).toContain(city.name);
      expect(await meta('twitter:card')).toBe('summary_large_image');
      expect(await meta('og:image:alt')).toContain(city.name);
      // Other sites need complete addresses.
      const { pathname } = new URL(page.url());
      const address = new URL((await meta('og:url')) ?? '');
      expect(address.protocol).toBe('https:');
      expect(address.pathname).toBe(pathname);
      const picture = new URL((await meta('og:image')) ?? '');
      expect(picture.origin).toBe(address.origin);
      const response = await request.get(picture.pathname);
      expect(response.headers()['content-type']).toBe('image/png');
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
