import type { CityConfig } from './config.ts';

/** Key standing for "no filter" on area or complaint type. */
export const ALL = 'all';

/** A dataset row under our own short names. Socrata sends text and leaves empty fields out. */
export interface RawRequest {
  created: string;
  closed?: string | undefined;
  type?: string | undefined;
  area?: string | undefined;
  status?: string | undefined;
  lat?: string | undefined;
  lng?: string | undefined;
}

export interface ServiceRequest {
  /** Local calendar day, as YYYY-MM-DD. */
  day: string;
  complaintType: string;
  area: string;
  closed: boolean;
  /** Hours from opening to closing. Null when still open or when the dates make no sense. */
  hours: number | null;
  point: { lat: number; lng: number } | null;
}

export interface Stats {
  total: number;
  closed: number;
  /** Closed requests with usable dates: the number behind the two timings. */
  timed: number;
  median_hours: number | null;
  p90_hours: number | null;
  /** Requests that are at least a week old, so that it is known whether they closed in time. */
  week_eligible?: number;
  /** How many of those closed within a week. Live data has neither of the two. */
  week_closed?: number;
}

export interface RankedType extends Stats {
  complaint_type: string;
}

export interface MapPoint {
  lat: number;
  lng: number;
  complaint_type: string;
  area: string;
  day: string;
}

export const round = (value: number, digits: number) => Number(value.toFixed(digits));

/** Linear interpolation between the closest ranks, so the 0.5 quantile is the usual median. */
export function quantile(values: readonly number[], fraction: number): number | null {
  const sorted = Float64Array.from(values).sort();
  const position = (sorted.length - 1) * fraction;
  const lower = sorted[Math.floor(position)];
  const upper = sorted[Math.ceil(position)];
  if (lower === undefined || upper === undefined) return null;
  return lower + (upper - lower) * (position % 1);
}

export const median = (values: readonly number[]) => quantile(values, 0.5);
export const p90 = (values: readonly number[]) => quantile(values, 0.9);

/** Shifts a YYYY-MM-DD day. Uses UTC so that clock changes cannot skip or repeat a day. */
export function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/**
 * New York stores some types both as "HEAT/HOT WATER" and "Heat/Hot Water". Use the second form.
 * Austin stores some ampersands as "&amp;".
 */
export function normalizeComplaintType(type: string | undefined): string {
  const name = type?.trim().replace(/&amp;/gi, '&');
  if (!name) return 'Unspecified';
  if (name !== name.toUpperCase()) return name;
  return name.toLowerCase().replace(/(^|[^\p{L}'’])\p{L}/gu, (start) => start.toUpperCase());
}

/**
 * Dates carry no time zone, so both are read as UTC. A request open across a
 * clock change is therefore off by one hour.
 */
function resolutionHours({ created, closed }: RawRequest): number | null {
  if (!closed) return null;
  const hours = (Date.parse(`${closed}Z`) - Date.parse(`${created}Z`)) / 3_600_000;
  return hours >= 0 ? hours : null;
}

/** Null without a location, and for wrong ones: Austin has some placed thousands of kilometres away. */
function parsePoint({ bounds }: CityConfig, { lat, lng }: RawRequest): ServiceRequest['point'] {
  if (!lat || !lng) return null;
  // Four decimals is about 10 metres: enough for a city map, without exact addresses.
  const point = { lat: round(Number(lat), 4), lng: round(Number(lng), 4) };
  const isInside =
    point.lat >= bounds.south &&
    point.lat <= bounds.north &&
    point.lng >= bounds.west &&
    point.lng <= bounds.east;
  return isInside ? point : null;
}

const unspecifiedArea = 'Unspecified';

function findArea({ areas }: CityConfig, stored: string | undefined): string {
  const area = areas.find(({ value, includes = [value] }) =>
    includes.some((included) => included === stored),
  );
  return area?.value ?? unspecifiedArea;
}

export function parseRequest(city: CityConfig, raw: RawRequest): ServiceRequest {
  const closed = raw.status !== undefined && city.closedStatuses.includes(raw.status);
  return {
    day: raw.created.slice(0, 10),
    complaintType: normalizeComplaintType(raw.type),
    area: findArea(city, raw.area),
    closed,
    hours: closed ? resolutionHours(raw) : null,
    point: parsePoint(city, raw),
  };
}

export function summarize(requests: readonly ServiceRequest[]): Stats {
  const hours = requests.map((request) => request.hours).filter((value) => value !== null);
  const medianHours = median(hours);
  const p90Hours = p90(hours);
  return {
    total: requests.length,
    closed: requests.filter((request) => request.closed).length,
    timed: hours.length,
    median_hours: medianHours === null ? null : round(medianHours, 2),
    p90_hours: p90Hours === null ? null : round(p90Hours, 2),
  };
}

/** Leaves out requests without a location. */
export function toMapPoints(requests: readonly ServiceRequest[]): MapPoint[] {
  return requests.flatMap(({ point, complaintType, area, day }) =>
    point ? [{ ...point, complaint_type: complaintType, area, day }] : [],
  );
}

/** Takes items at equal steps, so a list in date order gives a sample spread over time. */
export function sampleEvenly<Item>(items: readonly Item[], size: number): Item[] {
  if (items.length <= size) return [...items];
  const step = items.length / size;
  return items.filter((_, index) => Math.floor(index / step) !== Math.floor((index - 1) / step));
}

/**
 * The last day worth ending on. Leaves out the newest day, which is still filling up, and any days
 * before it that hold only stray requests, because some cities publish with long pauses.
 */
export function lastCompleteDay(countsByDay: ReadonlyMap<string, number>): string {
  const countOn = (day: string) => countsByDay.get(day) ?? 0;
  const newest = [...countsByDay.keys()].sort().at(-1);
  for (let daysBack = 1; newest && daysBack <= 28; daysBack += 1) {
    const day = addDays(newest, -daysBack);
    const typical = median([7, 14, 21, 28].map((offset) => countOn(addDays(day, -offset)))) ?? 0;
    // Holidays can fall below this too. Then the figures end a little earlier, until the next refresh.
    if (typical > 0 && countOn(day) >= typical / 4) return day;
  }
  throw new Error('The data has no complete day in its last four weeks');
}
