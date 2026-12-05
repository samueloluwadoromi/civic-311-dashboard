import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type Plugin,
} from 'chart.js';
import { wrapText } from './format.ts';

Chart.register(
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
);

/** Below this chart width, names wrap earlier so that they fit beside the bars. */
const narrowChartWidth = 400;

/** The colours of the current theme, as far as they were needed. */
const colors = new Map<string, string>();
const probe = document.createElement('span');

/** Reads a colour from styles.css, so the palette lives in one place. */
function color(name: string): string {
  let value = colors.get(name);
  if (value === undefined) {
    // The variable itself holds both themes. Only a property that uses it has the resolved colour.
    probe.style.color = `var(--${name})`;
    document.body.append(probe);
    value = getComputedStyle(probe).color;
    probe.remove();
    colors.set(name, value);
  }
  return value;
}

/** Redraws the charts in the colours of the current theme. */
export function updateChartColors(): void {
  colors.clear();
  Chart.defaults.color = color('ink-muted');
  Chart.defaults.borderColor = color('border');
  Chart.defaults.set('plugins.tooltip', {
    backgroundColor: color('ink'),
    titleColor: color('surface'),
    bodyColor: color('surface'),
    footerColor: color('surface'),
  });
  for (const chart of Object.values(Chart.instances)) {
    // A running animation would end in the old colours.
    chart.stop();
    chart.update('none');
  }
}

export function setUpCharts(): void {
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Merge the duration in: replacing the whole object would drop the default easing.
  if (reduceMotion) Chart.defaults.animation = false;
  else Chart.defaults.set('animation', { duration: 300 });
  Chart.defaults.maintainAspectRatio = false;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 13;
  Chart.defaults.plugins.tooltip.displayColors = false;
  // Chart.js copies the axis defaults into each chart when it makes the chart, so colours set
  // later would never reach it. Functions look the colour up each time the axis is drawn.
  Chart.defaults.set('scale', {
    ticks: { color: () => color('ink-muted') },
    grid: { color: () => color('border') },
    border: { color: () => color('border') },
  });
  updateChartColors();
}

export interface Bar {
  /** What the bar stands for, as a value of a filter. */
  id: string;
  label: string;
  value: number | null;
  /** The short value beside the bar. */
  text: string;
  /** The full value in the tooltip. */
  detail: string;
  selected: boolean;
}

/**
 * Horizontal bars with the value printed at the end of each, so no value axis is needed.
 *
 * A click anywhere in a row, its name included, calls `onSelect`.
 */
export function createBarChart(
  canvas: HTMLCanvasElement,
  onSelect: (bar: Bar) => void,
): (bars: readonly Bar[], description: string) => void {
  let current: readonly Bar[] = [];

  const valueLabels: Plugin<'bar'> = {
    id: 'valueLabels',
    afterDatasetsDraw(chart) {
      const { ctx, scales } = chart;
      ctx.save();
      ctx.fillStyle = color('ink');
      ctx.font = `600 13px ${Chart.defaults.font.family}`;
      ctx.textBaseline = 'middle';
      chart.getDatasetMeta(0).data.forEach((element, index) => {
        const value = current[index]?.value ?? null;
        const end = value === null ? scales.x?.getPixelForValue(0) : element.x;
        ctx.fillText(current[index]?.text ?? '', (end ?? 0) + 6, element.y);
      });
      ctx.restore();
    },
  };

  const chart = new Chart<'bar', (number | null)[], string>(canvas, {
    type: 'bar',
    data: {
      labels: [],
      datasets: [
        {
          data: [],
          maxBarThickness: 24,
          borderRadius: 4,
          backgroundColor: ({ dataIndex }) => {
            const isInBackground =
              !current[dataIndex]?.selected && current.some(({ selected }) => selected);
            return color(isInBackground ? 'series-muted' : 'series');
          },
        },
      ],
    },
    options: {
      indexAxis: 'y',
      layout: { padding: { right: 64 } },
      // The whole row reacts to the pointer, so short bars are as easy to hit as long ones.
      interaction: { mode: 'index', axis: 'y', intersect: false },
      scales: {
        x: { beginAtZero: true, display: false },
        y: {
          grid: { display: false },
          ticks: {
            autoSkip: false,
            callback(_value, index) {
              const bar = current[index];
              if (!bar) return '';
              // The rows in styles.css have room for this many lines. The table has the full names.
              const [lineLength, maxLines] =
                this.chart.width < narrowChartWidth ? [15, 3] : [24, 2];
              // Chart.js draws each array item on its own line.
              return wrapText(bar.selected ? `▸ ${bar.label}` : bar.label, lineLength, maxLines);
            },
            color: () => color('ink'),
            font: (context) => ({ weight: current[context.index]?.selected ? 'bold' : 'normal' }),
          },
        },
      },
      plugins: {
        tooltip: {
          callbacks: {
            label: (item) => current[item.dataIndex]?.detail ?? '',
            footer: ([item]) =>
              item && current[item.dataIndex]?.selected ? 'Click to show all' : 'Click to filter',
          },
        },
      },
    },
    plugins: [valueLabels],
  });

  // Chart.js has an option for clicks, but that leaves out the names beside the bars.
  canvas.addEventListener('click', ({ offsetY }) => {
    const { chartArea, scales } = chart;
    if (offsetY < chartArea.top || offsetY > chartArea.bottom) return;
    const bar = current[scales.y?.getValueForPixel(offsetY) ?? -1];
    if (bar) onSelect(bar);
  });

  return (bars, description) => {
    current = bars;
    chart.data.labels = bars.map(({ label }) => label);
    const [dataset] = chart.data.datasets;
    if (dataset) dataset.data = bars.map(({ value }) => value);
    canvas.ariaLabel = description;
    // styles.css turns the number of bars into a height.
    canvas.parentElement?.style.setProperty('--bars', String(bars.length));
    chart.resize();
    chart.update();
  };
}

