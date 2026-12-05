import './styles.css';
import { ALL, type Stats } from './aggregate.ts';
import { loadLiveView } from './api.ts';
import {
  createBarChart,
  createLineChart,
  setUpCharts,
  updateChartColors,
  type Bar,
} from './charts.ts';
import { cities, dataPath, settings, type SocrataCity } from './config.ts';
import { csvFileName, toCsv } from './csv.ts';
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
  activeFilters,
  dataAgeNotice,
  readChoices,
  readFilters,
  setChoices,
  setUpFilters,
  summarizeFilters,
  summarizeView,
  toQuery,
  viewFromPeriod,
  type AreaMeasure,
  type AreaStats,
  type Choices,
  type DashboardView,
  type Filters,
} from './state.ts';
import { renderTable, type TableRow } from './tables.ts';
import { setUpTheme } from './theme.ts';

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

const brokenLink =
  'Part of this link does not exist here or is too old, so those filters are on their usual setting.';

const seeTable = 'The same figures are in the table below.';

/** The share closed within 7 days, of the requests that are old enough to tell. */
const weekShare = ({ week_closed = 0, week_eligible = 0 }: Stats) =>
  toShare(week_closed, week_eligible);
const formatWeekShare = ({ week_closed = 0, week_eligible = 0 }: Stats) =>
  formatPercent(week_closed, week_eligible);

const noWeekShare = (source: DashboardView['source']) =>
  source === 'live' ? 'Only in the snapshot' : 'No requests that are at least 7 days old';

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
    stats.week_eligible
      ? `Of ${formatCount(stats.week_eligible)} at least 7 days old`
      : noWeekShare(source),
  );
  setText(
    'kpi-week-change',
    comparison ? formatPointChange(weekShare(stats), weekShare(comparison.stats)) : '',
  );
  const notCompared = comparison ? 'Not compared' : '';
  setText('kpi-closed-change', notCompared);
  setText('kpi-median-change', notCompared);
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

