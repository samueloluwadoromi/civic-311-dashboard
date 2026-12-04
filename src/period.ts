/**
 * The figures of one period (such as 30 days, or a month) for every combination of area and
 * complaint type. Files in public/data hold them in a compact form, which only this module reads.
 */
import {
  ALL,
  addDays,
  round,
  sampleEvenly,
  summarize,
  type MapPoint,
  type RankedType,
  type ServiceRequest,
  type Stats,
} from './aggregate.ts';
import { settings, type CityConfig } from './config.ts';

export interface PeriodStats extends Stats {
  week_eligible: number;
  week_closed: number;
  /** Requests per day, or per month in a period of months. */
  counts: number[];
}

type Cell = [
  total: number,
  closed: number,
  timed: number,
  medianHours: number | null,
  p90Hours: number | null,
  weekEligible: number,
  weekClosed: number,
  counts: number[],
];

/** How many requests took how long: pairs of a duration step (see `stepOf`) and a count. */
type Histogram = [step: number, count: number][];

export interface Period {
  /** Both days included. */
  start: string;
  end: string;
  /** What the counts in a cell stand for. */
  unit: 'day' | 'month';
  /** Every complaint type in the period, the most common one first. */
  types: string[];
  /** By area: all types together, then each one in the order of `types`. Zero stands for no requests. */
  cells: Record<string, (Cell | 0)[]>;
  /** In the same order as `cells`. Only needed to combine months. */
  histograms?: Record<string, Histogram[]>;
  /** Indexes into `types` and the city's areas. An area of -1 means that none was recorded. */
  points: [lat: number, lng: number, type: number, area: number, day: string][];
}

/** The contents of a city's index.json, which the page reads first. */
export interface CityIndex {
  dataset_id: string;
  generated_at: string;
  /** When the city last updated the dataset. */
  data_updated_at: string | null;
  /** The last complete day. */
  data_end: string;
  /** Complaint types offered in the filter. */
  types: string[];
  /** Months with a file of their own, oldest first. */
  months: string[];
}

/** The contents of a month's file. */
export interface SavedMonth extends Period {
  saved_at: string;
}

/**
 * Ranges are named after their files: "30-days", "12-months", or a month such as "2026-11".
 */
export const daysRange = (days: number) => `${days}-days`;
export const yearRange = '12-months';
/** The number of days in a range such as "30-days". Null for the other ranges. */
export const daysIn = (range: string) => {
  const days = /^(\d+)-days$/.exec(range)?.[1];
  return days === undefined ? null : Number(days);
};

/** Which earlier period to show next to the chosen one. */
export type Comparison = 'previous' | 'last-year';
export const comparisons: readonly Comparison[] = ['previous', 'last-year'];

/** The name of the file with the earlier period. Null when there is none. */
export function comparedRange(
  range: string,
  comparison: Comparison | 'none',
  months: readonly string[],
): string | null {
  if (comparison === 'none') return null;
  if (daysIn(range) !== null) return `${range}-${comparison}`;
  // The twelve months before are also the same months of last year.
  if (range === yearRange) return `${yearRange}-previous`;
  const date = new Date(firstDayOf(range));
  date.setUTCMonth(date.getUTCMonth() - (comparison === 'previous' ? 1 : 12));
  const month = date.toISOString().slice(0, 7);
  return months.includes(month) ? month : null;
}

/** The earlier days to compare the latest ones with. Last year means 52 weeks ago, so that weekdays match. */
export function comparedDays(
  endDay: string,
  days: number,
  comparison: Comparison,
): { start: string; end: string } {
  const end = addDays(endDay, comparison === 'previous' ? -days : -52 * 7);
  return { start: addDays(end, 1 - days), end };
}

const weekHours = 7 * 24;

export function listDays(start: string, end: string): string[] {
  const days: string[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) days.push(day);
  return days;
}

export const firstDayOf = (month: string) => `${month}-01`;
export const lastDayOf = (month: string) =>
  addDays(addDays(firstDayOf(month), 31).slice(0, 8) + '01', -1);

function monthsBetween(start: string, end: string): string[] {
  return listDays(start, end)
    .filter((day) => day.endsWith('-01'))
    .map((day) => day.slice(0, 7));
}

/** The latest complete months of data that ends on `endDay`, oldest first. */
export function monthsBefore(endDay: string, count: number): string[] {
  const months: string[] = [];
  // The last day of a month that is over: the end itself, or the day before the month it is in.
  let last =
    lastDayOf(endDay.slice(0, 7)) === endDay ? endDay : addDays(`${endDay.slice(0, 7)}-01`, -1);
  while (months.length < count) {
    months.unshift(last.slice(0, 7));
    last = addDays(firstDayOf(last.slice(0, 7)), -1);
  }
  return months;
}

