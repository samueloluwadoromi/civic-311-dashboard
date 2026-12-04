export interface TableRow {
  /** The first cell names the row. */
  cells: readonly [string, ...string[]];
  selected?: boolean;
}

function cell(tag: 'th' | 'td', text: string, scope?: 'row' | 'col'): HTMLTableCellElement {
  const element = document.createElement(tag);
  // Names such as "Construction/Plumbing" may break after the slash, or they widen the page on phones.
  for (const part of text.split(/(?<=\/)/)) element.append(part, document.createElement('wbr'));
  element.lastChild?.remove();
  if (scope) element.scope = scope;
  return element;
}

/** Replaces the contents of a table. Text goes in as text, never as HTML. */
export function renderTable(
  table: HTMLTableElement,
  caption: string,
  columns: readonly string[],
  rows: readonly TableRow[],
): void {
  table.replaceChildren();
  table.createCaption().textContent = caption;
  table
    .createTHead()
    .insertRow()
    .append(...columns.map((name) => cell('th', name, 'col')));
  const body = table.createTBody();
  for (const { cells, selected } of rows) {
    const [name, ...values] = cells;
    const row = body.insertRow();
    row.classList.toggle('selected', selected ?? false);
    row.append(
      cell('th', selected ? `${name} (selected)` : name, 'row'),
      ...values.map((value) => cell('td', value)),
    );
  }
}
