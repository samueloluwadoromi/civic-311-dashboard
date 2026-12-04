/**
 * Builds the files in public/data from the cities' open data.
 * Give one or more city names, such as `austin`, to build only those.
 *
 * Downloads every request of a period and computes the figures here, with the same functions the
 * unit tests cover. Medians and 90th percentiles therefore use all requests, not a sample. The
 * exceptions are the map, which shows a sample, and the times of a whole year, which are combined
 * from monthly figures.
 *
 * Every run downloads the newest days and months, and one older month, because requests keep being
 * closed. Missing months are downloaded first, so after an interruption the next run continues
 * where this one stopped. Delete a month's file to download it again.
 *
 * Any doubt about a city's data stops that city, and all its files stay as they were. The other
 * cities still get built, and the script ends with an error.
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ALL, addDays, lastCompleteDay, parseRequest } from '../src/aggregate.ts';
import { cities, dataPath, settings } from '../src/config.ts';
import {
  buildPeriod,
  comparedDays,
  comparedRange,
  comparisons,
  daysRange,
  firstDayOf,
  lastDayOf,
  mergeMonths,
  monthsBefore,
  monthsToRefresh,
  rankTypes,
  statsOf,
  yearRange,
} from '../src/period.ts';
import { downloadFromArcgis } from './arcgis.ts';
import { openSocrata } from './socrata.ts';

/** @import { RawRequest, ServiceRequest } from '../src/aggregate.ts' */
/** @import { ArcgisCity, CityConfig } from '../src/config.ts' */
/** @import { CityIndex, Period, SavedMonth } from '../src/period.ts' */
/** @import { Source } from './socrata.ts' */

const monthsPerYear = 12;
const fetchOptions = { attempts: 12, timeoutMs: 120_000, retryDelayMs: 1500 };

/**
 * Downloads everything at once, because the files are small.
 * @param {ArcgisCity} city
 * @returns {Promise<Source>}
 */
async function openArcgis(city) {
  const { requests, updatedAt } = await downloadFromArcgis(city, {
    ...fetchOptions,
    // Finding the last complete day takes up to 8 weeks more than the months themselves.
    dayCount: (settings.historyMonths + 1) * 31 + 57,
  });
  const dayOf = (/** @type {RawRequest} */ { created }) => created.slice(0, 10);
  /** @type {Map<string, number>} */
  const countsByDay = new Map();
  for (const request of requests) {
    countsByDay.set(dayOf(request), (countsByDay.get(dayOf(request)) ?? 0) + 1);
  }
  return {
    endDay: lastCompleteDay(countsByDay),
    updatedAt: () => updatedAt,
    read: (start, end) =>
      Promise.resolve(
        requests.filter((request) => dayOf(request) >= start && dayOf(request) <= end),
      ),
  };
}

/**
 * Stops when a day or an area is empty, or when nothing is closed. Then the download is incomplete,
 * or the city changed its data and src/config.ts no longer matches.
 * @param {CityConfig} city
 * @param {Period} period
 */
function checkPeriod(city, period) {
  const { counts, closed } = statsOf(period, ALL, ALL);
  const emptyDay = counts.indexOf(0);
  if (emptyDay >= 0) throw new Error(`No requests on ${addDays(period.start, emptyDay)}`);
  if (closed === 0) throw new Error(`Nothing closed from ${period.start}: check closedStatuses`);
  for (const { value } of city.areas) {
    if (statsOf(period, value, ALL).total === 0) {
      throw new Error(`No requests for ${city.areaLabel} "${value}" from ${period.start}`);
    }
  }
}

/**
 * @param {CityConfig} city
 * @param {string} name
 */
const pathOf = (city, name) =>
  fileURLToPath(new URL(`../public/${dataPath(city, name)}`, import.meta.url));

/**
 * Writes beside the target, then swaps, so an interrupted run cannot leave half a file.
 * @param {CityConfig} city
 * @param {string} name
 * @param {CityIndex | Period | SavedMonth} content
 */
async function save(city, name, content) {
  const path = pathOf(city, name);
  await writeFile(`${path}.tmp`, `${JSON.stringify(content)}\n`);
  await rename(`${path}.tmp`, path);
}

/**
 * Periods that others are compared with are not on the map.
 * @param {Period} period
 * @returns {Period}
 */
const withoutPoints = (period) => ({ ...period, points: [] });

