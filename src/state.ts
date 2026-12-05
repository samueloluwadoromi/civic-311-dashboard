import { ALL, type MapPoint, type RankedType, type Stats } from './aggregate.ts';
import { settings, type CityConfig } from './config.ts';
import { formatDay, formatMonth } from './format.ts';
import {
  daysRange,
  listUnits,
  rankTypes,
  statsOf,
  toPoints,
  yearRange,
  type CityIndex,
  type Comparison,
  type Period,
} from './period.ts';

export interface Filters {
  /** The name of a period, see `daysRange` in period.ts. */
  range: string;
  /** An area value from the config, or ALL. */
  area: string;
  /** A complaint type, or ALL. */
  type: string;
  compare: Comparison | 'none';
}

export interface AreaStats extends Stats {
  value: string;
  label: string;
}

/** The figures of an earlier period, with the same filters. */
export interface EarlierView {
  start: string;
  end: string;
  stats: Stats;
  /** In the order of the current types and areas. */
  types: RankedType[];
  areas: AreaStats[];
  withoutArea: number;
  timeline: DashboardView['timeline'];
}

/** Everything the page shows for one choice of filters. */
export interface DashboardView {
  source: 'snapshot' | 'live';
  filters: Filters;
  start: string;
  end: string;
  stats: Stats;
  /** Ignores the type filter, so the selected type can be compared with the others. */
  types: RankedType[];
  /** Ignores the area filter, for the same reason. */
  areas: AreaStats[];
  /** Requests counted citywide only, because no area was recorded. */
  withoutArea: number;
  /** What `timeline` counts by. Times in a period of months are estimates. */
  unit: Period['unit'];
  /** Requests per day (YYYY-MM-DD) or month (YYYY-MM), oldest first. */
  timeline: { when: string; count: number }[];
  /** A sample of the filtered requests that have a location. */
  points: MapPoint[];
  comparison: EarlierView | null;
}

/** Appends the selected type when it is not common enough to be in the list already. */
export function withSelectedType(
  types: readonly RankedType[],
  selected: string,
  stats: Stats,
): RankedType[] {
  const isListed = types.some(({ complaint_type }) => complaint_type === selected);
  return selected === ALL || isListed
    ? [...types]
    : [...types, { complaint_type: selected, ...stats }];
}

/** The parts of a view that are the same for the current and an earlier period. */
function readPeriod(city: CityConfig, period: Period, { area, type }: Filters) {
  const stats = statsOf(period, area, type);
  const areas = city.areas.map((entry) => ({ ...entry, ...statsOf(period, entry.value, type) }));
  const inAreas = areas.reduce((sum, { total }) => sum + total, 0);
  return {
    start: period.start,
    end: period.end,
    stats,
    areas,
    withoutArea: statsOf(period, ALL, type).total - inAreas,
    timeline: listUnits(period).map((when, index) => ({ when, count: stats.counts[index] ?? 0 })),
  };
}

export function viewFromPeriod(
  city: CityConfig,
  period: Period,
  filters: Filters,
  earlier: Period | null = null,
): DashboardView {
  const { area, type } = filters;
  const current = readPeriod(city, period, filters);
  const types = withSelectedType(rankTypes(period, area), type, current.stats);

  return {
    ...current,
    source: 'snapshot',
    filters,
    types,
    unit: period.unit,
    points: toPoints(city, period).filter(
      (point) =>
        (area === ALL || point.area === area) && (type === ALL || point.complaint_type === type),
    ),
    comparison: earlier && {
      ...readPeriod(city, earlier, filters),
      types: types.map(({ complaint_type }) => ({
        complaint_type,
        ...statsOf(earlier, area, complaint_type),
      })),
    },
  };
}

const daysBetween = (start: string, end: string) =>
  (Date.parse(end) - Date.parse(start)) / 86_400_000;

/** Says when the figures are older than the weekly refresh explains. `today` is YYYY-MM-DD. */
export function dataAgeNotice(
  { data_end, generated_at }: Pick<CityIndex, 'data_end' | 'generated_at'>,
  today: string,
): string | null {
  const savedOn = generated_at.slice(0, 10);
  if (daysBetween(data_end, savedOn) > settings.usualDelayDays) {
    return `The city’s data is behind. When it was last checked, on ${formatDay(savedOn)}, it ended on ${formatDay(data_end)}.`;
  }
  if (daysBetween(savedOn, today) > 2 * settings.refreshDays) {
    return `This saved copy was last updated on ${formatDay(savedOn)}.`;
  }
  return null;
}

const toOption = ({ value, label }: { value: string; label: string }) => new Option(label, value);

/** Fills the filter form. It starts on the longest range in days and no other filter, and reset returns there. */
export function setUpFilters(city: CityConfig, form: HTMLFormElement, index: CityIndex): void {
  const select = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
  const initial = Math.max(...settings.rangeDays);
  const months = document.createElement('optgroup');
  months.label = 'One month';
  months.append(
    ...[...index.months]
      .reverse()
      .map((month) => toOption({ value: month, label: formatMonth(month) })),
  );
  select('range').replaceChildren(
    ...settings.rangeDays.map(
      (days) =>
        // Both flags: the first is what reset returns to, the second selects it now.
        new Option(`Latest ${days} days`, daysRange(days), days === initial, days === initial),
    ),
    toOption({ value: yearRange, label: 'Latest 12 full months' }),
    months,
  );
  select('compare').replaceChildren(
    ...[
      { value: 'none', label: 'Nothing' },
      { value: 'previous', label: 'Previous period' },
      { value: 'last-year', label: 'Same period last year' },
    ].map(toOption),
  );
  const all = { value: ALL, label: 'All' };
  select('area').replaceChildren(...[all, ...city.areas].map(toOption));
  select('type').replaceChildren(
    ...[all, ...index.types.map((type) => ({ value: type, label: type }))].map(toOption),
  );
}

/** The chosen date range, and any other filter that is not on its first option. */
export function summarizeFilters(form: HTMLFormElement): string {
  return [...form.querySelectorAll('select')]
    .filter(({ name, selectedIndex }) => name === 'range' || selectedIndex > 0)
    .map(({ selectedOptions }) => selectedOptions[0]?.text)
    .join(', ');
}

export function readFilters(form: HTMLFormElement): Filters {
  const read = (name: string) => new FormData(form).get(name) as string;
  return {
    range: read('range'),
    area: read('area'),
    type: read('type'),
    compare: read('compare') as Filters['compare'],
  };
}
