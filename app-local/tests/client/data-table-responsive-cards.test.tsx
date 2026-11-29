import path from 'node:path';
import { readFileSync } from 'node:fs';

import { renderWithApp } from '@nocobase/app-testing/client';
import type { ColumnDef } from '@tanstack/react-table';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataTable } from '../../client/components/data-table/index.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const namespace = '@nocobase/datatable-responsive-cards-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

type Item = { id: string; status: string; amount: number };
const rows: Item[] = Array.from({ length: 12 }, (_, index) => ({
  id: `doc-${index}`,
  status: index % 2 === 0 ? 'draft' : 'paid',
  amount: 100 + index,
}));

/** Every data column keeps its own renderer: a link, a badge and formatted money. */
const columns: ColumnDef<Item>[] = [
  {
    accessorKey: 'id',
    header: 'Doc No',
    cell: ({ row }) => <a href={`/docs/${row.original.id}`}>{row.original.id}</a>,
  },
  {
    accessorKey: 'status',
    header: 'Status',
    cell: ({ row }) => (
      <span data-slot='status-badge'>{row.original.status}</span>
    ),
  },
  {
    accessorKey: 'amount',
    header: 'Amount',
    cell: ({ row }) => <span className='tabular-nums'>¥{row.original.amount}</span>,
  },
  {
    id: 'actions',
    header: () => <span className='sr-only'>Actions</span>,
    cell: ({ row }) => (
      <button aria-label={`Actions for ${row.original.id}`} type='button' />
    ),
  },
];

