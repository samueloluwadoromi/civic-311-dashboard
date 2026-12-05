const locale = 'en-US';
const integer = new Intl.NumberFormat(locale);
const oneDecimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const fixedDecimal = new Intl.NumberFormat(locale, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const percent = new Intl.NumberFormat(locale, {
  style: 'percent',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const signedPercent = new Intl.NumberFormat(locale, {
  style: 'percent',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
});
const signedDecimal = new Intl.NumberFormat(locale, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
});
// Days are calendar dates without a time zone, so format them in the zone they are parsed in.
const shortDay = new Intl.DateTimeFormat(locale, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const longDay = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });

const monthName = new Intl.DateTimeFormat(locale, {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const shortMonth = new Intl.DateTimeFormat(locale, {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const notAvailable = 'No data';

export const formatCount = (value: number) => integer.format(value);
export const formatRequests = (count: number) =>
  `${formatCount(count)} ${count === 1 ? 'request' : 'requests'}`;
export const formatHours = (hours: number | null) =>
  hours === null ? notAvailable : fixedDecimal.format(hours);
export const formatPercent = (part: number, whole: number) =>
  whole === 0 ? notAvailable : percent.format(part / whole);
/** Null when there is nothing to take a share of. */
export const toShare = (part: number, whole: number) => (whole === 0 ? null : part / whole);

const fromEarlier = (change: string, isUp: boolean, earlier: string) =>
  `${change}, ${isUp ? 'up' : 'down'} from ${earlier}`;

/** How a count differs from an earlier one, for a table cell. */
export function formatShortChange(current: number, earlier: number): string {
  if (earlier === 0) return current === 0 ? signedPercent.format(0) : 'New';
  return signedPercent.format(current / earlier - 1);
}

/** The same as a sentence that stands on its own. */
export function formatChange(current: number, earlier: number): string {
  const from = formatCount(earlier);
  if (current === earlier) return `No change from ${from}`;
  if (earlier === 0) return `Up from ${from}`;
  const change = formatShortChange(current, earlier);
  if (change === signedPercent.format(0)) return `About the same as ${from}`;
  return fromEarlier(change, current > earlier, from);
}

/** The same for the middle of a sentence that ends with the name of the earlier period. */
export function formatComparison(current: number, earlier: number): string {
  if (current === earlier) return 'as many as in';
  if (earlier === 0) return 'compared with none in';
  const change = percent.format(Math.abs(current / earlier - 1));
  if (change === percent.format(0)) return 'about as many as in';
  return `${change} ${current > earlier ? 'more' : 'fewer'} than in`;
}

/** How a share differs from an earlier one. Empty when either is unknown. */
export function formatPointChange(current: number | null, earlier: number | null): string {
  if (current === null || earlier === null) return '';
  const from = percent.format(earlier);
  // Subtracts the rounded shares, so that the three numbers on the page add up.
  const difference = (Math.round(current * 1000) - Math.round(earlier * 1000)) / 10;
  if (difference === 0) return `No change from ${from}`;
  return fromEarlier(`${signedDecimal.format(difference)} points`, difference > 0, from);
}

export const formatShortDay = (day: string) => shortDay.format(new Date(day));
export const formatDay = (day: string) => longDay.format(new Date(day));
/** Takes a month as YYYY-MM. */
export const formatMonth = (month: string) => monthName.format(new Date(month));
export const formatShortMonth = (month: string) => shortMonth.format(new Date(month));
export const formatDayRange = (start: string, end: string) =>
  longDay.formatRange(new Date(start), new Date(end));
export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function withUnit(value: number, unit: 'minute' | 'hour' | 'day'): string {
  const text = oneDecimal.format(value);
  return `${text} ${unit}${text === '1' ? '' : 's'}`;
}

export function formatDuration(hours: number | null): string {
  if (hours === null) return notAvailable;
  const minutes = Math.round(hours * 60);
  if (minutes < 60) return withUnit(minutes, 'minute');
  return hours < 48 ? withUnit(hours, 'hour') : withUnit(hours / 24, 'day');
}

/**
 * Breaks text into lines after spaces and slashes. A single longer word keeps its own line.
 * Text that needs more than `maxLines` ends with an ellipsis.
 */
export function wrapText(text: string, lineLength: number, maxLines = Infinity): string[] {
  const lines: string[] = [];
  for (const part of text.split(/(?<=[ /])/)) {
    const last = lines.at(-1);
    if (last !== undefined && (last + part).trimEnd().length <= lineLength) {
      lines[lines.length - 1] = last + part;
    } else {
      lines.push(part);
    }
  }
  const shown = lines.slice(0, maxLines).map((line) => line.trimEnd());
  if (lines.length > maxLines) shown.push(`${shown.pop() ?? ''}…`);
  return shown;
}
