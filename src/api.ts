import {
  ALL,
  addDays,
  normalizeComplaintType,
  parseRequest,
  round,
  toMapPoints,
  type RawRequest,
  type Stats,
} from './aggregate.ts';
import { settings, type SocrataCity } from './config.ts';
import { listDays } from './period.ts';
import { withSelectedType, type DashboardView, type Filters } from './state.ts';

/** SoQL clauses, without the leading `$`. */
export interface SoqlQuery {
  select?: string;
  where?: string;
  group?: string;
  order?: string;
  limit?: number;
}

export interface FetchOptions {
  attempts?: number;
  timeoutMs?: number;
  /** Wait before the first retry. Each further retry waits that much longer. */
  retryDelayMs?: number;
  /** Treats answers from a copy of the dataset older than this time as outdated. */
  notBefore?: number;
  signal?: AbortSignal;
}

export interface Rows<Row> {
  rows: Row[];
  /** When the copy of the dataset that answered was last updated. */
  lastModified: string | null;
}

/** A failure that may be gone on the next attempt. */
export class RetryableError extends Error {}

export function buildQueryUrl({ dataset }: SocrataCity, query: SoqlQuery): string {
  const url = new URL(`/resource/${dataset.id}.json`, dataset.baseUrl);
  for (const [clause, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(`$${clause}`, String(value));
  }
  return url.href;
}

/** The time of a `Last-Modified` header, to compare versions of the data. */
export const toVersion = (lastModified: string | null) =>
  lastModified ? Date.parse(lastModified) : 0;

/** Fetches JSON once. Temporary failures are thrown as a RetryableError. */
export async function fetchJson(
  url: string,
  { timeoutMs = 60_000, signal }: FetchOptions = {},
): Promise<{ body: unknown; headers: Headers }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      // Otherwise the browser may answer a retry with the outdated copy it just received.
      cache: 'no-store',
    });
    if (response.status === 429 || response.status >= 500) {
      throw new Error(`The data service answered with status ${response.status}`);
    }
    body = await response.json();
  } catch (error) {
    signal?.throwIfAborted();
    throw new RetryableError(error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
  if (!response.ok) {
    throw new Error(
      `The data service rejected the query (${response.status}): ${JSON.stringify(body)}`,
    );
  }
  return { body, headers: response.headers };
}

/** Repeats a task after temporary failures, a limited number of times. */
export async function withRetries<Result>(
  task: () => Promise<Result>,
  { attempts = 3, retryDelayMs = 1000, signal }: FetchOptions = {},
): Promise<Result> {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await task();
    } catch (error) {
      if (!(error instanceof RetryableError) || attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }
}

/** Runs a query, retrying temporary failures and outdated answers a limited number of times. */
export function fetchRows<Row>(
  city: SocrataCity,
  query: SoqlQuery,
  options: FetchOptions = {},
): Promise<Rows<Row>> {
  const url = buildQueryUrl(city, query);
  const { notBefore = 0 } = options;
  return withRetries(async () => {
    const { body, headers } = await fetchJson(url, options);
    // Socrata balances requests over several copies of a dataset, and some lag a day behind.
    // Its own "out of date" header is no help: while a city prepares an update, it is set on all.
    const lastModified = headers.get('Last-Modified');
    if (lastModified && toVersion(lastModified) < notBefore) {
      throw new RetryableError('The data service answered from an outdated copy');
    }
    if (!Array.isArray(body)) throw new Error('The data service did not return a list of rows');
    return { rows: body as Row[], lastModified };
  }, options);
}

/** Selects whole requests under the names `parseRequest` expects. */
export const requestColumns = ({ fields }: SocrataCity) =>
  [
    `${fields.createdDate} as created`,
    `${fields.closedDate} as closed`,
    `${fields.complaintType} as type`,
    `${fields.area} as area`,
    `${fields.status} as status`,
    `${fields.latitude} as lat`,
    `${fields.longitude} as lng`,
  ].join(',');

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
const quoteList = (texts: readonly string[]) => `(${texts.map(quote).join(', ')})`;
/** The reverse of `normalizeComplaintType`, for a name in capitals. */
const matchName = (name: string) =>
  name.includes('&')
    ? `in ${quoteList([name, name.replaceAll('&', '&AMP;')])}`
    : `= ${quote(name)}`;

/** Matches the city's requests created from `start` to `end`, both days included. */
export function requestsBetween(
  { fields, excludedTypes }: SocrataCity,
  start: string,
  end: string,
): string {
  const created = `${fields.createdDate} >= '${start}T00:00:00' and ${fields.createdDate} < '${addDays(end, 1)}T00:00:00'`;
  return excludedTypes
    ? `${created} and ${fields.complaintType} not in ${quoteList(excludedTypes)}`
    : created;
}

/** The newest day is still filling up, so figures end on the day before it. */
export async function fetchLastFullDay(
  city: SocrataCity,
  options: FetchOptions,
): Promise<{ endDay: string; lastModified: string | null }> {
  const { rows, lastModified } = await fetchRows<{ created?: string }>(
    city,
    { select: `max(${city.fields.createdDate}) as created` },
    options,
  );
  const created = rows[0]?.created;
  if (!created) throw new Error('The dataset has no requests');
  return { endDay: addDays(created.slice(0, 10), -1), lastModified };
}

/** The same figures as `summarize`, except the 90th percentile, which SoQL cannot compute. */
function statsColumns({ fields, closedStatuses }: SocrataCity): string {
  // SoQL only subtracts dates in whole days, so add the difference in time of day.
  const timePart = (part: string, perHour: number) =>
    `(date_extract_${part}(${fields.closedDate}) - date_extract_${part}(${fields.createdDate})) / ${perHour}.0`;
  const hoursToClose = [
    `date_diff_d(date_trunc_ymd(${fields.closedDate}), date_trunc_ymd(${fields.createdDate})) * 24`,
    timePart('hh', 1),
    timePart('mm', 60),
    timePart('ss', 3600),
  ].join(' + ');
  const isClosed = `${fields.status} in ${quoteList(closedStatuses)}`;
  const isTimed = `${isClosed} and ${fields.closedDate} >= ${fields.createdDate}`;

  return [
    'count(*) as total',
    `sum(case(${isClosed}, 1, true, 0)) as closed`,
    `sum(case(${isTimed}, 1, true, 0)) as timed`,
    `median(case(${isTimed}, ${hoursToClose})) as median_hours`,
  ].join(', ');
}

export function buildLiveQueries(
  city: SocrataCity,
  { area, type }: Filters,
  { start, end }: { start: string; end: string },
  /** Keeps one map point in this many. */
  sampleStep: number,
) {
  const { fields, live } = city;
  if (!live) throw new Error(`${city.name} has no live data`);
  const stats = statsColumns(city);
  const inPeriod = requestsBetween(city, start, end);
  const inArea = area === ALL ? [] : [`${fields.area} = ${quote(area)}`];
  // Upper case matches every spelling that normalizeComplaintType merges.
  const ofType =
    type === ALL ? [] : [`upper(${fields.complaintType}) ${matchName(type.toUpperCase())}`];
  const filtered = [inPeriod, ...inArea, ...ofType].join(' and ');

  return {
    overall: { select: stats, where: filtered },
    types: {
      select: `upper(${fields.complaintType}) as type_key, max(${fields.complaintType}) as name, ${stats}`,
      where: [inPeriod, ...inArea].join(' and '),
      group: 'type_key',
      order: 'total desc, type_key',
      limit: settings.topTypeCount,
    },
    areas: {
      select: `${fields.area} as area, ${stats}`,
      where: [inPeriod, ...ofType].join(' and '),
      group: 'area',
    },
    daily: {
      select: `date_trunc_ymd(${fields.createdDate}) as day, count(*) as total`,
      where: filtered,
      group: 'day',
    },
    points: {
      select: requestColumns(city),
      where: `${filtered} and ${fields.latitude} is not null and ${live.idNumber} % ${sampleStep} = 0`,
      limit: settings.mapSampleSize,
    },
  } satisfies Record<string, SoqlQuery>;
}

/** Socrata sends numbers as text and leaves out empty values. */
type StatsRow = Partial<Record<'total' | 'closed' | 'timed' | 'median_hours', string>>;

const parseStats = (row: StatsRow | undefined): Stats => ({
  total: Number(row?.total ?? 0),
  closed: Number(row?.closed ?? 0),
  timed: Number(row?.timed ?? 0),
  median_hours: row?.median_hours === undefined ? null : round(Number(row.median_hours), 2),
  p90_hours: null,
});

export interface LiveOptions {
  /** How many days to cover, up to the last complete one. */
  days: number;
  sampleStep: number;
  /** Ignore copies of the dataset older than this. */
  notBefore: number;
  signal: AbortSignal;
  retryDelayMs?: number;
}

/** Fetches every figure for one choice of filters, all from the same version of the dataset. */
export async function loadLiveView(
  city: SocrataCity,
  filters: Filters,
  { days, sampleStep, notBefore, signal, retryDelayMs = 400 }: LiveOptions,
): Promise<DashboardView> {
  const finished = new AbortController();
  const options: FetchOptions = {
    attempts: 8,
    timeoutMs: 45_000,
    retryDelayMs,
    signal: AbortSignal.any([signal, finished.signal, AbortSignal.timeout(90_000)]),
  };
  try {
    let version = notBefore;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const newest = await fetchLastFullDay(city, { ...options, notBefore: version });
      version = Math.max(version, toVersion(newest.lastModified));
      const current = { ...options, notBefore: version };
      const period = { start: addDays(newest.endDay, 1 - days), end: newest.endDay };
      const queries = buildLiveQueries(city, filters, period, sampleStep);
      const answers = await Promise.all([
        fetchRows<StatsRow>(city, queries.overall, current),
        fetchRows<StatsRow & { name?: string }>(city, queries.types, current),
        fetchRows<StatsRow & { area?: string }>(city, queries.areas, current),
        fetchRows<{ day: string; total: string }>(city, queries.daily, current),
        fetchRows<RawRequest>(city, queries.points, current),
      ]);
      const latestVersion = Math.max(...answers.map((answer) => toVersion(answer.lastModified)));
      if (latestVersion > version) {
        // The first answer was itself outdated, so its last day is too. Start again from the newer copy.
        version = latestVersion;
        continue;
      }

      const [overall, types, areaRows, daily, points] = answers;
      const stats = parseStats(overall.rows[0]);
      const byArea = new Map(areaRows.rows.map((row) => [row.area, parseStats(row)]));
      const byDay = new Map(daily.rows.map((row) => [row.day.slice(0, 10), Number(row.total)]));
      const areas = city.areas.map((area) => ({
        ...area,
        ...(byArea.get(area.value) ?? parseStats(undefined)),
      }));
      const sumTotals = (list: Iterable<Stats>) =>
        [...list].reduce((sum, { total }) => sum + total, 0);

      return {
        source: 'live',
        filters,
        ...period,
        stats,
        types: withSelectedType(
          types.rows.map((row) => ({
            complaint_type: normalizeComplaintType(row.name),
            ...parseStats(row),
          })),
          filters.type,
          stats,
        ),
        areas,
        withoutArea: sumTotals(byArea.values()) - sumTotals(areas),
        unit: 'day',
        timeline: listDays(period.start, period.end).map((day) => ({
          when: day,
          count: byDay.get(day) ?? 0,
        })),
        points: toMapPoints(points.rows.map((row) => parseRequest(city, row))),
        comparison: null,
      };
    }
    throw new Error('The data service kept switching between versions of the dataset');
  } finally {
    // Stops the remaining requests when one of them fails.
    finished.abort();
  }
}
