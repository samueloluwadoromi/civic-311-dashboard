import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALL } from '../src/aggregate.ts';
import { cities, dataPath, settings } from '../src/config.ts';
import {
  comparedDays,
  comparedRange,
  daysRange,
  listUnits,
  rankTypes,
  statsOf,
  yearRange,
  type CityIndex,
  type Period,
  type SavedMonth,
} from '../src/period.ts';

/** Checks the files in public/data, which the weekly refresh replaces. */
describe.each(cities)('the saved data of $name', (city) => {
  const read = <Content>(name: string) =>
    JSON.parse(
      readFileSync(new URL(`../public/${dataPath(city, name)}`, import.meta.url), 'utf8'),
    ) as Content;
  const index = read<CityIndex>('index');
  const months = index.months.map((month) => read<SavedMonth>(month));
  const ranges = settings.rangeDays.map((days) => read<Period>(daysRange(days)));
  const year = read<Period>(yearRange);
  const comparisons = ['previous', 'last-year'] as const;
  const comparedName = (range: string, comparison: (typeof comparisons)[number]) =>
    comparedRange(range, comparison, index.months) ?? '';
  const earlierNames = [
    ...new Set(
      [...settings.rangeDays.map(daysRange), yearRange].flatMap((range) =>
        comparisons.map((comparison) => comparedName(range, comparison)),
      ),
    ),
  ];
  const withMap = [...months, ...ranges, year];
  const periods = [...withMap, ...earlierNames.map((name) => read<Period>(name))];
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  const totalOf = (period: Period) => statsOf(period, ALL, ALL).total;

  it('belongs to the configured dataset and has exactly the files the page offers', () => {
    expect(index.dataset_id).toBe(city.dataset.id);
    expect(index.types).toHaveLength(settings.typeOptionCount);
    const names = [
      'index',
      yearRange,
      ...index.months,
      ...settings.rangeDays.map(daysRange),
      ...earlierNames,
    ];
    const files = readdirSync(new URL(`../public/data/${city.slug}`, import.meta.url));
    expect(files.sort()).toEqual(names.map((name) => `${name}.json`).sort());
  });

  it('covers two years without a gap, and ends on the same day everywhere', () => {
    expect(months).toHaveLength(settings.historyMonths);
    months.forEach((month, position) => {
      expect(month.start).toBe(`${index.months[position]}-01`);
      const next = months[position + 1];
      if (next) expect(Date.parse(next.start) - Date.parse(month.end)).toBe(86_400_000);
    });
    ranges.forEach((range, position) => {
      expect(range.end).toBe(index.data_end);
      expect(listUnits(range)).toHaveLength(settings.rangeDays[position] ?? 0);
    });
  });

  it('has parts that add up to the whole in every period', () => {
    for (const period of periods) {
      const units = listUnits(period).length;
      for (const [area, cells] of Object.entries(period.cells)) {
        const all = statsOf(period, area, ALL);
        const types = period.types.map((type) => statsOf(period, area, type));
        expect(cells).toHaveLength(period.types.length + 1);
        expect(sum(types.map(({ total }) => total))).toBe(all.total);
        expect(sum(types.map(({ closed }) => closed))).toBe(all.closed);
        expect(sum(types.map(({ week_closed }) => week_closed))).toBe(all.week_closed);
        for (const stats of [all, ...types]) {
          expect(stats.counts).toHaveLength(units);
          expect(sum(stats.counts)).toBe(stats.total);
          expect(stats.closed).toBeLessThanOrEqual(stats.total);
          expect(stats.timed).toBeLessThanOrEqual(stats.closed);
          expect(stats.week_closed).toBeLessThanOrEqual(stats.week_eligible);
        }
      }
      const inAreas = city.areas.map(({ value }) => statsOf(period, value, ALL).total);
      expect(Math.min(...inAreas)).toBeGreaterThan(0);
      expect(sum(inAreas)).toBeLessThanOrEqual(totalOf(period));
    }
  });

  it('has a year that matches its twelve months', () => {
    expect(statsOf(year, ALL, ALL).counts).toEqual(months.slice(-12).map(totalOf));
    for (const type of index.types) {
      expect(statsOf(year, ALL, type).total).toBe(
        sum(months.slice(-12).map((month) => statsOf(month, ALL, type).total)),
      );
    }
  });

  it('has earlier periods of the same length, at the right distance', () => {
    for (const days of settings.rangeDays) {
      for (const comparison of comparisons) {
        expect(read<Period>(comparedName(daysRange(days), comparison))).toMatchObject(
          comparedDays(index.data_end, days, comparison),
        );
      }
    }
    const earlierYear = read<Period>(comparedName(yearRange, 'previous'));
    expect(statsOf(earlierYear, ALL, ALL).counts).toEqual(months.slice(0, 12).map(totalOf));
  });

  it('knows for every earlier request whether it closed within a week', () => {
    const { week_eligible, total } = statsOf(
      read<Period>(comparedName(daysRange(7), 'previous')),
      ALL,
      ALL,
    );
    // Closed requests without usable dates are the exception.
    expect(week_eligible / total).toBeGreaterThan(0.9);
  });

  it('has no complaint type split across two spellings', () => {
    for (const period of periods) {
      const names = period.types.map((type) => type.toLowerCase());
      expect(new Set(names).size).toBe(names.length);
      expect(rankTypes(period, ALL)).toHaveLength(settings.topTypeCount);
    }
  });

  it('keeps the map sample within its limit', () => {
    for (const { points } of withMap) {
      expect(points.length).toBeGreaterThan(0);
      // Rounding the share of each month can add a few.
      expect(points.length).toBeLessThanOrEqual(settings.mapSampleSize + 12);
    }
  });
});
