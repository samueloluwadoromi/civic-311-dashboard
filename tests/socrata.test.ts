import { afterEach, describe, expect, it, vi } from 'vitest';
import { newYork } from '../src/config.ts';
import { openSocrata } from '../scripts/socrata.ts';

const older = 'Thu, 03 Dec 2026 02:00:00 GMT';
const newer = 'Fri, 04 Dec 2026 02:00:00 GMT';
const options = { attempts: 4, retryDelayMs: 0 };

/**
 * Imitates a service with several copies of the data. `chooseVersion` gets the number of the query
 * and returns the version of the copy that answers it. Every day has one request.
 */
const stubService = (chooseVersion: (query: number) => string) => {
  let queries = 0;
  vi.stubGlobal('fetch', (url: string) => {
    queries += 1;
    const version = chooseVersion(queries);
    const { searchParams } = new URL(url);
    const isNewest = searchParams.get('$select')?.startsWith('max(');
    const day = /'(\d{4}-\d\d-\d\d)T/.exec(searchParams.get('$where') ?? '')?.[1] ?? '';
    const created = isNewest ? (version === newer ? '2026-12-03' : '2026-12-02') : day;
    return Promise.resolve(
      new Response(JSON.stringify([{ created: `${created}T08:00:00.000`, status: version }]), {
        // The city is preparing the next version, so even the newest copy is called outdated.
        headers: { 'Last-Modified': version, 'X-SODA2-Data-Out-Of-Date': 'true' },
      }),
    );
  });
};

afterEach(() => vi.unstubAllGlobals());

describe('openSocrata', () => {
  it('finds the newest version when some copies lag behind', async () => {
    stubService((query) => (query === 3 ? newer : older));
    const source = await openSocrata(newYork, options);
    expect(source.endDay).toBe('2026-12-02');
    expect(source.updatedAt()).toBe('2026-12-04T02:00:00.000Z');
  });

  it('reads all days from that version, in date order', async () => {
    stubService((query) => (query % 2 === 0 ? newer : older));
    const source = await openSocrata(newYork, options);
    const requests = await source.read('2026-11-29', '2026-12-02');
    expect(requests.map(({ created }) => created.slice(0, 10))).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
    expect(new Set(requests.map(({ status }) => status))).toEqual(new Set([newer]));
  });

  it('starts a period again when a newer version appears halfway', async () => {
    stubService((query) => (query > 8 ? newer : older));
    const source = await openSocrata(newYork, options);
    expect(source.updatedAt()).toBe('2026-12-03T02:00:00.000Z');
    const requests = await source.read('2026-11-20', '2026-11-30');
    expect(requests).toHaveLength(11);
    expect(new Set(requests.map(({ status }) => status))).toEqual(new Set([newer]));
    expect(source.updatedAt()).toBe('2026-12-04T02:00:00.000Z');
  });
});
