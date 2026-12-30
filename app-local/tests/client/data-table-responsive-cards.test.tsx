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
    cell: ({ row }) => (
      <a href={`/docs/${row.original.id}`}>{row.original.id}</a>
    ),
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
    cell: ({ row }) => (
      <span className='tabular-nums'>¥{row.original.amount}</span>
    ),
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
          [
            {
              target,
              contentRect: { width },
            } as unknown as ResizeObserverEntry,
          ],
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
  it('renders a dense card with a title, status, key number and reachable actions', async () => {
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
    // R-101 §6: first row title + status, second row key number; no per-column rows here.
    const title = within(first).getByRole('button', { name: 'doc-0' });
    expect(title).toBeVisible();
    expect(within(first).getByText('draft')).toBeVisible();
    expect(within(first).getByText('¥100')).toBeVisible();
    expect(
      Array.from(
        first.querySelectorAll('[data-slot="data-table-card-label"]'),
      ).map((element) => element.textContent),
    ).toEqual(['Doc No', 'Status']);
    // The row menu is reachable with a 40px tap target.
    const menu = within(first).getByRole('button', {
      name: 'Actions for doc-0',
    });
    expect(menu).toBeVisible();
    expect(menu.closest('[data-slot="data-table-card-actions"]')).toHaveClass(
      '[&_button]:min-h-[var(--card-action-target)]',
      '[&_button]:min-w-[var(--card-action-target)]',
    );
    // R-101：传了 onRowClick 的卡片整卡可点；仍不加 role/tabindex。
    const body = first.querySelector('[data-slot="data-table-card-body"]')!;
    expect(body).not.toHaveAttribute('role');
    expect(body).not.toHaveAttribute('tabindex');
    expect(body).toHaveClass('cursor-pointer');
    await user.click(body as HTMLElement);
    expect(onOpen).toHaveBeenCalledTimes(1);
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

  it('labels the default card title and status fields with their column headers', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    await renderWithApp(
      <DataTable<Item>
        columns={columns.slice(0, 3)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;
    const labels = Array.from(
      card.querySelectorAll('[data-slot="data-table-card-label"]'),
    ).map((element) => element.textContent);
    expect(labels).toEqual(['Doc No', 'Status']);
  });

  it('shows a visible column label on the date line in the card second row', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    await renderWithApp(
      <DataTable<Item>
        columns={[
          ...columns.slice(0, 2),
          {
            id: 'createdAt',
            header: '新建时间',
            cell: () => <span>2026年12月21日 00:05</span>,
          },
        ]}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;
    const label = within(card).getByText('新建时间');
    expect(label).toBeVisible();
    expect(label).not.toHaveClass('sr-only');
    expect(label).toHaveAttribute('data-slot', 'data-table-card-label');
    expect(within(card).getByText('2026年12月21日 00:05')).toBeVisible();
  });

  it('keeps the six-field default and lets cardMaxFields show every field with its label', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const first = await renderWithApp(
      <DataTable<OpRow>
        columns={opColumns}
        data={[opRow]}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const defaultLabels = Array.from(
      (await screen.findByRole('list')).querySelectorAll(
        '[data-slot="data-table-card-label"]',
      ),
    ).map((element) => element.textContent);
    expect(defaultLabels).toEqual([
      opLabels.code,
      opLabels.active,
      opLabels.name,
      opLabels.sortOrder,
      opLabels.equipmentRequired,
      opLabels.handoverConfirm,
      opLabels.inspectionFree,
      opLabels.autoComplete,
      // Name renders a link (interactive), so it does not take a field slot; the
      // sixth pure display field is currentReportLimit and previousReportLimit is cut.
      opLabels.currentReportLimit,
    ]);
    expect(defaultLabels).not.toContain(opLabels.previousReportLimit);

    first.unmount();
    await renderWithApp(
      <DataTable<OpRow>
        columns={opColumns}
        data={[opRow]}
        showSelectedCount={false}
        cardMaxFields={Infinity}
      />,
      { namespace, namespaces },
    );
    const allLabels = Array.from(
      (await screen.findByRole('list')).querySelectorAll(
        '[data-slot="data-table-card-label"]',
      ),
    ).map((element) => element.textContent);
    expect(allLabels).toEqual([
      opLabels.code,
      opLabels.active,
      opLabels.name,
      opLabels.sortOrder,
      opLabels.equipmentRequired,
      opLabels.handoverConfirm,
      opLabels.inspectionFree,
      opLabels.autoComplete,
      opLabels.currentReportLimit,
      opLabels.previousReportLimit,
    ]);
  });

  it('wraps a long field value instead of truncating it on a card', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const longError = 'Qualified quantity cannot exceed inspected quantity.';
    await renderWithApp(
      <DataTable<Item>
        columns={[
          ...columns.slice(0, 2),
          {
            id: 'warning',
            header: 'Warning',
            cell: () => <span role='alert'>{longError}</span>,
          },
        ]}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;
    const alert = within(card).getByRole('alert');
    expect(alert).toHaveTextContent(longError);
    const field = alert.closest('dd')!;
    expect(field).toBeVisible();
    expect(field).not.toHaveClass('truncate');
    expect(field).toHaveClass('break-words');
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
    cell: ({ row }) => (
      <a href='/mes/operations/op1/edit'>{row.original.name}</a>
    ),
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
  ...(
    [
      'equipmentRequired',
      'handoverConfirm',
      'inspectionFree',
      'autoComplete',
    ] as const
  ).map((key) => ({
    id: key,
    header: opLabels[key],
    cell: ({ row }: { row: { original: OpRow } }) => (
      <span>{row.original[key] ? 'Yes' : 'No'}</span>
    ),
  })),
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
    cell: ({ row }) => (
      <span>{row.original.active ? 'Active' : 'Inactive'}</span>
    ),
  },
];

describe('card columns match the table headers', () => {
  it('renders the operations-like columns as a title, status and a capped two-column grid', async () => {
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
    // R-101: the title and status fields carry their labels; name is a link
    // (interactive) so it does not take a slot; the first six pure display fields stay.
    expect(labels).toEqual([
      opLabels.code,
      opLabels.active,
      opLabels.name,
      opLabels.sortOrder,
      opLabels.equipmentRequired,
      opLabels.handoverConfirm,
      opLabels.inspectionFree,
      opLabels.autoComplete,
      opLabels.currentReportLimit,
    ]);
    const grid = card.querySelector('[data-slot="data-table-card-grid"]')!;
    expect(grid).toHaveClass('grid-cols-2');
    for (const value of [
      'OP-01',
      'Sample operation',
      '2',
      'Yes',
      'No',
      'Active',
    ])
      expect(card).toHaveTextContent(value);
    expect(card).not.toHaveTextContent('equipmentRequired');
    expect(card).not.toHaveTextContent(opLabels.previousReportLimit);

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
    expect(headers).toEqual(Object.values(opLabels));
    // Every card field label comes from the column headers the table shows.
    for (const label of labels) expect(headers).toContain(label);
  });

  it('keeps card action targets at 40px in both density presets', async () => {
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
    const actions = card.querySelector(
      '[data-slot="data-table-card-actions"]',
    )!;
    expect(actions).toHaveClass(
      'min-h-[var(--card-action-target)]',
      'min-w-[var(--card-action-target)]',
    );
    expect(actions).toHaveClass(
      '[&_button]:min-h-[var(--card-action-target)]',
      '[&_button]:min-w-[var(--card-action-target)]',
    );
    const styles = readFileSync(
      path.resolve(import.meta.dirname, '../../client/styles.css'),
      'utf8',
    );
    expect(styles).toMatch(/--tap-target:\s*44px/u);
    expect(styles).toMatch(/--card-action-target:\s*40px/u);
    // The compact density changes --spacing to 0.225rem (min-h-10 = 36px);
    // this target is a fixed 40px token and is not overridden by either preset.
    for (const preset of ['default', 'compact']) {
      const css = readFileSync(
        path.resolve(
          import.meta.dirname,
          `../../client/theme/themes/${preset}.css`,
        ),
        'utf8',
      );
      expect(css).not.toMatch(/--tap-target/u);
      expect(css).not.toMatch(/--card-action-target/u);
    }
  });

  it('renders skeleton card rows without nesting a block inside a paragraph', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await renderWithApp(
        <DataTable<{ readonly id: string }>
          columns={[
            {
              id: 'id',
              header: 'ID',
              cell: ({ row }) => <span>{String(row.original.id)}</span>,
            },
            {
              id: 'remark',
              header: 'Remark',
              cell: () => <div data-slot='skeleton' />,
            },
          ]}
          data={[{ id: 'skeleton-0' }]}
          showSelectedCount={false}
        />,
        { namespace, namespaces },
      );
      const list = await screen.findByRole('list');
      const card = list.querySelector('li')!;
      expect(card.querySelector('p > div')).toBeNull();
      expect(card.querySelector('[data-slot="skeleton"]')).not.toBeNull();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('R-150：DataTable card summary and key wrapping', () => {
  it('puts a summary column in the labeled wrapping field grid and lets a long key wrap', async () => {
    stubWideViewport();
    stubContainerWidth(375);
    const summary =
      'M-20261227-0026 传动轴、P-20261227-0002 零件清洗机';
    const summaryColumns: ColumnDef<{
      id: string;
      itemSummary: string;
      amount: string;
    }>[] = [
      {
        id: 'id',
        header: 'Document',
        cell: ({ row }) => <span>{row.original.id}</span>,
      },
      {
        id: 'itemSummary',
        header: 'Items',
        cell: ({ row }) => <span>{row.original.itemSummary}</span>,
      },
      {
        id: 'amount',
        header: 'Amount',
        cell: ({ row }) => <span>{row.original.amount}</span>,
      },
    ];
    await renderWithApp(
      <DataTable
        columns={summaryColumns}
        data={[
          {
            id: 'doc-1',
            itemSummary: summary,
            amount: '¥1,234,567,890.00 long key text',
          },
        ]}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const card = (await screen.findByRole('list')).querySelector('li')!;
    // itemSummary is not mistaken for a numeric "sum" key: it is a labeled field and wraps.
    expect(within(card).getByText('Items')).toBeVisible();
    const summaryValue = within(card).getByText(summary);
    expect(summaryValue.closest('dl[data-slot="data-table-card-grid"]')).not.toBeNull();
    expect(summaryValue.closest('dd')).toHaveClass('min-w-0', 'break-words');
    expect(summaryValue.closest('span.shrink-0')).toBeNull();

    // Even a genuinely long key value wraps instead of forcing the card wider.
    const keySpan = within(card)
      .getByText('¥1,234,567,890.00 long key text')
      .closest('span.font-semibold');
    expect(keySpan).toHaveClass('min-w-0', 'break-words', 'text-right');
    expect(keySpan).not.toHaveClass('shrink-0');
  });
});
