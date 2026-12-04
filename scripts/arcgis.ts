/** Downloads requests from cities that publish one ArcGIS file per year. */
import { addDays, type RawRequest } from '../src/aggregate.ts';
import { fetchJson, RetryableError, withRetries, type FetchOptions } from '../src/api.ts';
import type { ArcgisCity } from '../src/config.ts';

/** Pairs of longitude and latitude. The last one repeats the first. */
type Ring = readonly (readonly number[])[];

interface Feature<Attributes, Geometry = unknown> {
  attributes: Attributes;
  geometry?: Geometry;
}

interface Page<Item> {
  features: Item[];
  exceededTransferLimit?: boolean;
}

type RequestFeature = Feature<
  Record<string, string | number | null>,
  { x: number | 'NaN'; y: number | 'NaN' }
>;

/** Counts how often a line from the point to the east crosses the rings: an odd number means inside. */
export function isInsideRings(rings: readonly Ring[], lng: number, lat: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let index = 1; index < ring.length; index += 1) {
      const [startLng = 0, startLat = 0] = ring[index - 1] ?? [];
      const [endLng = 0, endLat = 0] = ring[index] ?? [];
      const crosses =
        startLat > lat !== endLat > lat &&
        lng < startLng + ((endLng - startLng) * (lat - startLat)) / (endLat - startLat);
      if (crosses) inside = !inside;
    }
  }
  return inside;
}

export async function downloadFromArcgis(
  city: ArcgisCity,
  { dayCount, ...options }: FetchOptions & { dayCount: number },
): Promise<{ requests: RawRequest[]; updatedAt: string }> {
  const { fields, dataset, areaLayer } = city;

  const ask = <Answer>(path: string, parameters: Record<string, string> = {}): Promise<Answer> => {
    const url = new URL(`${dataset.baseUrl}${path}`);
    url.search = new URLSearchParams({ f: 'json', ...parameters }).toString();
    return withRetries(async () => {
      const { body } = await fetchJson(url.href, options);
      // ArcGIS reports its errors inside an answer with status 200.
      const { error } = body as { error?: { code: number; message: string } };
      if (error) {
        const message = `${city.name} answered ${error.code}: ${error.message}`;
        throw error.code === 429 || error.code >= 500
          ? new RetryableError(message)
          : new Error(message);
      }
      return body as Answer;
    }, options);
  };

  const layerPath = (name: string) => `/${name}/FeatureServer/0`;

  const downloadAll = async <Item>(
    layer: string,
    parameters: Record<string, string>,
  ): Promise<Item[]> => {
    const items: Item[] = [];
    for (;;) {
      const page = await ask<Page<Item>>(`${layerPath(layer)}/query`, {
        outSR: '4326', // Longitude and latitude.
        resultOffset: String(items.length),
        ...parameters,
      });
      items.push(...page.features);
      if (!page.exceededTransferLimit || page.features.length === 0) return items;
    }
  };

  const { services } = await ask<{ services: { name: string }[] }>('');
  const yearOf = (name: string) =>
    name.startsWith(dataset.id) ? Number(name.slice(dataset.id.length)) : NaN;
  const layers = services
    .map(({ name }) => name)
    .filter((name) => yearOf(name) > 0)
    .sort((a, b) => yearOf(a) - yearOf(b));

  // A file for a new year may exist before it has any requests.
  let newest: number | null = null;
  for (const layer of [...layers].reverse()) {
    const statistics = await ask<Page<Feature<{ newest: number | null }>>>(
      `${layerPath(layer)}/query`,
      {
        where: '1=1',
        outStatistics: JSON.stringify([
          {
            statisticType: 'max',
            onStatisticField: fields.createdDate,
            outStatisticFieldName: 'newest',
          },
        ]),
      },
    );
    newest = statistics.features[0]?.attributes.newest ?? null;
    if (newest !== null) break;
  }
  if (newest === null) throw new Error(`${city.name} has no requests in "${dataset.id}…"`);

  const start = addDays(toLocalTime(newest).slice(0, 10), 1 - dayCount);
  const neededLayers = layers.filter((name) => yearOf(name) >= Number(start.slice(0, 4)));
  const readVersions = () =>
    Promise.all(
      neededLayers.map(async (layer) => {
        const { editingInfo } = await ask<{ editingInfo: { dataLastEditDate: number } }>(
          layerPath(layer),
        );
        return editingInfo.dataLastEditDate;
      }),
    );
  const versions = await readVersions();

  const areas = await downloadAll<Feature<Record<string, string>, { rings: Ring[] }>>(
    areaLayer.name,
    { where: '1=1', outFields: areaLayer.nameField },
  );
  const findArea = (lng: number, lat: number) =>
    areas.find(({ geometry }) => geometry && isInsideRings(geometry.rings, lng, lat))?.attributes[
      areaLayer.nameField
    ];

  // The same request can be in the files of two years. Keep it once.
  const byId = new Map<string, RawRequest>();
  for (const layer of neededLayers) {
    const features = await downloadAll<RequestFeature>(layer, {
      where: `${fields.createdDate} >= TIMESTAMP '${start} 00:00:00'`,
      outFields: Object.values(fields).join(','),
      orderByFields: fields.id,
    });
    for (const { attributes, geometry } of features) {
      const closed = attributes[fields.closedDate];
      const lng = Number(geometry?.x ?? NaN);
      const lat = Number(geometry?.y ?? NaN);
      byId.set(String(attributes[fields.id]), {
        created: toLocalTime(Number(attributes[fields.createdDate])),
        closed: closed ? toLocalTime(Number(closed)) : undefined,
        type: attributes[fields.complaintType]?.toString(),
        area: findArea(lng, lat),
        status: attributes[fields.status]?.toString(),
        ...(Number.isFinite(lng) && Number.isFinite(lat) && { lat: String(lat), lng: String(lng) }),
      });
    }
  }

  if (String(await readVersions()) !== String(versions)) {
    throw new Error('The city updated the data during the download. Run the script again.');
  }
  return {
    requests: [...byId.values()].sort((a, b) => a.created.localeCompare(b.created)),
    updatedAt: new Date(Math.max(...versions)).toISOString(),
  };
}

/** The service labels its times as UTC, but they are local: most requests arrive in office hours. */
function toLocalTime(milliseconds: number): string {
  return new Date(milliseconds).toISOString().slice(0, -1);
}