/**
 * Picks the older months to download: the missing ones, or else the one that has waited longest.
 * The newest months are not included, because every run downloads those.
 */
export function monthsToRefresh(
  months: readonly string[],
  savedAt: ReadonlyMap<string, string>,
): string[] {
  const older = months.slice(0, -settings.refreshMonths);
  const missing = older.filter((month) => !savedAt.has(month));
  if (missing.length > 0) return missing;
  const dateOf = (month: string) => savedAt.get(month) ?? '';
  return older.sort((a, b) => dateOf(a).localeCompare(dateOf(b))).slice(0, 1);
}

/** Durations fall into steps that are each 10 percent longer than the one before, from 0 minutes up. */
const stepGrowth = Math.log(1.1);
const stepOf = (hours: number) => Math.floor(Math.log1p(hours * 60) / stepGrowth);
const stepStart = (step: number) => Math.expm1(step * stepGrowth) / 60;

function toHistogram(requests: readonly ServiceRequest[]): Histogram {
  const counts = new Map<number, number>();
  for (const { hours } of requests) {
    if (hours !== null) counts.set(stepOf(hours), (counts.get(stepOf(hours)) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a - b);
}

function mergeHistograms(histograms: readonly Histogram[]): Histogram {
  const counts = new Map<number, number>();
  for (const [step, count] of histograms.flat()) counts.set(step, (counts.get(step) ?? 0) + count);
  return [...counts].sort(([a], [b]) => a - b);
}

/**
 * Estimates a quantile the way `quantile` in aggregate.ts computes it: between the two values
 * nearest to it. Assumes that the values within a step are spread evenly.
 */
function histogramQuantile(histogram: Histogram, fraction: number): number | null {
  const total = histogram.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) return null;

  const valueAt = (rank: number) => {
    let before = 0;
    for (const [step, count] of histogram) {
      if (rank < before + count) {
        const position = (rank - before + 0.5) / count;
        // The first step is for requests that closed at once.
        return step === 0
          ? 0
          : stepStart(step) + position * (stepStart(step + 1) - stepStart(step));
      }
      before += count;
    }
    throw new RangeError(`There is no value ${rank} in a histogram of ${total}`);
  };
  const rank = fraction * (total - 1);
  const lower = valueAt(Math.floor(rank));
  const upper = valueAt(Math.ceil(rank));
  return round(lower + (rank - Math.floor(rank)) * (upper - lower), 2);
}

const countBy = <Item>(items: readonly Item[], keyOf: (item: Item) => string) => {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1);
  return counts;
};

/** Most common first. Names decide between equal counts, so that the order never depends on chance. */
const byCount = ([nameA, a]: [string, number], [nameB, b]: [string, number]) =>
  b - a || nameA.localeCompare(nameB);

/** Computes the figures of a period from its requests, which have to be in date order. */
export function buildPeriod(
  city: CityConfig,
  allRequests: readonly ServiceRequest[],
  { start, end, dataEnd }: { start: string; end: string; dataEnd: string },
  { withHistograms = false } = {},
): Period {
  const requests = allRequests.filter(({ day }) => day >= start && day <= end);
  const days = listDays(start, end);
  const types = [...countBy(requests, ({ complaintType }) => complaintType)]
    .sort(byCount)
    .map(([type]) => type);
  const typeIndexes = new Map(types.map((type, index) => [type, index]));
  const lastJudgedDay = addDays(dataEnd, -7);

  const toCell = (selected: readonly ServiceRequest[]): Cell | 0 => {
    if (selected.length === 0) return 0;
    const { total, closed, timed, median_hours, p90_hours } = summarize(selected);
    const judged = selected.filter(
      (request) => request.day <= lastJudgedDay && !(request.closed && request.hours === null),
    );
    const onTime = judged.filter(({ hours }) => hours !== null && hours <= weekHours);
    const byDay = countBy(selected, ({ day }) => day);
    const counts = days.map((day) => byDay.get(day) ?? 0);
    return [total, closed, timed, median_hours, p90_hours, judged.length, onTime.length, counts];
  };

  const period: Period = { start, end, unit: 'day', types, cells: {}, points: [] };
  for (const area of [ALL, ...city.areas.map(({ value }) => value)]) {
    const inArea = area === ALL ? requests : requests.filter((request) => request.area === area);
    const byType = Map.groupBy(inArea, ({ complaintType }) => complaintType);
    const selections = [inArea, ...types.map((type) => byType.get(type) ?? [])];
    period.cells[area] = selections.map(toCell);
    if (withHistograms) (period.histograms ??= {})[area] = selections.map(toHistogram);
  }

  const areaIndexes = new Map(city.areas.map(({ value }, index) => [value, index]));
  const located = requests.filter(({ point }) => point);
  period.points = sampleEvenly(located, settings.mapSampleSize).flatMap(
    ({ point, complaintType, area, day }) =>
      point
        ? [
            [
              point.lat,
              point.lng,
              typeIndexes.get(complaintType) ?? -1,
              areaIndexes.get(area) ?? -1,
              day,
            ],
          ]
        : [],
  );
  return period;
}

