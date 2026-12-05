import { describe, expect, it } from 'vitest';
import { ALL, parseRequest } from '../src/aggregate.ts';
import { newYork, settings } from '../src/config.ts';
import {
  formatChange,
  formatDuration,
  formatHours,
  formatPercent,
  formatShortChange,
  formatPointChange,
  formatRequests,
  wrapText,
} from '../src/format.ts';
import { buildPeriod, mergeMonths } from '../src/period.ts';
import {
  dataAgeNotice,
  summarizeView,
  toQuery,
  viewFromPeriod,
  type DashboardView,
  type Filters,
} from '../src/state.ts';

const request = (day: string, area: string, type: string, closed = true) =>
  parseRequest(newYork, {
    created: `${day}T10:00:00.000`,
    closed: closed ? `${day}T12:00:00.000` : undefined,
    status: closed ? 'Closed' : 'Open',
    area,
    type,
    lat: '40.7',
    lng: '-73.9',
  });

// Enough other types in Queens to push the citywide leader, Noise, out of the area's top list.
const queensTypes = Array.from({ length: settings.topTypeCount }, (_, index) => `Type ${index}`);
const requests = [
  request('2026-11-10', 'BROOKLYN', 'Noise'),
  request('2026-11-29', 'BROOKLYN', 'Noise'),
  request('2026-11-30', 'BROOKLYN', 'Noise', false),
  request('2026-11-30', 'Unspecified', 'Noise'),
  request('2026-11-30', 'QUEENS', 'Noise'),
  ...queensTypes.flatMap((type) => [
    request('2026-11-30', 'QUEENS', type),
    request('2026-11-30', 'QUEENS', type),
  ]),
];
const period = buildPeriod(newYork, requests, {
  start: '2026-11-01',
  end: '2026-11-30',
  dataEnd: '2026-11-30',
});
const view = (filters: Partial<Filters>) =>
  viewFromPeriod(newYork, period, {
    range: '30-days',
    area: ALL,
    type: ALL,
    compare: 'none',
    ...filters,
  });

describe('viewFromPeriod', () => {
  it('applies both filters to the key figures', () => {
    expect(view({ area: 'BROOKLYN', type: 'Noise' }).stats).toMatchObject({
      total: 3,
      closed: 2,
      median_hours: 2,
    });
  });

  it('counts per day, oldest first', () => {
    const { timeline, unit } = view({ area: 'BROOKLYN' });
    expect(unit).toBe('day');
    expect(timeline).toHaveLength(30);
    expect(timeline.filter(({ count }) => count > 0)).toEqual([
      { when: '2026-11-10', count: 1 },
      { when: '2026-11-29', count: 1 },
      { when: '2026-11-30', count: 1 },
    ]);
  });

  it('counts per month in a period of months', () => {
    const toMonth = (start: string, end: string) =>
      buildPeriod(newYork, requests, { start, end, dataEnd: end }, { withHistograms: true });
    const year = mergeMonths([
      toMonth('2026-10-01', '2026-10-31'),
      toMonth('2026-11-01', '2026-11-30'),
    ]);
    const { timeline, unit } = viewFromPeriod(newYork, year, {
      range: '12-months',
      area: 'BROOKLYN',
      type: ALL,
      compare: 'none',
    });
    expect(unit).toBe('month');
    expect(timeline).toEqual([
      { when: '2026-10', count: 0 },
      { when: '2026-11', count: 3 },
    ]);
  });

  it('keeps every area for comparison while filtering by type', () => {
    const { areas } = view({ area: 'BROOKLYN', type: 'Noise' });
    expect(areas).toHaveLength(5);
    expect(areas.find(({ label }) => label === 'Queens')?.total).toBe(1);
  });

  it('adds the selected type when it is outside the top list', () => {
    const names = (filters: Partial<Filters>) =>
      view(filters).types.map(({ complaint_type }) => complaint_type);
    expect(names({ area: 'QUEENS' })).not.toContain('Noise');
    expect(names({ area: 'QUEENS', type: 'Noise' })).toHaveLength(settings.topTypeCount + 1);
    expect(names({ area: 'QUEENS', type: 'Noise' }).at(-1)).toBe('Noise');
  });

  it('counts requests that have no area', () => {
    expect(view({}).withoutArea).toBe(1);
  });

  it('applies both filters to the map points', () => {
    expect(view({}).points).toHaveLength(view({}).stats.total);
    expect(view({ area: 'BROOKLYN' }).points).toHaveLength(3);
    expect(view({ type: 'Noise' }).points).toHaveLength(5);
  });

  it('shows zeros for a type that did not occur', () => {
    expect(view({ type: 'Snow' }).stats.total).toBe(0);
    expect(view({ type: 'Snow' }).timeline).toHaveLength(30);
  });
});

