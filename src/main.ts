import './styles.css';
import { ALL, type Stats } from './aggregate.ts';
import { loadLiveView } from './api.ts';
import { createBarChart, createLineChart, setUpCharts } from './charts.ts';
import { cities, dataPath, settings, type SocrataCity } from './config.ts';
import {
  capitalize,
  formatChange,
  formatCount,
  formatDay,
  formatDayRange,
  formatDuration,
  formatHours,
  formatPercent,
  formatPointChange,
  formatRequests,
  formatMonth,
  formatShortChange,
  formatShortDay,
  formatShortMonth,
  toShare,
} from './format.ts';
import { createMap } from './map.ts';
import { comparedRange, daysIn, type CityIndex, type Period } from './period.ts';
import {
  dataAgeNotice,
  summarizeFilters,
  readFilters,
  setUpFilters,
  viewFromPeriod,
  type DashboardView,
  type Filters,
} from './state.ts';
import { renderTable, type TableRow } from './tables.ts';

function byId<Type extends HTMLElement>(id: string, type: new () => Type): Type {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`index.html has no matching element "${id}"`);
  return element;
}

/** Each city has its own page, which vite.config.ts builds from index.html. */
const city = (() => {
  const { city: slug } = document.documentElement.dataset;
  const found = cities.find((candidate) => candidate.slug === slug);
  if (!found) throw new Error(`Unknown city "${slug}"`);
  return found;
})();

const setText = (id: string, text: string) => {
  byId(id, HTMLElement).textContent = text;
};

const setMeter = (id: string, share: number | null) => {
  byId(id, HTMLElement).style.setProperty('--share', `${(share ?? 0) * 100}%`);
};

const seeTable = 'The same figures are in the table below.';

/** The share closed within 7 days, of the requests that are old enough to tell. */
const weekShare = ({ week_closed = 0, week_eligible = 0 }: Stats) =>
  toShare(week_closed, week_eligible);
const formatWeekShare = ({ week_closed = 0, week_eligible = 0 }: Stats) =>
  formatPercent(week_closed, week_eligible);

function renderOverview({ source, stats, start, end, unit, comparison }: DashboardView): void {
  setText('kpi-total', formatCount(stats.total));
  setText('kpi-total-note', formatDayRange(start, end));
  setText('kpi-closed', formatPercent(stats.closed, stats.total));
  setText(
    'kpi-closed-note',
    `${formatCount(stats.closed)} closed, ${formatCount(stats.total - stats.closed)} still open`,
  );
  setText('kpi-total-change', comparison ? formatChange(stats.total, comparison.stats.total) : '');
  setText('kpi-week', formatWeekShare(stats));
  setText(
    'kpi-week-note',
    source === 'live'
      ? 'Only in the snapshot'
      : stats.week_eligible
        ? `Of ${formatRequests(stats.week_eligible)} at least 7 days old`
        : 'No requests that are at least 7 days old',
  );
  setText(
    'kpi-week-change',
    comparison ? formatPointChange(weekShare(stats), weekShare(comparison.stats)) : '',
  );
  const notCompared = comparison ? 'Not compared' : '';
  setText('kpi-closed-change', notCompared);
  setText('kpi-median-change', notCompared);
  setMeter('kpi-closed-meter', toShare(stats.closed, stats.total));
  setMeter('kpi-week-meter', weekShare(stats));
  setText('kpi-median', formatDuration(stats.median_hours));
  setText(
    'kpi-median-note',
    stats.timed === 0
      ? 'No closed requests to measure'
      : stats.p90_hours === null
        ? `Based on ${formatCount(stats.timed)} closed ${stats.timed === 1 ? 'request' : 'requests'}`
        : `${unit === 'month' ? 'Estimate. ' : ''}9 in 10 closed within ${formatDuration(stats.p90_hours)}`,
  );
}