function createChartRenderer(onSelect: (bar: Bar) => void): (view: DashboardView) => void {
  const canvas = (id: string) => byId(id, HTMLCanvasElement);
  const table = (id: string) => byId(id, HTMLTableElement);
  const drawTypes = createBarChart(canvas('types-chart'), onSelect);
  const drawTimeline = createLineChart(canvas('timeline-chart'), {
    format: formatCount,
    describe: formatRequests,
  });

  return (view) => {
    const { source, filters, types, unit, timeline, start, end } = view;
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
        id: complaint_type,
        label: complaint_type,
        value: total,
        text: formatCount(total),
        detail: formatRequests(total),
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

/** One way to compare the areas: its title, its bars and the columns of its table. */
interface AreaChart {
  title: string;
  bar: (stats: Stats) => Pick<Bar, 'value' | 'text' | 'detail'>;
  columns: string[];
  cells: (stats: Stats, earlier: Stats | null) => string[];
  /** Whether the table has figures of the earlier period. */
  isCompared: boolean;
}

function describeAreaChart(measure: AreaMeasure, view: DashboardView): AreaChart {
  const { source, areas, withoutArea, comparison } = view;
  switch (measure) {
    case 'requests': {
      const total = areas.reduce((sum, area) => sum + area.total, withoutArea);
      return {
        title: 'Number of requests',
        bar: (stats) => ({
          value: stats.total,
          text: formatCount(stats.total),
          detail: formatRequests(stats.total),
        }),
        columns: comparison ? changeColumns : ['Requests', 'Share'],
        cells: (stats, earlier) =>
          earlier
            ? changeCells(stats.total, earlier.total)
            : [formatCount(stats.total), formatPercent(stats.total, total)],
        isCompared: true,
      };
    }
    case 'median':
      return {
        title: 'Median hours to close',
        bar: ({ median_hours }) => ({
          value: median_hours,
          text: formatHours(median_hours),
          detail: formatDuration(median_hours),
        }),
        columns: statsColumns(source),
        cells: (stats) => statsCells(source, stats),
        isCompared: false,
      };
    case 'week':
      return {
        title: 'Share closed within 7 days',
        bar: (stats) => ({
          value: weekShare(stats),
          text: formatWeekShare(stats),
          detail: stats.week_eligible
            ? `${formatWeekShare(stats)} of ${formatRequests(stats.week_eligible)} at least 7 days old`
            : noWeekShare(source),
        }),
        columns: comparison
          ? ['Within 7 days', 'Earlier']
          : ['At least 7 days old', 'Within 7 days'],
        cells: (stats, earlier) =>
          earlier
            ? [formatWeekShare(stats), formatWeekShare(earlier)]
            : [formatCount(stats.week_eligible ?? 0), formatWeekShare(stats)],
        isCompared: true,
      };
  }
}

function createAreaRenderer(
  onSelect: (bar: Bar) => void,
): (view: DashboardView, measure: AreaMeasure) => void {
  const draw = createBarChart(byId('areas-chart', HTMLCanvasElement), onSelect);

  return (view, measure) => {
    const { source, filters, stats, areas, withoutArea, start, end, comparison } = view;
    const { title, bar, columns, cells, isCompared } = describeAreaChart(measure, view);
    const period = formatDayRange(start, end);
    const typeName = filters.type === ALL ? 'All complaint types' : filters.type;
    const isSelected = ({ value }: AreaStats) => value === filters.area;

    setText('areas-heading', `${title}, by ${city.areaLabel}`);
    setText('areas-toggle', `: ${title.toLowerCase()} by ${city.areaLabel}`);
    const notes = [
      typeName,
      ...(measure === 'week' && !stats.week_eligible ? [noWeekShare(source)] : []),
      ...(withoutArea > 0
        ? [`Leaves out ${formatRequests(withoutArea)} with no ${city.areaLabel} recorded`]
        : []),
    ];
    setText('areas-summary', notes.map((note) => `${note}.`).join(' '));
    draw(
      areas.map((area) => ({
        id: area.value,
        label: area.label,
        ...bar(area),
        selected: isSelected(area),
      })),
      `Bar chart of ${title.toLowerCase()} by ${city.areaLabel}, ${typeName}, ${period}. ${seeTable}`,
    );
    renderTable(
      byId('areas-table', HTMLTableElement),
      `${typeName}, ${isCompared ? describePeriods(view) : period}`,
      [capitalize(city.areaLabel), ...columns],
      areas.map((area, index) => ({
        cells: [area.label, ...cells(area, comparison && (comparison.areas[index] ?? noStats))],
        selected: isSelected(area),
      })),
    );
  };
}

function createMapRenderer(): (view: DashboardView) => void {
  const { show, resize } = createMap(city, byId('map-canvas', HTMLElement), () =>
    setText(
      'map-note',
      'Some of the background map could not be loaded. The points are still shown.',
    ),
  );

  const card = byId('map-card', HTMLElement);
  byId('map-size', HTMLButtonElement).addEventListener('click', () => {
    resize(() => {
      const isExpanded = card.classList.toggle('expanded');
      setText('map-size-label', isExpanded ? 'Make map smaller' : 'Expand map');
      card.scrollIntoView({ block: 'nearest' });
    });
  });

  return (view) => {
    const { filters, stats, areas, withoutArea, points, comparison } = view;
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
    // Last, because the map is as high as the table next to it.
    show(view);
  };
}

/** Where the figures come from and what they cover. */
function describe(
  { source, filters, start, end, comparison }: DashboardView,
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
  return `Figures from the ${origin}: ${parts.join(', ')}.${compared}`;
}

/** Shows the active filters as buttons that remove them. */
function renderTags(form: HTMLFormElement, onRemove: (choices: Partial<Choices>) => void): void {
  const list = byId('active-filters', HTMLUListElement);
  const focused = [...list.querySelectorAll('button')].findIndex(
    (button) => button === document.activeElement,
  );
  list.replaceChildren(
    ...activeFilters(form).map(({ name, label, text, initialValue }) => {
      const before = document.createElement('span');
      before.className = 'visually-hidden';
      before.textContent = 'Remove ';
      const cross = document.createElement('span');
      cross.className = 'cross';
      cross.ariaHidden = 'true';
      cross.textContent = '×';
      const button = document.createElement('button');
      button.type = 'button';
      button.append(before, `${label}: ${text} `, cross);
      button.addEventListener('click', () => onRemove({ [name]: initialValue }));
      const item = document.createElement('li');
      item.append(button);
      return item;
    }),
  );
  list.hidden = list.childElementCount === 0;
  // The button with the focus is gone. Go on with its neighbour, or with the new figures.
  if (focused === -1) return;
  const buttons = list.querySelectorAll('button');
  (buttons[Math.min(focused, buttons.length - 1)] ?? byId('status', HTMLElement)).focus();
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

/** Saves the figures of a view as a file that spreadsheets open. */
function download(view: DashboardView): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([toCsv(city, view)], { type: 'text/csv' }));
  link.download = csvFileName(city, view);
  link.click();
  // Safari reads the address a moment after the click.
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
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
  const downloadButton = byId('download', HTMLButtonElement);
  setUpFilterBar();
  const index = await loadData<CityIndex>('index');

  setUpFilters(city, filterForm, index);
  const initialChoices = readChoices(filterForm);
  /** Takes over the choices in the address. Returns false when some of them do not exist. */
  const readAddress = () => {
    const query = new URLSearchParams(location.search);
    const wanted = Object.keys(initialChoices).flatMap((name) => {
      const value = query.get(name);
      return value === null ? [] : [[name, value]];
    });
    setChoices(filterForm, initialChoices);
    return setChoices(filterForm, Object.fromEntries(wanted) as Partial<Choices>);
  };
  /** The query that belongs to the figures on the page. */
  let shownQuery = location.search;
  const updateAddress = (filters: Filters) => {
    const { measure } = readChoices(filterForm);
    const query = toQuery({ ...filters, measure }, initialChoices);
    // Replaces the entry instead of adding one, so that "back" still leaves the page.
    if (query !== location.search) history.replaceState(null, '', location.pathname + query);
    shownQuery = location.search;
  };
  const choose = (choices: Partial<Choices>) => {
    setChoices(filterForm, choices);
    render();
  };
  const toggle = (name: 'type' | 'area') => (bar: Bar) =>
    choose({ [name]: bar.selected ? ALL : bar.id });

  const asOf = byId('data-as-of', HTMLTimeElement);
  const ageNotice = dataAgeNotice(index, new Date().toISOString().slice(0, 10)) ?? '';
  setUpCharts();
  const renderCharts = createChartRenderer(toggle('type'));
  const renderAreas = createAreaRenderer(toggle('area'));
  const renderMap = createMapRenderer();
  /** Null until the first figures are on the page. Their files are loaded, so showing them again works. */
  let shownView: DashboardView | null = null;
  const show = (view: DashboardView) => {
    shownView = view;
    downloadButton.disabled = false;
    const isLive = view.source === 'live';
    asOf.dateTime = isLive ? view.end : index.data_end;
    asOf.textContent = formatDay(asOf.dateTime);
    setText('data-age', isLive ? '' : ageNotice);
    // The figures are there, so the grey shapes can go. Charts and map measure their boxes after that.
    delete main.dataset.loading;
    setText('filter-summary', `: ${summarizeFilters(filterForm)}`);
    renderOverview(view);
    renderCharts(view);
    renderAreas(view, readChoices(filterForm).measure);
    renderMap(view);
    setText('summary', summarizeView(city, view));
    setText('origin', describe(view, index.months[0] ?? ''));
    renderTags(filterForm, choose);
    updateAddress(view.filters);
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
        'origin',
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
      // Only a link can ask for a type that no file has. Never repeat such a text on the page.
      const isKnown =
        filters.type === ALL ||
        index.types.includes(filters.type) ||
        [...periods.values()].some(({ types }) => types.includes(filters.type)) ||
        shownView?.types.some(({ complaint_type }) => complaint_type === filters.type);
      if (!isKnown) {
        filterForm.querySelector(`#filter-type option:checked`)?.remove();
        choose({ type: ALL });
        setText('error', brokenLink);
        return true;
      }
      renderPeriod(period, earlier, filters);
      return true;
    };
    if (renderSaved()) return;

    setText('origin', 'Loading the figures for this date range…');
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
        const isFirst = !shownView;
        if (shownView) {
          choose(shownView.filters);
        } else {
          delete main.dataset.loading;
          setText('origin', '');
        }
        setText(
          'error',
          isFirst
            ? 'The data could not be loaded. Reload the page to try again.'
            : 'Those figures could not be loaded, so the filters are back where they were. Choose again to retry.',
        );
      });
  };

  downloadButton.addEventListener('click', () => {
    if (shownView) download(shownView);
  });
  filterForm.addEventListener('change', render);
  byId('measure', HTMLElement).addEventListener('change', () => {
    if (!shownView) return;
    renderAreas(shownView, readChoices(filterForm).measure);
    updateAddress(shownView.filters);
  });
  const openAddress = () => {
    const isComplete = readAddress();
    render();
    if (!isComplete) setText('error', brokenLink);
  };
  // Links within the page add entries to the history, each with the choices of its time.
  addEventListener('popstate', () => {
    if (location.search !== shownQuery) openAddress();
  });
  // The event fires before the fields return to their defaults, so wait for that to happen.
  filterForm.addEventListener('reset', () => setTimeout(render));
  filterForm.addEventListener('submit', (event) => event.preventDefault());
  sourceForm.addEventListener('change', () => {
    liveViews.clear();
    render();
  });
  openAddress();
}

// Not part of start(), so it also works when the data cannot be loaded.
setUpTheme(byId('theme-toggle', HTMLButtonElement), updateChartColors);
start().catch((error: unknown) => {
  console.error(error);
  delete byId('main', HTMLElement).dataset.loading;
  setText('origin', '');
  setText('error', 'The data could not be loaded. Reload the page to try again.');
});
