import { ALL, type Stats } from './aggregate.ts';
import type { CityConfig } from './config.ts';
import { capitalize } from './format.ts';
import { firstDayOf, lastDayOf } from './period.ts';
import type { DashboardView, EarlierView } from './state.ts';

type Cell = string | number | null | undefined;

/** Text that starts like a formula would run in a spreadsheet, and the types come from the city. */
function toField(cell: Cell): string {
  if (typeof cell !== 'string') return String(cell ?? '');
  const text = /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Every figure of a view, one per row, with full precision and the filters it belongs to. */
export function toCsv(city: CityConfig, view: DashboardView): string {
  const { source, filters, unit, comparison } = view;
  const area = city.areas.find(({ value }) => value === filters.area)?.label ?? 'All';
  const type = filters.type === ALL ? 'All' : filters.type;
  const times = unit === 'month' ? 'Estimated' : 'Exact';

  const statsCells = (stats: Stats): Cell[] => [
    stats.total,
    stats.closed,
    stats.median_hours,
    stats.p90_hours,
    stats.week_eligible,
    stats.week_closed,
    times,
  ];
  /** Only the number of requests is known. */
  const countCells = (count: number): Cell[] => [count, null, null, null, null, null, null];

  const toRows = (period: string, part: DashboardView | EarlierView): Cell[][] => {
    const { start, end, stats, types, areas, withoutArea, timeline } = part;
    const row = (figures: string, from: string, to: string, ...cells: Cell[]) => [
      city.name,
      source === 'live' ? 'Live data' : 'Saved snapshot',
      period,
      figures,
      from,
      to,
      ...cells,
    ];
    const byArea = `By ${city.areaLabel}`;
    return [
      row('Total', start, end, area, type, ...statsCells(stats)),
      ...types.map((entry) =>
        row('By complaint type', start, end, area, entry.complaint_type, ...statsCells(entry)),
      ),
      ...areas.map((entry) => row(byArea, start, end, entry.label, type, ...statsCells(entry))),
      ...(withoutArea > 0
        ? [row(byArea, start, end, 'Not recorded', type, ...countCells(withoutArea))]
        : []),
      ...timeline.map(({ when, count }) => {
        const [from, to] = unit === 'month' ? [firstDayOf(when), lastDayOf(when)] : [when, when];
        return row(`By ${unit}`, from, to, area, type, ...countCells(count));
      }),
    ];
  };

  const columns = [
    'City',
    'Source',
    'Period',
    'Figures',
    'From',
    'To',
    capitalize(city.areaLabel),
    'Complaint type',
    'Requests',
    'Closed',
    'Median hours to close',
    '9 in 10 closed within (hours)',
    'At least 7 days old',
    'Closed within 7 days',
    'Times are',
  ];
  const rows = [
    columns,
    ...toRows('Current', view),
    ...(comparison ? toRows('Earlier', comparison) : []),
  ];
  // Excel needs the marker at the start to read accents.
  return `\uFEFF${rows.map((cells) => `${cells.map(toField).join(',')}\r\n`).join('')}`;
}

export const csvFileName = (city: CityConfig, { start, end }: DashboardView) =>
  `311-${city.slug}-${start}-to-${end}.csv`;