/** Columns shared by the two comparison tables. Live data has no 90th percentile. */
const statsColumns = (source: DashboardView['source']) => [
  'Requests',
  'Median hours',
  ...(source === 'snapshot' ? ['9 in 10 within (hours)'] : []),
];
const statsCells = (source: DashboardView['source'], stats: Stats) => [
  formatCount(stats.total),
  formatHours(stats.median_hours),
  ...(source === 'snapshot' ? [formatHours(stats.p90_hours)] : []),
];

const noStats: Stats = { total: 0, closed: 0, timed: 0, median_hours: null, p90_hours: null };

/** Takes the place of the columns above when there is an earlier period, or phones would run out of width. */
const changeColumns = ['Requests', 'Earlier', 'Change'];
const changeCells = (current: number, earlier: number) => [
  formatCount(current),
  formatCount(earlier),
  formatShortChange(current, earlier),
];

/** The dates of a view, for table captions. */
const describePeriods = ({ start, end, comparison }: DashboardView) =>
  formatDayRange(start, end) +
  (comparison ? `. Earlier: ${formatDayRange(comparison.start, comparison.end)}` : '');

function createChartRenderer(): (view: DashboardView) => void {
  setUpCharts();
  const canvas = (id: string) => byId(id, HTMLCanvasElement);
  const table = (id: string) => byId(id, HTMLTableElement);
  const drawTypes = createBarChart(canvas('types-chart'), {
    format: (value) => formatCount(value ?? 0),
    describe: (value) => formatRequests(value ?? 0),
  });
  const drawAreas = createBarChart(canvas('areas-chart'), {
    format: formatHours,
    describe: formatDuration,
  });
  const drawTimeline = createLineChart(canvas('timeline-chart'), {
    format: formatCount,
    describe: formatRequests,
  });

  return (view) => {
    const { source, filters, types, areas, withoutArea, unit, timeline, start, end } = view;
    const { comparison } = view;
    const period = formatDayRange(start, end);
    const captionPeriod = describePeriods(view);
    const areaName = city.areas.find(({ value }) => value === filters.area)?.label;
    const place = areaName ?? city.name;
    const typeName = filters.type === ALL ? 'All complaint types' : filters.type;

    const [topType] = types;
    setText(
      'types-summary',
      topType && topType.total > 0
        ? `${place}: ${topType.complaint_type} is the most common, with ${formatRequests(topType.total)}.`
        : `${place}: no requests.`,
    );
    const isSelectedType = (type: string) => type === filters.type;
    drawTypes(
      types.map(({ complaint_type, total }) => ({
        label: complaint_type,
        value: total,
        selected: isSelectedType(complaint_type),
      })),
      `Bar chart of the top complaint types in ${place}, ${period}. ${seeTable}`,
    );
    renderTable(
      table('types-table'),
      `${place}, ${captionPeriod}`,
      ['Complaint type', ...(comparison ? changeColumns : statsColumns(source))],
      types.map((row, index) => ({
        cells: [
          row.complaint_type,
          ...(comparison
            ? changeCells(row.total, comparison.types[index]?.total ?? 0)
            : statsCells(source, row)),
        ],
        selected: isSelectedType(row.complaint_type),
      })),
    );

    setText(
      'areas-summary',
      withoutArea > 0
        ? `${typeName}. Leaves out ${formatRequests(withoutArea)} with no ${city.areaLabel} recorded.`
        : `${typeName}.`,
    );
    drawAreas(
      areas.map(({ value, label, median_hours }) => ({
        label,
        value: median_hours,
        selected: value === filters.area,
      })),
      `Bar chart of median hours to close by ${city.areaLabel}, ${typeName}, ${period}. ${seeTable}`,
    );
    renderTable(
      table('areas-table'),
      `${typeName}, ${captionPeriod}`,
      [
        capitalize(city.areaLabel),
        ...(comparison
          ? ['Median hours', 'Closed within 7 days', 'Earlier within 7 days']
          : statsColumns(source)),
      ],
      areas.map((row, index) => ({
        cells: [
          row.label,
          ...(comparison
            ? [
                formatHours(row.median_hours),
                formatWeekShare(row),
                formatWeekShare(comparison.areas[index] ?? noStats),
              ]
            : statsCells(source, row)),
        ],
        selected: row.value === filters.area,
      })),
    );

    const formatShort = unit === 'day' ? formatShortDay : formatShortMonth;
    const formatLong = unit === 'day' ? formatDay : formatMonth;
    setText('timeline-heading', `Requests per ${unit}`);
    setText('timeline-toggle', `: requests per ${unit}`);
    const busiest = timeline.reduce((best, entry) => (entry.count > best.count ? entry : best));
    setText(
      'timeline-summary',
      busiest.count > 0
        ? `Busiest ${unit}: ${formatShort(busiest.when)}, with ${formatRequests(busiest.count)}.`
        : 'No requests.',
    );
    const toPoints = (entries: DashboardView['timeline']) =>
      entries.map(({ when, count }) => ({
        label: formatShort(when),
        name: formatLong(when),
        value: count,
      }));
    const earlierPeriod = comparison && formatDayRange(comparison.start, comparison.end);
    drawTimeline(
      toPoints(timeline),
      toPoints(comparison?.timeline ?? []),
      `Line chart of requests per ${unit} in ${place}, ${typeName}, ${period}${earlierPeriod ? `, and as a dashed line ${earlierPeriod}` : ''}. ${seeTable}`,
    );
    const legend = byId('timeline-legend', HTMLElement);
    legend.hidden = !earlierPeriod;
    const [currentKey, earlierKey] = legend.children;
    if (currentKey) currentKey.textContent = period;
    if (earlierKey) earlierKey.textContent = earlierPeriod ?? '';
    // Two long dates in a row do not fit on phones. The caption has the years.
    const formatWhen = comparison ? formatShort : formatLong;
    renderTable(
      table('timeline-table'),
      `${place}, ${typeName}, ${captionPeriod}`,
      [
        capitalize(unit),
        'Requests',
        ...(comparison ? [`Earlier ${unit}`, 'Earlier requests'] : []),
      ],
      Array.from(
        // Months differ in length, so the earlier one can have more days.
        { length: Math.max(timeline.length, comparison?.timeline.length ?? 0) },
        (_, index) => {
          const toCells = (entry: DashboardView['timeline'][number] | undefined) =>
            entry
              ? ([formatWhen(entry.when), formatCount(entry.count)] as const)
              : (['None', '–'] as const);
          const [name, count] = toCells(timeline[index]);
          return {
            cells: [name, count, ...(comparison ? toCells(comparison.timeline[index]) : [])],
          };
        },
      ),
    );
  };
}