/** Combines consecutive months. Counts are exact, medians and 90th percentiles are close estimates. */
export function mergeMonths(
  months: readonly Period[],
  sampleSize: number = settings.mapSampleSize,
): Period {
  const [first] = months;
  const last = months.at(-1);
  if (!first || !last) throw new Error('There are no months to combine');

  const totals = new Map<string, number>();
  for (const month of months) {
    month.types.forEach((type, index) => {
      const cell = month.cells[ALL]?.[index + 1];
      totals.set(type, (totals.get(type) ?? 0) + (cell ? cell[0] : 0));
    });
  }
  const types = [...totals].sort(byCount).map(([type]) => type);
  const typeIndexes = new Map(types.map((type, index) => [type, index]));

  const mergeCell = (area: string, type: string): Cell | 0 => {
    const parts = months.map((month) => {
      const index = type === ALL ? 0 : month.types.indexOf(type) + 1;
      const isMissing = type !== ALL && index === 0;
      if (!month.histograms) throw new Error(`The figures of ${month.start} have no histograms`);
      return {
        cell: (!isMissing && month.cells[area]?.[index]) || null,
        histogram: (!isMissing && month.histograms[area]?.[index]) || [],
      };
    });
    const sum = (position: 0 | 1 | 2 | 5 | 6) =>
      parts.reduce((total, { cell }) => total + (cell?.[position] ?? 0), 0);
    if (sum(0) === 0) return 0;
    const histogram = mergeHistograms(parts.map((part) => part.histogram));
    return [
      sum(0),
      sum(1),
      sum(2),
      histogramQuantile(histogram, 0.5),
      histogramQuantile(histogram, 0.9),
      sum(5),
      sum(6),
      parts.map(({ cell }) => cell?.[0] ?? 0),
    ];
  };

  const allRequests = [...totals.values()].reduce((sum, total) => sum + total, 0);
  return {
    start: first.start,
    end: last.end,
    unit: 'month',
    types,
    cells: Object.fromEntries(
      Object.keys(first.cells).map((area) => [
        area,
        [ALL, ...types].map((type) => mergeCell(area, type)),
      ]),
    ),
    // Busier months get more points, as they would in a sample of the whole period.
    points: months.flatMap((month) => {
      const cell = month.cells[ALL]?.[0];
      const share = (cell ? cell[0] : 0) / allRequests;
      return sampleEvenly(month.points, Math.round(share * sampleSize)).map(
        ([lat, lng, type, area, day]): Period['points'][number] => [
          lat,
          lng,
          typeIndexes.get(month.types[type] ?? '') ?? -1,
          area,
          day,
        ],
      );
    }),
  };
}

function toStats(period: Period, cell: Cell | 0 | undefined): PeriodStats {
  const noCounts = () => listUnits(period).map(() => 0);
  const [total, closed, timed, median_hours, p90_hours, week_eligible, week_closed, counts] =
    cell || [0, 0, 0, null, null, 0, 0, noCounts()];
  return { total, closed, timed, median_hours, p90_hours, week_eligible, week_closed, counts };
}

export function statsOf(period: Period, area: string, type: string): PeriodStats {
  const index = type === ALL ? 0 : period.types.indexOf(type) + 1;
  const isMissing = type !== ALL && index === 0;
  return toStats(period, isMissing ? 0 : period.cells[area]?.[index]);
}

/** The most common complaint types of an area, without those that have no requests. */
export function rankTypes(period: Period, area: string): RankedType[] {
  const cells = period.cells[area] ?? [];
  return period.types
    .map((complaint_type, index) => ({ complaint_type, cell: cells[index + 1] }))
    .filter(({ cell }) => cell)
    .sort((a, b) =>
      byCount(
        [a.complaint_type, a.cell ? a.cell[0] : 0],
        [b.complaint_type, b.cell ? b.cell[0] : 0],
      ),
    )
    .slice(0, settings.topTypeCount)
    .map(({ complaint_type, cell }) => ({ complaint_type, ...toStats(period, cell) }));
}

export function toPoints(city: CityConfig, period: Period): MapPoint[] {
  return period.points.map(([lat, lng, type, area, day]) => ({
    lat,
    lng,
    complaint_type: period.types[type] ?? '',
    area: city.areas[area]?.value ?? '',
    day,
  }));
}

/** The days (YYYY-MM-DD) or months (YYYY-MM) of a period, in the order of the counts. */
export function listUnits(period: Pick<Period, 'start' | 'end' | 'unit'>): string[] {
  return period.unit === 'day'
    ? listDays(period.start, period.end)
    : monthsBetween(period.start, period.end);
}
