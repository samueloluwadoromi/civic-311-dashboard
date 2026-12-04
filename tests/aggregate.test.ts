import { describe, expect, it } from 'vitest';
import {
  addDays,
  lastCompleteDay,
  median,
  normalizeComplaintType,
  p90,
  parseRequest as parseCityRequest,
  sampleEvenly,
  summarize,
  type RawRequest,
} from '../src/aggregate.ts';
import { austin, chicago, cities, newYork, sanFrancisco, type CityConfig } from '../src/config.ts';

const parseRequest = (request: RawRequest) => parseCityRequest(newYork, request);

const raw = (overrides: Partial<RawRequest> = {}): RawRequest => ({
  created: '2026-11-30T10:00:00.000',
  closed: '2026-11-30T12:30:00.000',
  type: 'Noise',
  area: 'BROOKLYN',
  status: 'Closed',
  lat: '40.712345',
  lng: '-73.951234',
  ...overrides,
});

describe('median and p90', () => {
  it('handles odd, even, unsorted and single-value input', () => {
    expect(median([9, 1, 5])).toBe(5);
    expect(median([10, 2, 4, 1])).toBe(3);
    expect(median([7])).toBe(7);
  });

  it('sorts numerically, not alphabetically', () => {
    expect(median([100, 9, 20])).toBe(20);
  });

  it('interpolates the 90th percentile', () => {
    expect(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBeCloseTo(9.1);
  });

  it('returns null when there is nothing to measure', () => {
    expect(median([])).toBeNull();
    expect(p90([])).toBeNull();
  });

  it('leaves its input untouched', () => {
    const values = [3, 1, 2];
    median(values);
    expect(values).toEqual([3, 1, 2]);
  });
});

describe('normalizeComplaintType', () => {
  it('merges the all-capitals spelling into the mixed-case one', () => {
    expect(normalizeComplaintType('HEAT/HOT WATER')).toBe('Heat/Hot Water');
    expect(normalizeComplaintType('Heat/Hot Water')).toBe('Heat/Hot Water');
  });

  it('keeps acronyms inside mixed-case names', () => {
    expect(normalizeComplaintType('DOF Property - Payment Issue')).toBe(
      'DOF Property - Payment Issue',
    );
  });

  it('shows an encoded ampersand as one', () => {
    expect(normalizeComplaintType('Alley &amp; Street')).toBe('Alley & Street');
    expect(normalizeComplaintType('ALLEY &AMP; STREET')).toBe('Alley & Street');
  });

  it('labels a missing type', () => {
    expect(normalizeComplaintType(undefined)).toBe('Unspecified');
  });
});

describe('parseRequest', () => {
  it('computes resolution time in hours', () => {
    expect(parseRequest(raw())).toMatchObject({ day: '2026-11-30', closed: true, hours: 2.5 });
  });

  it('counts but does not time a request closed before it was opened', () => {
    expect(parseRequest(raw({ closed: '2026-11-29T10:00:00.000' }))).toMatchObject({
      closed: true,
      hours: null,
    });
  });

  it('follows the status, not the closing date', () => {
    expect(parseRequest(raw({ status: 'Open' }))).toMatchObject({ closed: false, hours: null });
  });

  it('counts a closed request that has no closing date', () => {
    expect(parseRequest(raw({ closed: undefined }))).toMatchObject({ closed: true, hours: null });
  });

  it('keeps a request without coordinates, off the map', () => {
    expect(parseRequest(raw({ lat: undefined, lng: undefined })).point).toBeNull();
  });

  it('keeps a request located outside the city, off the map', () => {
    expect(parseRequest(raw({ lat: '3.442387', lng: '-105.983195' })).point).toBeNull();
    expect(parseRequest(raw({ lat: '0', lng: '0' })).point).toBeNull();
  });

  it('finds the area behind the values in the dataset', () => {
    const areaOf = (city: CityConfig, area?: string) => parseCityRequest(city, raw({ area })).area;
    expect(areaOf(sanFrancisco, '9.0')).toBe('9');
    expect(areaOf(sanFrancisco, '9')).toBe('9');
    expect(areaOf(chicago, '24')).toBe('west');
    expect(areaOf(chicago, '78')).toBe('Unspecified');
    expect(areaOf(chicago, undefined)).toBe('Unspecified');
  });

  it('accepts every status the city uses for closed requests', () => {
    const isClosed = (status: string) => parseCityRequest(austin, raw({ status })).closed;
    expect(isClosed('Closed')).toBe(true);
    expect(isClosed('Duplicate (closed)')).toBe(true);
    expect(isClosed('Duplicate (open)')).toBe(false);
  });
});

describe('summarize', () => {
  it('separates total, closed and timed requests', () => {
    const requests = [
      raw(),
      raw({ closed: '2026-11-30T14:30:00.000' }),
      raw({ closed: undefined }),
      raw({ status: 'Open', closed: undefined }),
    ].map(parseRequest);
    expect(summarize(requests)).toEqual({
      total: 4,
      closed: 3,
      timed: 2,
      median_hours: 3.5,
      p90_hours: 4.3,
    });
  });
});

describe('sampleEvenly', () => {
  it('spreads the sample over the whole list and never repeats', () => {
    const items = Array.from({ length: 1000 }, (_, index) => index);
    const sample = sampleEvenly(items, 10);
    expect(sample).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
    expect(new Set(sampleEvenly(items, 333)).size).toBe(333);
  });

  it('returns everything when the list is short', () => {
    expect(sampleEvenly([1, 2], 10)).toEqual([1, 2]);
  });
});

describe('addDays', () => {
  it('crosses months, leap days and clock changes', () => {
    expect(addDays('2026-12-01', -1)).toBe('2026-11-30');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02');
  });
});

describe('lastCompleteDay', () => {
  /** Four normal weeks of 100 requests a day and 20 on weekends, then the given days. */
  const days = (...latest: number[]) => {
    const counts = new Map<string, number>();
    for (let offset = 0; offset < 28; offset += 1) {
      counts.set(addDays('2026-09-07', offset), offset % 7 < 5 ? 100 : 20); // Starts on a Monday.
    }
    latest.forEach((count, offset) => counts.set(addDays('2026-10-05', offset), count));
    return counts;
  };

  it('leaves out the newest day, which is still filling up', () => {
    expect(lastCompleteDay(days(95, 105, 60))).toBe('2026-10-06');
  });

  it('goes back past days that hold only a few stray requests', () => {
    expect(lastCompleteDay(days(95, 105, 98, 101, 90, 2, 0, 1))).toBe('2026-10-09');
  });

  it('compares a weekend with other weekends', () => {
    expect(lastCompleteDay(days(95, 105, 98, 101, 90, 18, 15, 40))).toBe('2026-10-11');
  });

  it('refuses data that has no normal day at the end', () => {
    expect(() => lastCompleteDay(new Map([['2026-10-05', 1]]))).toThrow('complete day');
  });
});

describe('the cities', () => {
  it('have different addresses and areas', () => {
    expect(new Set(cities.map(({ slug }) => slug)).size).toBe(cities.length);
    for (const { areas } of cities) {
      expect(new Set(areas.map(({ value }) => value)).size).toBe(areas.length);
    }
  });

  it('put each of the 77 community areas of Chicago in one part of the city', () => {
    const communityAreas = chicago.areas.flatMap(({ includes }) => includes?.map(Number) ?? []);
    expect(communityAreas.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 77 }, (_, index) => index + 1),
    );
  });

  it('only offer live data when the dataset stores the areas as they are', () => {
    const grouped = cities.filter(({ live, areas }) => live && areas.some((area) => area.includes));
    expect(grouped).toEqual([]);
  });
});