/** A wide viewport: only the container width is allowed to request cards here. */
function stubWideViewport(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/** jsdom has no layout; report one fixed content-box width for every observed container. */
function stubContainerWidth(width: number): void {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        this.callback(
          [{ target, contentRect: { width } } as unknown as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DataTable cards follow the container width', () => {
  it('renders every column as a card with a title entry and reachable actions', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const user = userEvent.setup();
    const onOpen = vi.fn();
    await renderWithApp(
      <DataTable<Item>
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        onRowClick={onOpen}
      />,
      { namespace, namespaces },
    );

    // Wait for the card list itself: a table on the first render must not pass.
    const list = await screen.findByRole('list');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const cards = within(list).getAllByRole('listitem');
    expect(cards).toHaveLength(10);
    const first = cards[0]!;
    // Column names and the values from the columns' own cell renderers, all on the card.
    expect(first).toHaveTextContent('Doc No');
    expect(first).toHaveTextContent('Status');
    expect(first).toHaveTextContent('Amount');
    const title = within(first).getByRole('button', { name: 'doc-0' });
    expect(title).toBeVisible();
    expect(within(first).getByText('draft')).toBeVisible();
    expect(within(first).getByText('¥100')).toBeVisible();
    // The row menu is reachable and its tap target is at least 44px.
    const menu = within(first).getByRole('button', { name: 'Actions for doc-0' });
    expect(menu).toBeVisible();
    expect(menu.closest('[data-slot="data-table-card-actions"]')).toHaveClass(
      '[&_button]:min-h-[var(--tap-target)]',
      '[&_button]:min-w-[var(--tap-target)]',
    );
    // A card with row actions is not itself an interactive container.
    const body = first.querySelector('[data-slot="data-table-card-body"]')!;
    expect(body).not.toHaveAttribute('role');
    expect(body).not.toHaveAttribute('tabindex');
    await user.click(body as HTMLElement);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('opens the record from the card title by pointer and by keyboard', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    await renderWithApp(
      <DataTable<Item>
        columns={columns}
        data={rows.slice(0, 2)}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        onRowClick={onRowClick}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    const first = within(list).getAllByRole('listitem')[0]!;
    const title = within(first).getByRole('button', { name: 'doc-0' });
    await user.click(title);
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick.mock.calls[0]![0].original.id).toBe('doc-0');

    onRowClick.mockClear();
    title.focus();
    await user.keyboard('{Enter}');
    await vi.waitFor(() => expect(onRowClick).toHaveBeenCalledTimes(1));
    onRowClick.mockClear();
    await user.keyboard(' ');
    await vi.waitFor(() => expect(onRowClick).toHaveBeenCalledTimes(1));
    expect(onRowClick.mock.calls[0]![0].original.id).toBe('doc-0');
  });

  it('keeps pagination usable in card mode', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const user = userEvent.setup();
    await renderWithApp(
      <DataTable<Item>
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    await screen.findByRole('list');
    expect(screen.getByText('Page 1 of 2')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Go to next page' }));
    // eslint-disable-next-line app-local/no-sync-query-after-action -- 查的是组件本地 state，交互后同步重渲染，不依赖异步请求
    const list = screen.getByRole('list');
    // eslint-disable-next-line app-local/no-sync-query-after-action -- 查的是组件本地 state，交互后同步重渲染，不依赖异步请求
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    // eslint-disable-next-line app-local/no-sync-query-after-action -- 查的是组件本地 state，交互后同步重渲染，不依赖异步请求
    expect(within(list).getByRole('link', { name: 'doc-10' })).toBeVisible();
  });

  it('leaves a card with no row click and no actions as pure display', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    await renderWithApp(
      <DataTable<Item>
        columns={columns.slice(0, 3)}
        data={rows.slice(0, 2)}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    const first = within(list).getAllByRole('listitem')[0]!;
    const body = first.querySelector('[data-slot="data-table-card-body"]')!;
    expect(body).not.toHaveAttribute('role');
    expect(body).not.toHaveAttribute('tabindex');
    expect(within(first).queryByRole('button')).not.toBeInTheDocument();
    // The first column keeps its own link renderer when there is no onRowClick.
    expect(within(first).getByRole('link', { name: 'doc-0' })).toBeVisible();
  });

  it('shows the shared empty state as feedback, not a table, in a narrow container', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    await renderWithApp(
      <DataTable<Item>
        columns={columns}
        data={[]}
        listState='empty'
        renderCard={undefined}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    await screen.findByText('No data yet');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('keeps the table unchanged in a wide container', async () => {
    stubWideViewport();
    stubContainerWidth(1200);
    await renderWithApp(
      <DataTable<Item>
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(4);
    expect(within(table).getAllByRole('row')).toHaveLength(11);
    expect(within(table).getByText('doc-0')).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('keeps the empty state inside the table in a wide container', async () => {
    stubWideViewport();
    stubContainerWidth(1200);
    await renderWithApp(
      <DataTable<Item>
        columns={columns}
        data={[]}
        listState='empty'
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const table = await screen.findByRole('table');
    expect(within(table).getByText('No data yet')).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });
});

/** Mirrors the ten columns of the MES operations list: plain, nested and button headers, custom cells. */
type OpRow = {
  readonly code: string;
  readonly name: string;
  readonly sortOrder: number;
  readonly equipmentRequired: boolean;
  readonly handoverConfirm: boolean;
  readonly inspectionFree: boolean;
  readonly autoComplete: boolean;
  readonly currentReportLimit: string;
  readonly previousReportLimit: string;
  readonly active: boolean;
};
const opRow: OpRow = {
  code: 'OP-01',
  name: 'Sample operation',
  sortOrder: 2,
  equipmentRequired: true,
  handoverConfirm: false,
  inspectionFree: true,
  autoComplete: false,
  currentReportLimit: '3',
  previousReportLimit: '2',
  active: true,
};
const opLabels = {
  code: 'Code',
  name: 'Name',
  sortOrder: 'Sort order',
  equipmentRequired: 'Equipment required',
  handoverConfirm: 'Handover confirmation',
  inspectionFree: 'Inspection free',
  autoComplete: 'Auto complete',
  currentReportLimit: 'Current report limit',
  previousReportLimit: 'Previous report limit',
  active: 'Status',
} as const;
const opColumns: ColumnDef<OpRow>[] = [
  {
    id: 'code',
    header: opLabels.code,
    cell: ({ row }) => <span>{row.original.code}</span>,
  },
  {
    id: 'name',
    // The operations page's headers are localized strings; a nested element has the same text.
    header: () => <span className='block text-right'>{opLabels.name}</span>,
    cell: ({ row }) => <a href='/mes/operations/op1/edit'>{row.original.name}</a>,
  },
  {
    id: 'sortOrder',
    // A header component hides its label inside a button; the card must still read it.
    header: () => (
      <button type='button'>
        <span>{opLabels.sortOrder}</span>
      </button>
    ),
    cell: ({ row }) => <span>{row.original.sortOrder}</span>,
  },
  ...(['equipmentRequired', 'handoverConfirm', 'inspectionFree', 'autoComplete'] as const).map(
    (key) => ({
      id: key,
      header: opLabels[key],
      cell: ({ row }: { row: { original: OpRow } }) => (
        <span>{row.original[key] ? 'Yes' : 'No'}</span>
      ),
    }),
  ),
  ...(['currentReportLimit', 'previousReportLimit'] as const).map((key) => ({
    id: key,
    header: opLabels[key],
    cell: ({ row }: { row: { original: OpRow } }) => (
      <span>{row.original[key]}</span>
    ),
  })),
  {
    id: 'active',
    header: opLabels.active,
    cell: ({ row }) => <span>{row.original.active ? 'Active' : 'Inactive'}</span>,
  },
];

describe('card columns match the table headers', () => {
  it('renders every operations-like column with its name and cell value on a card', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const view = await renderWithApp(
      <DataTable<OpRow>
        columns={opColumns}
        data={[opRow]}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const card = (await screen.findByRole('list')).querySelector('li')!;
    const labels = Array.from(
      card.querySelectorAll('[data-slot="data-table-card-label"]'),
    ).map((element) => element.textContent);
    expect(labels).toEqual(Object.values(opLabels));
    for (const value of [
      'OP-01',
      'Sample operation',
      '2',
      'Yes',
      'No',
      '3',
      'Active',
    ])
      expect(card).toHaveTextContent(value);
    expect(card).not.toHaveTextContent('equipmentRequired');

    view.unmount();
    stubContainerWidth(1200);
    await renderWithApp(
      <DataTable<OpRow>
        columns={opColumns}
        data={[opRow]}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const headers = screen
      .getAllByRole('columnheader')
      .map((header) => header.textContent);
    expect(headers).toEqual(labels);
  });

  it('keeps card action targets at 44px in both density presets', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    await renderWithApp(
      <DataTable<Item>
        columns={columns}
        data={rows.slice(0, 1)}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const card = (await screen.findByRole('list')).querySelector('li')!;
    const actions = card.querySelector('[data-slot="data-table-card-actions"]')!;
    expect(actions).toHaveClass(
      '[&_button]:min-h-[var(--tap-target)]',
      '[&_button]:min-w-[var(--tap-target)]',
    );
    const styles = readFileSync(
      path.resolve(import.meta.dirname, '../../client/styles.css'),
      'utf8',
    );
    expect(styles).toMatch(/--tap-target:\s*44px/u);
    // Neither density preset may override the fixed target; both inherit 44px.
    for (const preset of ['default', 'compact']) {
      const css = readFileSync(
        path.resolve(
          import.meta.dirname,
          `../../client/theme/themes/${preset}.css`,
        ),
        'utf8',
      );
      expect(css).not.toMatch(/--tap-target/u);
    }
  });
});
