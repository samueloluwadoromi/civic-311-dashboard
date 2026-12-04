import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALL } from '../src/aggregate.ts';
import { austin, chicago, newYork } from '../src/config.ts';
import {
  buildLiveQueries,
  buildQueryUrl,
  fetchRows,
  loadLiveView,
  requestsBetween,
} from '../src/api.ts';

const respond = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

const stubFetch = (...responses: (Response | Error)[]) => {
  const fetchMock = vi.fn<() => Promise<Response>>();
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => vi.unstubAllGlobals());

describe('buildQueryUrl', () => {
  it('targets the configured dataset and encodes each clause', () => {
    const url = new URL(
      buildQueryUrl(newYork, {
        select: 'complaint_type,count(*) as n',
        where: "borough = 'A & B'",
        limit: 5,
      }),
    );
    expect(url.origin + url.pathname).toBe('https://data.cityofnewyork.us/resource/erm2-nwe9.json');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      $select: 'complaint_type,count(*) as n',
      $where: "borough = 'A & B'",
      $limit: '5',
    });
  });
});

describe('fetchRows', () => {
  const options = { attempts: 3, retryDelayMs: 0 };

  it('returns rows with the version of the data they came from', async () => {
    stubFetch(respond([{ n: '1' }], 200, { 'Last-Modified': 'Fri, 04 Dec 2026 02:46:24 GMT' }));
    expect(await fetchRows(newYork, { select: 'count(*) as n' }, options)).toEqual({
      rows: [{ n: '1' }],
      lastModified: 'Fri, 04 Dec 2026 02:46:24 GMT',
    });
  });

  it('retries server errors and network failures', async () => {
    const fetchMock = stubFetch(
      respond({}, 503),
      new TypeError('network down'),
      respond([{ n: 'fresh' }]),
    );
    expect((await fetchRows(newYork, {}, options)).rows).toEqual([{ n: 'fresh' }]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a rejected query', async () => {
    const fetchMock = stubFetch(respond({ message: 'No such column' }, 400));
    await expect(fetchRows(newYork, {}, options)).rejects.toThrow('400');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after the last attempt', async () => {
    const fetchMock = stubFetch(respond({}, 503), respond({}, 503), respond({}, 503));
    await expect(fetchRows(newYork, {}, options)).rejects.toThrow('503');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('rejects a response that is not a list of rows', async () => {
    stubFetch(respond({ unexpected: true }));
    await expect(fetchRows(newYork, {}, { attempts: 1 })).rejects.toThrow('list of rows');
  });
});

describe('fetchRows with outdated copies', () => {
  const version = (day: string) => ({ 'Last-Modified': `${day} Dec 2026 02:00:00 GMT` });

  it('retries an answer older than the version already seen', async () => {
    stubFetch(
      respond([{ n: 'old' }], 200, version('Thu, 03')),
      respond([{ n: 'fresh' }], 200, version('Fri, 04')),
    );
    const notBefore = Date.parse('2026-12-04T02:00:00Z');
    const { rows } = await fetchRows(newYork, {}, { attempts: 2, retryDelayMs: 0, notBefore });
    expect(rows).toEqual([{ n: 'fresh' }]);
  });

  it('stops without retrying when the caller cancels', async () => {
    const fetchMock = stubFetch(new DOMException('cancelled', 'AbortError'));
    const signal = AbortSignal.abort();
    await expect(
      fetchRows(newYork, {}, { attempts: 3, retryDelayMs: 0, signal }),
    ).rejects.toThrow();
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe('requestsBetween', () => {
  it('leaves out the records that a city does not resolve', () => {
    expect(requestsBetween(chicago, '2026-11-03', '2026-11-03')).toBe(
      "created_date >= '2026-11-03T00:00:00' and created_date < '2026-11-04T00:00:00'" +
        " and sr_type not in ('311 INFORMATION ONLY CALL', 'Aircraft Noise Complaint')",
    );
  });
});

describe('buildLiveQueries', () => {
  const period = { start: '2026-11-26', end: '2026-12-02' };
  const build = (area: string, type: string) =>
    buildLiveQueries(newYork, { range: '7-days', area, type, compare: 'none' }, period, 10);

  it('covers whole days, up to but not including the day after the last', () => {
    expect(build(ALL, ALL).overall.where).toBe(
      "created_date >= '2026-11-26T00:00:00' and created_date < '2026-12-03T00:00:00'",
    );
  });

  it('leaves out a filter on the dimension being compared', () => {
    const queries = build('QUEENS', 'Noise');
    expect(queries.overall.where).toContain("borough = 'QUEENS'");
    expect(queries.overall.where).toContain('upper(complaint_type)');
    expect(queries.types.where).not.toContain('complaint_type');
    expect(queries.areas.where).not.toContain('borough');
  });

  it('matches both spellings of a type and escapes quotes', () => {
    expect(build(ALL, "Driver's Seat").daily.where).toContain(
      "upper(complaint_type) = 'DRIVER''S SEAT'",
    );
  });

  it('finds types that the city stores with an encoded ampersand', () => {
    expect(build(ALL, 'Alley & Street').daily.where).toContain(
      "in ('ALLEY & STREET', 'ALLEY &AMP; STREET')",
    );
  });

  it('samples the map points', () => {
    expect(build(ALL, ALL).points.where).toContain('unique_key::number % 10 = 0');
    expect(build(ALL, ALL).points.limit).toBe(2000);
  });

  it('refuses a city without live data', () => {
    const filters = { range: '7-days', area: ALL, type: ALL, compare: 'none' } as const;
    expect(() => buildLiveQueries(chicago, filters, period, 10)).toThrow('Chicago');
  });

  it('uses the columns and statuses of the given city', () => {
    const queries = buildLiveQueries(
      austin,
      { range: '7-days', area: '7', type: ALL, compare: 'none' },
      period,
      10,
    );
    expect(queries.overall.where).toContain("sr_location_council_district = '7'");
    expect(queries.overall.select).toContain(
      "sr_status_desc in ('Closed', 'Duplicate (closed)', 'Closed -Incomplete')",
    );
    expect(queries.points.where).toContain("replace(sr_number, '-', '')::number % 10 = 0");
  });
});

describe('loadLiveView', () => {
  const stats = { total: '3', closed: '2', timed: '2', median_hours: '1.23456' };
  /** Answers each query by what it selects, as the version of the dataset given by `lastModified`. */
  const serve = (lastModified: (url: string, call: number) => string) => {
    let call = 0;
    const fetchMock = vi.fn((input: string) => {
      const query = new URL(input).searchParams;
      const select = query.get('$select') ?? '';
      const group = query.get('$group');
      let rows: object[] = [stats];
      if (select.startsWith('max(')) rows = [{ created: '2026-12-03T02:06:33.000' }];
      else if (group === 'area') {
        rows = [
          { area: 'QUEENS', ...stats },
          { area: 'Unspecified', ...stats, total: '1' },
        ];
      } else if (group === 'day') rows = [{ day: '2026-12-02T00:00:00.000', total: '3' }];
      else if (group === 'type_key') rows = [{ type_key: 'PLUMBING', name: 'PLUMBING', ...stats }];
      else if (query.get('$where')?.includes('% ')) {
        rows = [
          {
            created: '2026-12-02T10:00:00.000',
            type: 'PLUMBING',
            area: 'QUEENS',
            lat: '40.712345',
            lng: '-73.951234',
          },
        ];
      }
      call += 1;
      return Promise.resolve(respond(rows, 200, { 'Last-Modified': lastModified(input, call) }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const load = (type = ALL) =>
    loadLiveView(
      newYork,
      { range: '7-days', area: ALL, type, compare: 'none' },
      {
        days: 7,
        sampleStep: 1,
        notBefore: 0,
        signal: new AbortController().signal,
        retryDelayMs: 0,
      },
    );
  const fresh = 'Fri, 04 Dec 2026 02:46:24 GMT';

  it('turns the answers into the same view the snapshot gives', async () => {
    serve(() => fresh);
    const view = await load();
    expect(view).toMatchObject({ source: 'live', start: '2026-11-26', end: '2026-12-02' });
    expect(view.stats).toEqual({
      total: 3,
      closed: 2,
      timed: 2,
      median_hours: 1.23,
      p90_hours: null,
    });
    expect(view.types[0]?.complaint_type).toBe('Plumbing');
    expect(view.areas.map(({ total }) => total)).toEqual([0, 0, 0, 3, 0]);
    expect(view.withoutArea).toBe(1);
    expect(view.timeline.map(({ count }) => count)).toEqual([0, 0, 0, 0, 0, 0, 3]);
    expect(view.points).toEqual([
      {
        lat: 40.7123,
        lng: -73.9512,
        complaint_type: 'Plumbing',
        area: 'QUEENS',
        day: '2026-12-02',
      },
    ]);
  });

  it('adds the selected type when it is outside the top list', async () => {
    serve(() => fresh);
    const view = await load('Noise');
    expect(view.types.map(({ complaint_type }) => complaint_type)).toEqual(['Plumbing', 'Noise']);
  });

  it('never mixes versions: one stale answer is asked for again', async () => {
    const stale = 'Thu, 03 Dec 2026 02:39:26 GMT';
    const fetchMock = serve((_url, call) => (call === 3 ? stale : fresh));
    await load();
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it('starts again when the first answer turns out to be the stale one', async () => {
    const stale = 'Thu, 03 Dec 2026 02:39:26 GMT';
    const fetchMock = serve((_url, call) => (call === 1 ? stale : fresh));
    await load();
    expect(fetchMock).toHaveBeenCalledTimes(12);
  });
});
