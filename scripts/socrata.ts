import type { RawRequest } from '../src/aggregate.ts';
import {
  fetchLastFullDay,
  fetchRows,
  requestColumns,
  requestsBetween,
  toVersion,
  type FetchOptions,
} from '../src/api.ts';
import type { SocrataCity } from '../src/config.ts';
import { listDays } from '../src/period.ts';

/** A city's data service, ready to download from. */
export interface Source {
  /** The last complete day. */
  endDay: string;
  /** When the city last updated the data, as far as it was read. */
  updatedAt: () => string | null;
  /** Reads all requests of a period in date order, both days included. */
  read: (start: string, end: string) => Promise<RawRequest[]>;
}

const rowLimitPerDay = 50_000;
const parallelDownloads = 3;
/** Several copies answer in turn, so a few questions find the newest one. */
const versionProbes = 6;
const readAttempts = 3;

class DataChangedError extends Error {}

/**
 * Downloads one day per query, a few at a time. A period always comes from a single version of the
 * data. Different periods may come from different versions, because a long download can take hours.
 */
export async function openSocrata(city: SocrataCity, options: FetchOptions): Promise<Source> {
  let { endDay, lastModified } = await fetchLastFullDay(city, options);
  for (let probe = 1; probe < versionProbes; probe += 1) {
    const other = await fetchLastFullDay(city, options);
    if (toVersion(other.lastModified) > toVersion(lastModified)) ({ endDay, lastModified } = other);
  }
  let newestVersion = toVersion(lastModified);

  const readOnce = async (start: string, end: string) => {
    const days = listDays(start, end);
    const queue = [...days];
    const rowsByDay = new Map<string, RawRequest[]>();
    const notBefore = newestVersion;

    const work = async () => {
      for (let day = queue.shift(); day; day = queue.shift()) {
        const { rows, lastModified } = await fetchRows<RawRequest>(
          city,
          {
            select: requestColumns(city),
            where: requestsBetween(city, day, day),
            order: `${city.fields.createdDate},${city.fields.id}`,
            limit: rowLimitPerDay,
          },
          { ...options, notBefore },
        );
        if (rows.length >= rowLimitPerDay) throw new Error(`Too many requests on ${day}`);
        if (toVersion(lastModified) > notBefore) {
          newestVersion = Math.max(newestVersion, toVersion(lastModified));
          throw new DataChangedError('The city kept updating its data during the download');
        }
        rowsByDay.set(day, rows);
      }
    };
    const stopAll = (error: unknown) => {
      queue.length = 0;
      throw error;
    };
    await Promise.all(Array.from({ length: parallelDownloads }, () => work().catch(stopAll)));
    return days.flatMap((day) => rowsByDay.get(day) ?? []);
  };

  return {
    endDay,
    updatedAt: () => (newestVersion === 0 ? null : new Date(newestVersion).toISOString()),
    async read(start, end) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await readOnce(start, end);
        } catch (error) {
          if (!(error instanceof DataChangedError) || attempt >= readAttempts) throw error;
          console.log(`${city.name}: new data arrived, so ${start} to ${end} starts again`);
        }
      }
    },
  };
}
