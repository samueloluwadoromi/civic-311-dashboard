import { describe, expect, it } from 'vitest';
import { ALL, parseRequest, quantile } from '../src/aggregate.ts';
import { newYork, settings } from '../src/config.ts';
import {
  buildPeriod,
  comparedDays,
  comparedRange,
  mergeMonths,
  monthsBefore,
  monthsToRefresh,
  rankTypes,
  statsOf,
  toPoints,
} from '../src/period.ts';

/** A request opened at 10:00. `hours` is the time until it closed, or null when it is still open. */
const request = (day: string, area: string, type: string, hours: number | null = 2) =>
  parseRequest(newYork, {
    created: `${day}T10:00:00.000`,
    closed:
      hours === null
        ? undefined
        : new Date(Date.parse(`${day}T10:00:00Z`) + hours * 3_600_000).toISOString().slice(0, -1),
    status: hours === null ? 'Open' : 'Closed',
    area,
    type,
    lat: '40.7',
    lng: '-73.9',
  });

const november = { start: '2026-11-01', end: '2026-11-30', dataEnd: '2026-11-30' };

describe('buildPeriod', () => {
  const period = buildPeriod(
    newYork,
    [
      request('2026-10-31', 'BRONX', 'Noise'),
      request('2026-11-01', 'BRONX', 'Noise', 2),
      request('2026-11-01', 'BRONX', 'Noise', 4),
      request('2026-11-30', 'QUEENS', 'Plumbing', null),
      request('2026-11-30', 'Unspecified', 'Noise', 6),
      request('2026-12-01', 'BRONX', 'Noise'),
    ],
    november,
  );

  it('covers exactly the given days', () => {
    expect(statsOf(period, ALL, ALL).total).toBe(4);
    expect(statsOf(period, ALL, ALL).counts).toHaveLength(30);
    expect(statsOf(period, ALL, ALL).counts.at(0)).toBe(2);
    expect(statsOf(period, ALL, ALL).counts.at(-1)).toBe(2);
  });

  it('answers combined filters', () => {
    expect(statsOf(period, 'BRONX', 'Noise')).toMatchObject({
      total: 2,
      closed: 2,
      median_hours: 3,
    });
    expect(statsOf(period, 'QUEENS', ALL)).toMatchObject({
      total: 1,
      closed: 0,
      median_hours: null,
    });
  });

  it('answers with zeros for a combination without requests', () => {
    expect(statsOf(period, 'QUEENS', 'Noise')).toMatchObject({ total: 0, median_hours: null });
    expect(statsOf(period, ALL, 'Unknown').counts).toEqual(Array.from({ length: 30 }, () => 0));
  });

  it('counts requests without an area citywide only', () => {
    const inAreas = newYork.areas.map(({ value }) => statsOf(period, value, ALL).total);
    expect(inAreas.reduce((sum, total) => sum + total, 0)).toBe(3);
  });

  it('ranks the types of an area by number of requests', () => {
    expect(rankTypes(period, ALL).map(({ complaint_type }) => complaint_type)).toEqual([
      'Noise',
      'Plumbing',
    ]);
    expect(rankTypes(period, 'QUEENS').map(({ complaint_type }) => complaint_type)).toEqual([
      'Plumbing',
    ]);
  });

  it('keeps the details of the points on the map', () => {
    expect(toPoints(newYork, period)).toHaveLength(4);
    expect(toPoints(newYork, period)).toContainEqual({
      lat: 40.7,
      lng: -73.9,
      complaint_type: 'Plumbing',
      area: 'QUEENS',
      day: '2026-11-30',
    });
  });
});

describe('requests closed within a week', () => {
  const weekOf = (...requests: ReturnType<typeof request>[]) => {
    const { week_eligible, week_closed } = statsOf(
      buildPeriod(newYork, requests, november),
      ALL,
      ALL,
    );
    return [week_eligible, week_closed];
  };

  it('only judges requests that are at least a week old', () => {
    expect(weekOf(request('2026-11-23', 'BRONX', 'Noise'))).toEqual([1, 1]);
    expect(weekOf(request('2026-11-24', 'BRONX', 'Noise'))).toEqual([0, 0]);
  });

  it('counts open and late requests against the share', () => {
    expect(
      weekOf(
        request('2026-11-02', 'BRONX', 'Noise', 168),
        request('2026-11-02', 'BRONX', 'Noise', 169),
        request('2026-11-02', 'BRONX', 'Noise', null),
      ),
    ).toEqual([3, 1]);
  });

  it('leaves out closed requests without usable dates', () => {
    expect(weekOf(request('2026-11-02', 'BRONX', 'Noise', -5))).toEqual([0, 0]);
  });
});