/** @param {CityConfig} city */
async function buildCity(city) {
  const directory = fileURLToPath(new URL('.', `file://${pathOf(city, 'index')}`));
  await mkdir(directory, { recursive: true });
  const { endDay, updatedAt, read } = await (city.kind === 'socrata'
    ? openSocrata(city, fetchOptions)
    : openArcgis(city));
  const savedAt = new Date().toISOString();

  /** @param {string} start @param {string} end */
  const readRequests = async (start, end) =>
    (await read(start, end)).map((request) => parseRequest(city, request));

  /** @param {string} month @param {readonly ServiceRequest[]} requests */
  const buildMonth = (month, requests) => {
    const days = { start: firstDayOf(month), end: lastDayOf(month), dataEnd: endDay };
    const period = buildPeriod(city, requests, days, { withHistograms: true });
    checkPeriod(city, period);
    console.log(`${city.name}, ${month}: ${statsOf(period, ALL, ALL).total} requests`);
    return { saved_at: savedAt, ...period };
  };

  const months = monthsBefore(endDay, settings.historyMonths);
  /** @type {Map<string, SavedMonth>} */
  const monthFiles = new Map();
  const existing = await readdir(directory);
  for (const month of months.filter((name) => existing.includes(`${name}.json`))) {
    monthFiles.set(month, JSON.parse(await readFile(pathOf(city, month), 'utf8')));
  }
  const lastSaved = new Map([...monthFiles].map(([month, file]) => [month, file.saved_at]));
  for (const month of monthsToRefresh(months, lastSaved)) {
    const file = buildMonth(month, await readRequests(firstDayOf(month), lastDayOf(month)));
    monthFiles.set(month, file);
    // A missing month is saved at once, so that an interrupted first download can continue. Files
    // that exist wait until everything succeeded, because they have to add up to the year.
    if (!lastSaved.has(month)) await save(city, month, file);
  }

  const newestMonths = months.slice(-settings.refreshMonths);
  const longestRange = Math.max(...settings.rangeDays);
  const recentStart = [
    comparedDays(endDay, longestRange, 'previous').start,
    ...newestMonths.map((month) => firstDayOf(month)),
  ].reduce((earliest, day) => (day < earliest ? day : earliest));
  const recent = await readRequests(recentStart, endDay);
  for (const month of newestMonths) monthFiles.set(month, buildMonth(month, recent));
  const lastYearDays = comparedDays(endDay, longestRange, 'last-year');
  const lastYear = await readRequests(lastYearDays.start, lastYearDays.end);

  const ranges = settings.rangeDays.flatMap((days) => [
    {
      name: daysRange(days),
      period: buildPeriod(city, recent, {
        start: addDays(endDay, 1 - days),
        end: endDay,
        dataEnd: endDay,
      }),
    },
    ...comparisons.map((comparison) => ({
      name: comparedRange(daysRange(days), comparison, months) ?? '',
      period: withoutPoints(
        buildPeriod(city, comparison === 'previous' ? recent : lastYear, {
          ...comparedDays(endDay, days, comparison),
          dataEnd: endDay,
        }),
      ),
    })),
  ]);
  for (const { period } of ranges) checkPeriod(city, period);

  const files = months.flatMap((month) => monthFiles.get(month) ?? []);
  const year = mergeMonths(files.slice(-monthsPerYear));
  const years = [
    { name: yearRange, period: year },
    {
      name: comparedRange(yearRange, 'previous', months) ?? '',
      period: withoutPoints(mergeMonths(files.slice(-2 * monthsPerYear, -monthsPerYear))),
    },
  ];
  const periods = [...ranges, ...years];
  /** @type {CityIndex} */
  const index = {
    dataset_id: city.dataset.id,
    generated_at: savedAt,
    data_updated_at: updatedAt(),
    data_end: endDay,
    types: year.types.slice(0, settings.typeOptionCount),
    months,
  };

  for (const [month, file] of monthFiles) {
    if (file.saved_at === savedAt) await save(city, month, file);
  }
  for (const { name, period } of periods) await save(city, name, period);
  await save(city, 'index', index);
  const expected = new Set(
    ['index', ...months, ...periods.map(({ name }) => name)].map((name) => `${name}.json`),
  );
  for (const name of existing) {
    if (!expected.has(name)) await rm(new URL(name, `file://${directory}`));
  }
  const [topType] = rankTypes(year, ALL);
  console.log(
    `${city.name}: ${statsOf(year, ALL, ALL).total} requests from ${year.start} to ${year.end}, ` +
      `most often ${topType?.complaint_type}. The data ends on ${endDay}.`,
  );
}

const slugs = process.argv.slice(2);
for (const slug of slugs) {
  if (!cities.some((city) => city.slug === slug)) {
    const known = cities.map((city) => city.slug).join(', ');
    throw new Error(`Unknown city "${slug}". Choose from: ${known}`);
  }
}
// Side by side, so that one slow service does not hold up the others.
await Promise.all(
  cities
    .filter(({ slug }) => slugs.length === 0 || slugs.includes(slug))
    .map(async (city) => {
      try {
        await buildCity(city);
      } catch (error) {
        console.error(`${city.name} was not updated.`, error);
        process.exitCode = 1;
      }
    }),
);
