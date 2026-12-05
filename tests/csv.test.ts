import { describe, expect, it } from 'vitest';
import { ALL, parseRequest } from '../src/aggregate.ts';
import { newYork } from '../src/config.ts';
import { csvFileName, toCsv } from '../src/csv.ts';
import { buildPeriod, mergeMonths } from '../src/period.ts';
import { viewFromPeriod, type Filters } from '../src/state.ts';

const request = (day: string, area: string, type: string) =>
  parseRequest(newYork, {
    created: `${day}T10:00:00.000`,
    closed: `${day}T12:30:00.000`,
    status: 'Closed',
    area,
    type,
    lat: '40.7',
    lng: '-73.9',
  });

const november = { start: '2026-11-01', end: '2026-11-30', dataEnd: '2026-12-31' };
const october = { start: '2026-10-01', end: '2026-10-31', dataEnd: '2026-12-31' };
const period = buildPeriod(
  newYork,
  [
    request('2026-11-02', 'BROOKLYN', 'Noise'),
    request('2026-11-03', 'QUEENS', 'Trees, Plants "Other"'),
    request('2026-11-03', 'Unspecified', 'Noise'),
  ],
  november,
);
const earlier = buildPeriod(newYork, [request('2026-10-05', 'BROOKLYN', 'Noise')], october);
const filters: Filters = { range: '2026-11', area: ALL, type: ALL, compare: 'none' };
const linesOf = (text: string) => text.replace('\uFEFF', '').trimEnd().split('\r\n');

describe('toCsv', () => {
  const lines = linesOf(toCsv(newYork, viewFromPeriod(newYork, period, filters)));

  it('starts with the marker that makes Excel read accents, and names every column', () => {
    expect(toCsv(newYork, viewFromPeriod(newYork, period, filters))).toMatch(/^\uFEFFCity,/);
    expect(lines[0]).toBe(
      'City,Source,Period,Figures,From,To,Borough,Complaint type,Requests,Closed,Median hours to close,9 in 10 closed within (hours),At least 7 days old,Closed within 7 days,Times are',
    );
  });

  it('has the total, every type, every area, the requests without one, and every day', () => {
    expect(lines[1]).toBe(
      'New York City,Saved snapshot,Current,Total,2026-11-01,2026-11-30,All,All,3,3,2.5,2.5,3,3,Exact',
    );
    expect(lines).toContain(
      'New York City,Saved snapshot,Current,By borough,2026-11-01,2026-11-30,Brooklyn,All,1,1,2.5,2.5,1,1,Exact',
    );
    expect(lines).toContain(
      'New York City,Saved snapshot,Current,By borough,2026-11-01,2026-11-30,Not recorded,All,1,,,,,,',
    );
    expect(lines).toContain(
      'New York City,Saved snapshot,Current,By day,2026-11-03,2026-11-03,All,All,2,,,,,,',
    );
    expect(lines).toHaveLength(1 + 1 + 2 + newYork.areas.length + 1 + 30);
  });

  it('puts quotes around text with commas or quotes', () => {
    expect(lines.join('\n')).toContain(',All,"Trees, Plants ""Other""",1,');
  });

  it('adds the same rows for an earlier period', () => {
    const view = viewFromPeriod(newYork, period, { ...filters, compare: 'previous' }, earlier);
    const compared = linesOf(toCsv(newYork, view));
    expect(compared).toContain(
      'New York City,Saved snapshot,Earlier,Total,2026-10-01,2026-10-31,All,All,1,1,2.5,2.5,1,1,Exact',
    );
    expect(compared.filter((line) => line.includes(',Earlier,By day,'))).toHaveLength(31);
  });

  it('names the chosen filters in the rows they apply to', () => {
    const chosen = { ...filters, area: 'BROOKLYN', type: 'Noise' };
    const rows = linesOf(toCsv(newYork, viewFromPeriod(newYork, period, chosen)));
    expect(rows[1]).toContain(',Total,2026-11-01,2026-11-30,Brooklyn,Noise,1,');
    expect(rows.find((row) => row.includes('By borough'))).toContain(',Bronx,Noise,0,');
  });

  it('gives months their first and last day, and calls their times estimates', () => {
    const months = [october, november].map((month, index) =>
      buildPeriod(newYork, [request(`2026-1${index}-05`, 'BROOKLYN', 'Noise')], month, {
        withHistograms: true,
      }),
    );
    const year = mergeMonths(months);
    const rows = linesOf(toCsv(newYork, viewFromPeriod(newYork, year, filters)));
    expect(rows[1]).toMatch(/,Estimated$/);
    expect(rows).toContain(
      'New York City,Saved snapshot,Current,By month,2026-10-01,2026-10-31,All,All,1,,,,,,',
    );
  });

  it('leaves cells empty that live data does not have', () => {
    const view = viewFromPeriod(newYork, period, filters);
    const { total, closed, timed, median_hours } = view.stats;
    const stats = { total, closed, timed, median_hours, p90_hours: null };
    const [, row] = linesOf(toCsv(newYork, { ...view, source: 'live', stats }));
    expect(row).toContain(',Live data,');
    expect(row).toMatch(/,3,3,2\.5,,,,Exact$/);
  });

  it('never lets text from the city run as a formula', () => {
    for (const type of ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1+1']) {
      const view = viewFromPeriod(newYork, period, filters);
      const [first] = view.types;
      if (!first) throw new Error('No types');
      const text = toCsv(newYork, { ...view, types: [{ ...first, complaint_type: type }] });
      expect(text).toContain(`,'${type},`);
    }
  });
});

it('names the file after the city and the dates', () => {
  expect(csvFileName(newYork, viewFromPeriod(newYork, period, filters))).toBe(
    '311-new-york-2026-11-01-to-2026-11-30.csv',
  );
});