describe('a view with an earlier period', () => {
  const earlier = buildPeriod(
    newYork,
    [
      request('2026-10-01', 'BROOKLYN', 'Noise'),
      request('2026-10-31', 'BROOKLYN', 'Plumbing'),
      request('2026-10-31', 'QUEENS', 'Type 3', false),
    ],
    { start: '2026-10-01', end: '2026-10-31', dataEnd: '2026-11-30' },
  );
  const compare = (filters: Partial<Filters>) => {
    const all: Filters = {
      range: '2026-11',
      area: ALL,
      type: ALL,
      compare: 'previous',
      ...filters,
    };
    const { comparison, ...current } = viewFromPeriod(newYork, period, all, earlier);
    if (!comparison) throw new Error('There is no comparison');
    return { comparison, current };
  };

  it('applies the same filters to both', () => {
    const { comparison } = compare({ area: 'BROOKLYN', type: 'Noise' });
    expect(comparison).toMatchObject({ start: '2026-10-01', end: '2026-10-31' });
    expect(comparison.stats.total).toBe(1);
    expect(comparison.timeline).toHaveLength(31);
  });

  it('lines up types and areas with the current ones, also those without earlier requests', () => {
    const { comparison, current } = compare({});
    expect(comparison.types.map(({ complaint_type }) => complaint_type)).toEqual(
      current.types.map(({ complaint_type }) => complaint_type),
    );
    const totalOf = (name: string) =>
      comparison.types.find(({ complaint_type }) => complaint_type === name)?.total;
    expect([totalOf('Type 3'), totalOf('Type 4')]).toEqual([1, 0]);
    expect(comparison.areas.map(({ value }) => value)).toEqual(
      current.areas.map(({ value }) => value),
    );
  });

  it('has no comparison without an earlier period', () => {
    expect(view({ compare: 'previous' }).comparison).toBeNull();
  });
});

describe('changes', () => {
  it('says how much, in which direction and from what', () => {
    expect(formatChange(332230, 304950)).toBe('+8.9%, up from 304,950');
    expect(formatChange(90, 100)).toBe('-10.0%, down from 100');
  });

  it('does not call a tiny or missing change a change', () => {
    expect(formatChange(100, 100)).toBe('No change from 100');
    expect(formatChange(100001, 100000)).toBe('About the same as 100,000');
  });

  it('does not divide by zero', () => {
    expect(formatChange(5, 0)).toBe('Up from 0');
    expect(formatChange(0, 0)).toBe('No change from 0');
    expect(formatShortChange(5, 0)).toBe('New');
    expect(formatShortChange(0, 0)).toBe('0.0%');
    expect(formatShortChange(0, 5)).toBe('-100.0%');
  });

  it('compares shares in percentage points that match the rounded shares', () => {
    expect(formatPointChange(0.7904, 0.7686)).toBe('+2.1 points, up from 76.9%');
    expect(formatPointChange(0.5, 0.75)).toBe('-25.0 points, down from 75.0%');
    expect(formatPointChange(0.79, 0.79)).toBe('No change from 79.0%');
    expect(formatPointChange(null, 0.79)).toBe('');
    expect(formatPointChange(0.79, null)).toBe('');
  });
});