function createMapRenderer(): (view: DashboardView) => void {
  const drawMap = createMap(city, byId('map-canvas', HTMLElement), () =>
    setText(
      'map-note',
      'Some of the background map could not be loaded. The points are still shown.',
    ),
  );

  return (view) => {
    const { filters, stats, areas, withoutArea, points, comparison } = view;
    drawMap(view);
    setText(
      'map-summary',
      points.length === 0
        ? 'The map sample has no requests for these filters. The table still counts all of them.'
        : `The map shows a sample of ${formatCount(points.length)} out of ${formatRequests(stats.total)}. The table counts all of them.`,
    );

    const total = areas.reduce((sum, area) => sum + area.total, withoutArea);
    const toRow = (
      name: string,
      count: number,
      earlier: number | undefined,
      selected = false,
    ): TableRow => ({
      cells: [
        name,
        ...(earlier === undefined
          ? [formatCount(count), formatPercent(count, total)]
          : changeCells(count, earlier)),
      ],
      selected,
    });
    renderTable(
      byId('map-table', HTMLTableElement),
      `${filters.type === ALL ? 'All complaint types' : filters.type}, ${describePeriods(view)}`,
      [capitalize(city.areaLabel), ...(comparison ? changeColumns : ['Requests', 'Share'])],
      [
        ...areas.map(({ value, label, total: count }, index) =>
          toRow(label, count, comparison?.areas[index]?.total, value === filters.area),
        ),
        ...(withoutArea > 0 || comparison?.withoutArea
          ? [toRow('Not recorded', withoutArea, comparison?.withoutArea)]
          : []),
      ],
    );
  };
}

