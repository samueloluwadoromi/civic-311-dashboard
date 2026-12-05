import { ALL, type MapPoint, type RankedType, type Stats } from './aggregate.ts';
import { settings, type CityConfig } from './config.ts';
import {
  capitalize,
  formatComparison,
  formatDay,
  formatDuration,
  formatMonth,
  formatRequests,
} from './format.ts';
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

/** What the area chart shows. The values of the radio buttons in index.html. */
export type AreaMeasure = 'requests' | 'median' | 'week';

/** Everything the reader can choose and share, by the name of its form field. */
export interface Choices extends Filters {
  measure: AreaMeasure;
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

const earlierPeriods = {
  previous: 'the previous period',
  'last-year': 'the same period last year',
};

/** The main figures in plain words. */
export function summarizeView(
  city: CityConfig,
  { filters, stats, types, unit, comparison }: DashboardView,
): string {
  const place = city.areas.find(({ value }) => value === filters.area)?.label ?? city.name;
  const ofType = filters.type === ALL ? '' : ` of the type ${filters.type}`;
  const count = stats.total === 0 ? 'no requests' : formatRequests(stats.total);
  const compared =
    comparison && filters.compare !== 'none'
      ? `, ${formatComparison(stats.total, comparison.stats.total)} ${earlierPeriods[filters.compare]}`
      : '';

  const details: string[] = [];
  const [topType] = types;
  if (filters.type === ALL && stats.total > 0 && topType) {
    details.push(`${topType.complaint_type} was the most common type`);
  }
  if (stats.median_hours !== null) {
    const isInstant = Math.round(stats.median_hours * 60) === 0;
    const about = unit === 'month' ? 'about ' : '';
    const time = isInstant
      ? 'less than a minute'
      : `${about}${formatDuration(stats.median_hours)} or less`;
    details.push(`half of the closed requests took ${time}`);
  }
  const sentences = [`${place} had ${count}${ofType}${compared}`];
  if (details.length > 0) sentences.push(capitalize(details.join(', and ')));
  return sentences.map((sentence) => `${sentence}.`).join(' ');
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

/** The filters that are not on their first choice, with their names and values in words. */
export const activeFilters = (form: HTMLFormElement) =>
  [...form.querySelectorAll('select')].flatMap((select) => {
    const chosen = select.selectedOptions[0];
    const initial =
      [...select.options].find(({ defaultSelected }) => defaultSelected) ?? select.options[0];
    return !chosen || !initial || chosen === initial
      ? []
      : [
          {
            name: select.name,
            label: capitalize(select.labels[0]?.textContent.trim() ?? ''),
            text: chosen.text,
            initialValue: initial.value,
          },
        ];
  });

export function readChoices(form: HTMLFormElement): Choices {
  return Object.fromEntries(new FormData(form)) as unknown as Choices;
}

export function readFilters(form: HTMLFormElement): Filters {
  const { range, area, type, compare } = readChoices(form);
  return { range, area, type, compare };
}

/**
 * Puts choices in the form. Returns false when the form does not offer one of them, and leaves
 * that field alone. Types are always accepted, because the menu has only the most common ones.
 */
export function setChoices(form: HTMLFormElement, choices: Partial<Choices>): boolean {
  return Object.entries(choices)
    .map(([name, value]: [string, string]) => {
      const field = form.elements.namedItem(name);
      if (field instanceof HTMLSelectElement) {
        const isOffered = [...field.options].some((option) => option.value === value);
        if (!isOffered && name !== 'type') return false;
        if (!isOffered) field.add(new Option(value, value));
        field.value = value;
      } else if (field instanceof RadioNodeList) {
        field.value = value;
        return field.value === value;
      }
      return true;
    })
    .every(Boolean);
}

/** The choices that differ from the initial ones, for the address of the page. */
export function toQuery<Values extends object>(choices: Values, initial: Values): string {
  const query = new URLSearchParams(
    Object.entries(choices).filter(([name, value]) => value !== initial[name as keyof Values]),
  ).toString();
  return query && `?${query}`;
}
