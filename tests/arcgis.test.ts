import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadFromArcgis, isInsideRings } from '../scripts/arcgis.ts';
import { minneapolis } from '../src/config.ts';

const square = [
  [-93.3, 44.9],
  [-93.2, 44.9],
  [-93.2, 45.0],
  [-93.3, 45.0],
  [-93.3, 44.9],
];
const hole = [
  [-93.26, 44.94],
  [-93.24, 44.94],
  [-93.24, 44.96],
  [-93.26, 44.96],
  [-93.26, 44.94],
];

describe('isInsideRings', () => {
  it('tells inside from outside, and leaves out holes', () => {
    expect(isInsideRings([square], -93.25, 44.95)).toBe(true);
    expect(isInsideRings([square], -93.35, 44.95)).toBe(false);
    expect(isInsideRings([square], 0, 0)).toBe(false);
    expect(isInsideRings([square, hole], -93.25, 44.95)).toBe(false);
    expect(isInsideRings([square, hole], -93.28, 44.95)).toBe(true);
  });
});

describe('downloadFromArcgis', () => {
  const request = (id: number, opened: string, x = -93.25, y = 44.95) => ({
    attributes: {
      CASEID: id,
      OPENEDDATETIME: Date.parse(opened),
      CLOSEDDATETIME: id % 2 ? Date.parse(opened) + 3_600_000 : null,
      TYPENAME: 'Pothole',
      CASESTATUS: id % 2 ? 0 : 1,
    },
    geometry: { x, y },
  });
  /** Two files per year, where the older one also holds the first request of the newer one. */
  const files: Record<string, ReturnType<typeof request>[]> = {
    Public_311_2025: [request(1, '2025-12-30T10:00:00Z'), request(2, '2026-01-02T10:00:00Z')],
    Public_311_2026: [
      request(2, '2026-01-02T10:00:00Z'),
      request(3, '2026-01-03T10:00:00Z', 0, 0),
      request(5, '2026-01-04T10:00:00Z'),
    ],
  };
  const serve = ({ editedAgain = false, busyOnce = false } = {}) => {
    let edits = 0;
    let busy = busyOnce;
    const answer = (url: URL): object => {
      const name = /services\/([^/?]+)/.exec(url.pathname)?.[1];
      if (!name) {
        return {
          services: ['Public_311_2026', 'Parks', ...Object.keys(files)].map((n) => ({ name: n })),
        };
      }
      if (busy) {
        busy = false;
        return { error: { code: 504, message: 'Try again' } };
      }
      if (name === 'Minneapolis_Communities') {
        return {
          features: [{ attributes: { CommName: 'Nokomis' }, geometry: { rings: [square] } }],
        };
      }
      const rows = files[name];
      if (!rows) return { error: { code: 400, message: 'Invalid URL' } };
      if (!url.pathname.endsWith('/query')) {
        edits += 1;
        return { editingInfo: { dataLastEditDate: editedAgain ? edits : 1_760_451_697_000 } };
      }
      if (url.searchParams.has('outStatistics')) {
        const newest = Math.max(...rows.map(({ attributes }) => attributes.OPENEDDATETIME));
        return { features: [{ attributes: { newest } }] };
      }
      // One row per answer, so that every file needs several.
      const offset = Number(url.searchParams.get('resultOffset'));
      return {
        features: rows.slice(offset, offset + 1),
        exceededTransferLimit: offset + 1 < rows.length,
      };
    };
    vi.stubGlobal('fetch', (input: string) =>
      Promise.resolve(new Response(JSON.stringify(answer(new URL(input))))),
    );
  };
  const download = () =>
    downloadFromArcgis(minneapolis, { dayCount: 10, attempts: 2, retryDelayMs: 0 });

  afterEach(() => vi.unstubAllGlobals());

  it('joins the yearly files and drops requests that are in two of them', async () => {
    serve();
    const { requests } = await download();
    expect(requests.map(({ created }) => created)).toEqual([
      '2025-12-30T10:00:00.000',
      '2026-01-02T10:00:00.000',
      '2026-01-03T10:00:00.000',
      '2026-01-04T10:00:00.000',
    ]);
  });

  it('turns a feature into a request, with the area its location lies in', async () => {
    serve();
    const { requests, updatedAt } = await download();
    expect(requests[0]).toEqual({
      created: '2025-12-30T10:00:00.000',
      closed: '2025-12-30T11:00:00.000',
      type: 'Pothole',
      area: 'Nokomis',
      status: '0',
      lat: '44.95',
      lng: '-93.25',
    });
    expect(requests[1]?.closed).toBeUndefined();
    expect(requests[2]?.area).toBeUndefined();
    expect(updatedAt).toBe('2025-10-14T14:21:37.000Z');
  });

  it('retries a temporary error inside a successful answer', async () => {
    serve({ busyOnce: true });
    expect((await download()).requests).toHaveLength(4);
  });

  it('stops when the city changes the data during the download', async () => {
    serve({ editedAgain: true });
    await expect(download()).rejects.toThrow('during the download');
  });
});