function describe(
  { source, filters, stats, start, end, comparison }: DashboardView,
  firstMonth: string,
): string {
  const area = city.areas.find(({ value }) => value === filters.area)?.label;
  const parts = [
    filters.type === ALL ? 'all complaint types' : filters.type,
    area ?? city.name,
    formatDayRange(start, end),
  ];
  const origin = source === 'live' ? 'live data' : 'saved snapshot';
  const compared = comparison
    ? ` Compared with ${formatDayRange(comparison.start, comparison.end)}.`
    : filters.compare === 'none'
      ? ''
      : ` There is nothing to compare with, because the saved history starts in ${formatMonth(firstMonth)}.`;
  return `Showing ${formatRequests(stats.total)} from the ${origin}: ${parts.join(', ')}.${compared}`;
}

/** On phones the filters open and close. Everywhere, the page has to know how high their bar is. */
function setUpFilterBar(): void {
  const bar = byId('filters', HTMLElement);
  const toggle = byId('filter-toggle', HTMLButtonElement);
  const setOpen = (isOpen: boolean) => {
    toggle.ariaExpanded = String(isOpen);
  };
  toggle.addEventListener('click', () => setOpen(toggle.ariaExpanded !== 'true'));
  byId('filter-panel', HTMLElement).addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || toggle.ariaExpanded !== 'true') return;
    setOpen(false);
    toggle.focus();
  });
  new ResizeObserver(() =>
    document.documentElement.style.setProperty('--filter-bar', `${bar.offsetHeight}px`),
  ).observe(bar);
}

async function loadData<Content>(name: string, signal?: AbortSignal): Promise<Content> {
  const url = `${import.meta.env.BASE_URL}${dataPath(city, name)}`;
  const response = await fetch(url, signal ? { signal } : {});
  if (!response.ok) throw new Error(`${url} answered with status ${response.status}`);
  return (await response.json()) as Content;
}