/** Vertical line under the pointer, so readers aim at a day and not at the line itself. */
const crosshair: Plugin<'line'> = {
  id: 'crosshair',
  beforeDatasetsDraw({ ctx, chartArea, tooltip }) {
    const point = tooltip?.getActiveElements()[0]?.element;
    if (!point) return;
    ctx.save();
    ctx.strokeStyle = color('ink-muted');
    ctx.beginPath();
    ctx.moveTo(point.x, chartArea.top);
    ctx.lineTo(point.x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

export interface Point {
  /** Short, for the axis. */
  label: string;
  /** Complete, for the tooltip. */
  name: string;
  value: number;
}

const lineStyle = {
  borderWidth: 2,
  borderJoinStyle: 'round',
  pointRadius: 0,
  pointHoverRadius: 5,
  pointHoverBorderWidth: 2,
} as const;

/** A line, and optionally a dashed one behind it for an earlier period. */
export function createLineChart(
  canvas: HTMLCanvasElement,
  { format, describe }: Record<'format' | 'describe', (value: number) => string>,
): (points: readonly Point[], earlier: readonly Point[], description: string) => void {
  let lines: (readonly Point[])[] = [];
  const chart = new Chart<'line', number[], string>(canvas, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          ...lineStyle,
          data: [],
          borderColor: () => color('series'),
          backgroundColor: () => color('series'),
          pointHoverBackgroundColor: () => color('series'),
          pointHoverBorderColor: () => color('surface'),
        },
        {
          ...lineStyle,
          data: [],
          borderColor: () => color('series-muted'),
          backgroundColor: () => color('series-muted'),
          pointHoverBackgroundColor: () => color('series-muted'),
          pointHoverBorderColor: () => color('surface'),
          borderDash: [6, 4],
          order: 1, // Behind the first one.
        },
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: {
          grid: { display: false },
          ticks: { maxRotation: 0, autoSkipPadding: 16 },
        },
        y: {
          beginAtZero: true,
          border: { display: false },
          grid: { color: () => color('grid') },
          ticks: { precision: 0, maxTicksLimit: 5, callback: (value) => format(Number(value)) },
        },
      },
      plugins: {
        tooltip: {
          callbacks: {
            title: () => '',
            label: ({ datasetIndex, dataIndex }) => {
              const point = lines[datasetIndex]?.[dataIndex];
              return point ? `${point.name}: ${describe(point.value)}` : '';
            },
          },
        },
      },
    },
    plugins: [crosshair],
  });

  return (points, earlier, description) => {
    lines = [points, earlier];
    // A longer earlier month goes on after the last label.
    const length = Math.max(points.length, earlier.length);
    chart.data.labels = Array.from({ length }, (_, index) => points[index]?.label ?? '');
    chart.data.datasets.forEach((dataset, index) => {
      dataset.data = (lines[index] ?? []).map(({ value }) => value);
    });
    canvas.ariaLabel = description;
    chart.update();
  };
}