describe('mergeMonths', () => {
  const october = { start: '2026-10-01', end: '2026-10-31', dataEnd: '2026-11-30' };
  // Spread like real closing times: many quick ones and a long tail.
  const hours = Array.from(
    { length: 2000 },
    (_, index) => 400 * (((index * 7919) % 2000) / 2000) ** 4,
  );
  const inOctober = hours.slice(0, 1500).map((h) => request('2026-10-05', 'BRONX', 'Noise', h));
  const inNovember = [
    ...hours.slice(1500).map((h) => request('2026-11-05', 'BRONX', 'Noise', h)),
    request('2026-11-06', 'QUEENS', 'Plumbing', 0),
  ];
  const merged = mergeMonths([
    buildPeriod(newYork, inOctober, october, { withHistograms: true }),
    buildPeriod(newYork, inNovember, november, { withHistograms: true }),
  ]);

  it('adds up the counts, one per month', () => {
    expect(merged).toMatchObject({ start: '2026-10-01', end: '2026-11-30', unit: 'month' });
    expect(statsOf(merged, 'BRONX', 'Noise')).toMatchObject({
      total: 2000,
      closed: 2000,
      timed: 2000,
    });
    expect(statsOf(merged, ALL, ALL).counts).toEqual([1500, 501]);
    expect(statsOf(merged, 'QUEENS', ALL).counts).toEqual([0, 1]);
  });

  it('estimates the median and 90th percentile within 5 percent', () => {
    const { median_hours, p90_hours } = statsOf(merged, 'BRONX', 'Noise');
    const exact = (fraction: number) => quantile(hours, fraction) ?? NaN;
    expect(Math.abs((median_hours ?? NaN) / exact(0.5) - 1)).toBeLessThan(0.05);
    expect(Math.abs((p90_hours ?? NaN) / exact(0.9) - 1)).toBeLessThan(0.05);
    expect(statsOf(merged, 'QUEENS', 'Plumbing').median_hours).toBe(0);
  });

  it('estimates small groups with gaps between their values as closely', () => {
    const sparse = [1, 2, 3, 100, 200, 300];
    const small = mergeMonths([
      buildPeriod(
        newYork,
        sparse.map((h) => request('2026-10-05', 'BRONX', 'Noise', h)),
        october,
        { withHistograms: true },
      ),
    ]);
    const { median_hours, p90_hours } = statsOf(small, ALL, ALL);
    expect(Math.abs((median_hours ?? NaN) / 51.5 - 1)).toBeLessThan(0.05);
    expect(Math.abs((p90_hours ?? NaN) / 250 - 1)).toBeLessThan(0.05);
  });

  it('samples the map in proportion to the requests of each month', () => {
    const days = mergeMonths(
      [
        buildPeriod(newYork, inOctober, october, { withHistograms: true }),
        buildPeriod(newYork, inNovember, november, { withHistograms: true }),
      ],
      100,
    ).points.map((point) => point[4]);
    expect(days.length).toBeLessThanOrEqual(101);
    expect(days.filter((day) => day < '2026-11-01').length / days.length).toBeCloseTo(0.75, 1);
  });
});

describe('monthsToRefresh', () => {
  const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
  const saved = new Map([
    ['2026-07', '2026-11-16T00:00:00Z'],
    ['2026-08', '2026-11-02T00:00:00Z'],
    ['2026-09', '2026-11-09T00:00:00Z'],
    ['2026-10', '2026-11-30T00:00:00Z'],
  ]);

  it('takes the older month that has waited longest', () => {
    expect(monthsToRefresh(months, saved)).toEqual(['2026-08']);
  });

  it('takes every older month that is missing instead', () => {
    expect(monthsToRefresh(months, new Map([['2026-08', '2026-11-02T00:00:00Z']]))).toEqual([
      '2026-07',
      '2026-09',
    ]);
  });
});

describe('comparisons', () => {
  const months = ['2025-10', '2025-11', '2025-12', '2026-09', '2026-10', '2026-11'];

  it('finds the file with the earlier period', () => {
    expect(comparedRange('30-days', 'previous', months)).toBe('30-days-previous');
    expect(comparedRange('30-days', 'last-year', months)).toBe('30-days-last-year');
    expect(comparedRange('2026-11', 'previous', months)).toBe('2026-10');
    expect(comparedRange('2026-11', 'last-year', months)).toBe('2025-11');
  });

  it('uses the twelve months before for both comparisons of a year', () => {
    expect(comparedRange('12-months', 'previous', months)).toBe('12-months-previous');
    expect(comparedRange('12-months', 'last-year', months)).toBe('12-months-previous');
  });

  it('has nothing to offer before the saved history', () => {
    expect(comparedRange('2025-10', 'previous', months)).toBeNull();
    expect(comparedRange('2026-09', 'last-year', months)).toBeNull();
    expect(comparedRange('2026-11', 'none', months)).toBeNull();
  });

  it('puts the previous days right before the latest ones', () => {
    expect(comparedDays('2026-12-02', 30, 'previous')).toEqual({
      start: '2026-10-04',
      end: '2026-11-02',
    });
  });

  it('goes back 52 weeks for last year, so the same weekdays line up', () => {
    const { start, end } = comparedDays('2026-12-02', 7, 'last-year');
    expect({ start, end }).toEqual({ start: '2025-11-27', end: '2025-12-03' });
    expect(new Date(end).getUTCDay()).toBe(new Date('2026-12-02').getUTCDay());
  });
});

describe('monthsBefore', () => {
  it('lists complete months only, oldest first', () => {
    expect(monthsBefore('2026-12-02', 3)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(monthsBefore('2026-11-30', 2)).toEqual(['2026-10', '2026-11']);
    expect(monthsBefore('2026-11-29', 2)).toEqual(['2026-09', '2026-10']);
    expect(monthsBefore('2026-01-15', 2)).toEqual(['2025-11', '2025-12']);
    expect(monthsBefore('2026-12-02', settings.historyMonths)[0]).toBe('2024-12');
  });
});