async function start(): Promise<void> {
  const filterForm = byId('filter-form', HTMLFormElement);
  const sourceForm = byId('source-form', HTMLFormElement);
  const liveChoice = byId('source-live', HTMLInputElement);
  const progress = byId('progress', HTMLProgressElement);
  const main = byId('main', HTMLElement);
  setUpFilterBar();
  const index = await loadData<CityIndex>('index');

  setUpFilters(city, filterForm, index);
  const asOf = byId('data-as-of', HTMLTimeElement);
  const ageNotice = dataAgeNotice(index, new Date().toISOString().slice(0, 10)) ?? '';
  const renderCharts = createChartRenderer();
  const renderMap = createMapRenderer();
  /** Null until the first figures are on the page. Their files are loaded, so showing them again works. */
  let shownFilters: Filters | null = null;
  const show = (view: DashboardView) => {
    shownFilters = view.filters;
    const isLive = view.source === 'live';
    asOf.dateTime = isLive ? view.end : index.data_end;
    asOf.textContent = formatDay(asOf.dateTime);
    setText('data-age', isLive ? '' : ageNotice);
    // The figures are there, so the grey shapes can go. Charts and map measure their boxes after that.
    delete main.dataset.loading;
    setText('filter-summary', `: ${summarizeFilters(filterForm)}`);
    renderOverview(view);
    renderCharts(view);
    renderMap(view);
    setText('status', describe(view, index.months[0] ?? ''));
  };

  const periods = new Map<string, Period>();
  /** Live answers already received, by filters. Choosing "Live data" again empties it. */
  const liveViews = new Map<string, DashboardView>();
  let request = new AbortController();

  const showLive = async (liveCity: SocrataCity, days: number, snapshotView: DashboardView) => {
    const { filters, stats } = snapshotView;
    const key = JSON.stringify(filters);
    const { signal } = request;
    let view = liveViews.get(key);
    if (!view) {
      progress.hidden = false;
      setText(
        'status',
        'Loading live data. This can take up to a minute. Until then, the figures below stay as they were.',
      );
      view = await loadLiveView(liveCity, filters, {
        days,
        // The snapshot tells roughly how many requests to expect. Aim a little below the limit.
        sampleStep: Math.max(1, Math.ceil((stats.total * 1.1) / settings.mapSampleSize)),
        notBefore: index.data_updated_at ? Date.parse(index.data_updated_at) : 0,
        signal,
      });
      signal.throwIfAborted();
      liveViews.set(key, view);
    }
    show(view);
  };

  const renderPeriod = (period: Period, earlier: Period | null, filters: Filters) => {
    const { signal } = request;
    const snapshotView = viewFromPeriod(city, period, filters, earlier);
    const days = daysIn(filters.range);
    const wantsLive = new FormData(sourceForm).get('source') === 'live';
    if (city.kind !== 'socrata' || days === null || !wantsLive) {
      show(snapshotView);
      return;
    }
    showLive(city, days, snapshotView)
      .catch((error: unknown) => {
        if (signal.aborted) return;
        console.error(error);
        sourceForm.reset();
        show(snapshotView);
        setText(
          'error',
          'Live data could not be loaded, so this is the saved snapshot. Choose “Live data” to try again.',
        );
      })
      .finally(() => {
        if (!signal.aborted) progress.hidden = true;
      });
  };

  const render = () => {
    // Whatever is still loading belongs to an earlier choice.
    request.abort();
    request = new AbortController();
    const { signal } = request;
    progress.hidden = true;
    setText('error', '');

    const filters = readFilters(filterForm);
    liveChoice.disabled = daysIn(filters.range) === null || filters.compare !== 'none';
    if (liveChoice.disabled) sourceForm.reset();

    const earlierRange = comparedRange(filters.range, filters.compare, index.months);
    const names = [filters.range, ...(earlierRange ? [earlierRange] : [])];
    /** Returns false when a file is still missing. */
    const renderSaved = () => {
      const [period, earlier = null] = names.map((name) => periods.get(name));
      if (!period || (earlierRange && !earlier)) return false;
      renderPeriod(period, earlier, filters);
      return true;
    };
    if (renderSaved()) return;

    setText('status', 'Loading the figures for this date range…');
    const load = async (name: string) => {
      if (!periods.has(name)) periods.set(name, await loadData<Period>(name, signal));
    };
    Promise.all(names.map(load))
      .then(() => {
        if (!signal.aborted) renderSaved();
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        console.error(error);
        // Keep the form in step with the figures that are still on the page.
        const isFirst = !shownFilters;
        if (shownFilters) {
          for (const [name, value] of Object.entries(shownFilters)) {
            (filterForm.elements.namedItem(name) as HTMLSelectElement).value = value as string;
          }
          render();
        } else {
          delete main.dataset.loading;
          setText('status', '');
        }
        setText(
          'error',
          isFirst
            ? 'The data could not be loaded. Reload the page to try again.'
            : 'Those figures could not be loaded, so the filters are back where they were. Choose again to retry.',
        );
      });
  };

  filterForm.addEventListener('change', render);
  // The event fires before the fields return to their defaults, so wait for that to happen.
  filterForm.addEventListener('reset', () => setTimeout(render));
  filterForm.addEventListener('submit', (event) => event.preventDefault());
  sourceForm.addEventListener('change', () => {
    liveViews.clear();
    render();
  });
  render();
}

start().catch((error: unknown) => {
  console.error(error);
  delete byId('main', HTMLElement).dataset.loading;
  setText('status', '');
  setText('error', 'The data could not be loaded. Reload the page to try again.');
});