describe('summarizeView', () => {
  const summary = (filters: Partial<Filters>, changes: Partial<DashboardView> = {}) =>
    summarizeView(newYork, { ...view(filters), ...changes });
  const earlier = (total: number) => {
    const current = view({});
    return { comparison: { ...current, stats: { ...current.stats, total } } };
  };

  it('names the place, the number, the most common type and the usual time', () => {
    expect(summary({ area: 'BROOKLYN' })).toBe(
      'Brooklyn had 3 requests. Noise was the most common type, and half of the closed requests took 2 hours or less.',
    );
  });

  it('names the chosen type instead of the most common one', () => {
    expect(summary({ area: 'BROOKLYN', type: 'Noise' })).toBe(
      'Brooklyn had 3 requests of the type Noise. Half of the closed requests took 2 hours or less.',
    );
  });

  it('puts an earlier period in words', () => {
    const { total } = view({}).stats;
    expect(summary({ compare: 'previous' }, earlier(total * 2))).toContain(
      `New York City had ${total} requests, 50.0% fewer than in the previous period.`,
    );
    expect(summary({ compare: 'last-year' }, earlier(total / 2))).toContain(
      '100.0% more than in the same period last year.',
    );
    expect(summary({ compare: 'previous' }, earlier(total))).toContain(
      'as many as in the previous period.',
    );
    expect(summary({ compare: 'previous' }, earlier(0))).toContain(
      'compared with none in the previous period.',
    );
  });

  it('says when a time is an estimate, or next to nothing', () => {
    const { stats } = view({});
    expect(summary({}, { unit: 'month' })).toContain('took about 2 hours or less.');
    expect(summary({}, { stats: { ...stats, median_hours: 0 } })).toContain(
      'took less than a minute.',
    );
  });

  it('leaves out what is not known', () => {
    expect(summary({ area: 'BRONX' })).toBe('Bronx had no requests.');
    expect(summary({ area: 'BRONX', type: 'Noise' })).toBe(
      'Bronx had no requests of the type Noise.',
    );
    const { stats } = view({});
    expect(summary({ type: 'Noise' }, { stats: { ...stats, total: 1, median_hours: null } })).toBe(
      'New York City had 1 request of the type Noise.',
    );
  });
});

describe('toQuery', () => {
  const initial = { range: '30-days', area: 'all', type: 'all' };

  it('holds only what differs from the start', () => {
    expect(toQuery(initial, initial)).toBe('');
    expect(toQuery({ ...initial, area: 'BROOKLYN' }, initial)).toBe('?area=BROOKLYN');
  });

  it('survives any character in a name', () => {
    const type = 'Food & Drink = 100% "fresh"? #1 + more';
    const query = toQuery({ ...initial, type }, initial);
    expect(new URLSearchParams(query).get('type')).toBe(type);
  });
});

describe('dataAgeNotice', () => {
  const notice = (end: string, savedOn: string, today: string) =>
    dataAgeNotice({ data_end: end, generated_at: `${savedOn}T11:17:00.000Z` }, today);

  it('says nothing while the weekly refresh works', () => {
    expect(notice('2026-12-02', '2026-12-04', '2026-12-04')).toBeNull();
    expect(notice('2026-12-02', '2026-12-04', '2026-12-13')).toBeNull();
  });

  it('warns when the city stopped publishing', () => {
    expect(notice('2026-10-09', '2026-12-04', '2026-12-04')).toBe(
      'The city’s data is behind. When it was last checked, on Dec 4, 2026, it ended on Oct 9, 2026.',
    );
  });

  it('warns when this site was not refreshed', () => {
    expect(notice('2026-12-02', '2026-12-04', '2027-01-20')).toBe(
      'This saved copy was last updated on Dec 4, 2026.',
    );
  });
});

describe('formatting', () => {
  it('picks a readable unit for durations', () => {
    expect(formatDuration(null)).toBe('No data');
    expect(formatDuration(0.5)).toBe('30 minutes');
    expect(formatDuration(1 / 60)).toBe('1 minute');
    expect(formatDuration(0.999)).toBe('1 hour');
    expect(formatDuration(4.42)).toBe('4.4 hours');
    expect(formatDuration(152.49)).toBe('6.4 days');
  });

  it('keeps hours aligned and counts grammatical', () => {
    expect(formatHours(3)).toBe('3.0');
    expect(formatRequests(1)).toBe('1 request');
    expect(formatRequests(1200)).toBe('1,200 requests');
  });

  it('wraps names after spaces and slashes', () => {
    expect(wrapText('Damaged Tree', 15)).toEqual(['Damaged Tree']);
    expect(wrapText('Traffic Signal Condition', 15)).toEqual(['Traffic Signal', 'Condition']);
    expect(wrapText('General Construction/Plumbing', 15)).toEqual([
      'General',
      'Construction/',
      'Plumbing',
    ]);
  });

  it('does not divide by zero', () => {
    expect(formatPercent(0, 0)).toBe('No data');
    expect(formatPercent(264194, 334260)).toBe('79.0%');
  });
});

describe('wrapText with a limit', () => {
  const name = 'Tree Trim Request (NO LONGER BEING ACCEPTED)';

  it('ends with an ellipsis when lines are left out', () => {
    expect(wrapText(name, 15, 3)).toEqual(['Tree Trim', 'Request (NO', 'LONGER BEING…']);
  });

  it('leaves text that fits alone', () => {
    expect(wrapText('Noise - Residential', 15, 3)).toEqual(['Noise -', 'Residential']);
  });
});
