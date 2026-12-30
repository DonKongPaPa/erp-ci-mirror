import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import type { ColumnDef } from '@tanstack/react-table';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataTable } from '../../client/components/data-table/index.js';
import { DataSelectDialog } from '../../client/components/erp/data-select-dialog.js';
import { RecordCard } from '../../client/components/erp/record-card.js';
import { RowActions } from '../../client/components/row-actions.js';
import { useRowLinkBlocked } from '../../client/components/row-link.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const namespace = '@nocobase/datatable-row-link-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

type Item = { id: string; status: string; amount: number };
const rows: Item[] = [
  { id: 'doc-0', status: 'draft', amount: 100 },
  { id: 'doc-1', status: 'paid', amount: 200 },
];

interface RowEvents {
  readonly button: ReturnType<typeof vi.fn>;
  readonly input: ReturnType<typeof vi.fn>;
  readonly checkbox: ReturnType<typeof vi.fn>;
  readonly ignore: ReturnType<typeof vi.fn>;
  readonly edit: ReturnType<typeof vi.fn>;
}

function rowEvents(): RowEvents {
  return {
    button: vi.fn(),
    input: vi.fn(),
    checkbox: vi.fn(),
    ignore: vi.fn(),
    edit: vi.fn(),
  };
}

function columnsFor(events: RowEvents): ColumnDef<Item>[] {
  return [
    {
      id: 'select',
      header: () => <span className='sr-only'>Select</span>,
      cell: ({ row }) => (
        <input
          type='checkbox'
          aria-label={`Select ${row.original.id}`}
          onChange={events.checkbox}
        />
      ),
    },
    {
      accessorKey: 'id',
      header: 'Doc No',
      cell: ({ row }) => (
        <Link to={`/other/${row.original.id}`}>{row.original.id}</Link>
      ),
    },
    {
      accessorKey: 'status',
      header: 'Status',
      cell: ({ row }) => (
        <button type='button' onClick={events.button}>
          Button {row.original.id}
        </button>
      ),
    },
    {
      id: 'input',
      header: 'Input',
      cell: ({ row }) => (
        <input aria-label={`Name ${row.original.id}`} onChange={events.input} />
      ),
    },
    {
      id: 'ignore',
      header: 'Ignore',
      cell: ({ row }) => (
        <span data-row-link-ignore onClick={events.ignore}>
          Ignore {row.original.id}
        </span>
      ),
    },
    {
      accessorKey: 'amount',
      header: 'Amount',
      cell: ({ row }) => <span>¥{row.original.amount}</span>,
    },
    {
      id: 'actions',
      header: () => <span className='sr-only'>Actions</span>,
      cell: ({ row }) => (
        <RowActions
          label={`Actions for ${row.original.id}`}
          actions={[{ key: 'edit', label: 'Edit', onClick: events.edit }]}
        />
      ),
    },
  ];
}

const plainColumns: ColumnDef<Item>[] = [
  {
    accessorKey: 'id',
    header: 'Doc No',
    cell: ({ row }) => <span>{row.original.id}</span>,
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
    cell: ({ row }) => <span>¥{row.original.amount}</span>,
  },
];

function stubWideViewport(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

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

function LocationProbe(): ReactElement {
  const location = useLocation();
  return (
    <span data-testid='location'>
      {location.pathname}
      {location.search}
    </span>
  );
}

async function renderTable(table: ReactElement, width = 1200): Promise<void> {
  stubWideViewport();
  stubContainerWidth(width);
  await renderWithApp(
    <>
      <LocationProbe />
      <Routes>
        <Route path='*' element={table} />
      </Routes>
    </>,
    { namespace, namespaces, locale: 'en-US' },
  );
}

const locationText = (): string =>
  screen.getByTestId('location').textContent ?? '';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DataTable rowLink on desktop rows', () => {
  it('opens the row link from a plain part of the row and shows a pointer cursor', async () => {
    stubWideViewport();
    stubContainerWidth(1200);
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}?from=table`}
      />,
    );
    const table = await screen.findByRole('table');
    const row = within(table).getByText('¥100').closest('tr')!;
    expect(row).toHaveClass('cursor-pointer');
    await user.click(within(row).getByText('¥100'));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(
        '/records/doc-0?from=table',
      ),
    );
  });

  it('leaves rows unclickable when neither rowLink nor onRowClick is given', async () => {
    stubWideViewport();
    stubContainerWidth(1200);
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
    );
    const table = await screen.findByRole('table');
    const row = within(table).getByText('¥100').closest('tr')!;
    expect(row).not.toHaveClass('cursor-pointer');
    await user.click(within(row).getByText('¥100'));
    expect(locationText()).toBe('/');
  });

  it('does not make a row clickable when rowLink returns undefined for it', async () => {
    stubWideViewport();
    stubContainerWidth(1200);
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={rows}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) =>
          row.original.id === 'doc-0' ? '/records/doc-0' : undefined
        }
      />,
    );
    const table = await screen.findByRole('table');
    const first = within(table).getByText('¥100').closest('tr')!;
    const second = within(table).getByText('¥200').closest('tr')!;
    expect(first).toHaveClass('cursor-pointer');
    expect(second).not.toHaveClass('cursor-pointer');
    await user.click(within(second).getByText('¥200'));
    expect(locationText()).toBe('/');
  });

  it('marks the selection and actions cells with data-row-link-ignore', async () => {
    stubWideViewport();
    stubContainerWidth(1200);
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    const checkbox = within(table).getByRole('checkbox', {
      name: 'Select doc-0',
    });
    const selectionCell = checkbox.closest('td')!;
    const actionsCell = within(table)
      .getByRole('button', { name: 'Actions for doc-0' })
      .closest('td')!;
    expect(selectionCell).toHaveAttribute('data-row-link-ignore');
    expect(actionsCell).toHaveAttribute('data-row-link-ignore');
  });
});

describe('DataTable rowLink ignores inline controls and selections', () => {
  it('lets an inline link open its own address instead of the row link', async () => {
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('link', { name: 'doc-0' }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/other/doc-0'),
    );
  });

  it('does not open the row link from a row button', async () => {
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    await user.click(
      within(table).getByRole('button', { name: 'Button doc-0' }),
    );
    expect(events.button).toHaveBeenCalledTimes(1);
    expect(locationText()).toBe('/');
  });

  it('does not open the row link from a row input', async () => {
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    const input = within(table).getByRole('textbox', { name: 'Name doc-0' });
    await user.type(input, 'x');
    expect(events.input).toHaveBeenCalled();
    expect(locationText()).toBe('/');
  });

  it('does not open the row link from a checkbox cell', async () => {
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    const checkbox = within(table).getByRole('checkbox', {
      name: 'Select doc-0',
    });
    await user.click(checkbox);
    expect(events.checkbox).toHaveBeenCalled();
    expect(locationText()).toBe('/');
    await act(async () => {
      fireEvent.click(checkbox.closest('td')!);
    });
    expect(locationText()).toBe('/');
  });

  it('does not open the row link from an element marked data-row-link-ignore', async () => {
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    await user.click(within(table).getByText('Ignore doc-0'));
    expect(events.ignore).toHaveBeenCalledTimes(1);
    expect(locationText()).toBe('/');
  });

  it('does not open the row link from the row menu trigger or menu item', async () => {
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    await user.click(
      within(table).getByRole('button', { name: 'Actions for doc-0' }),
    );
    expect(locationText()).toBe('/');
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(events.edit).toHaveBeenCalledTimes(1);
    expect(locationText()).toBe('/');
  });

  it('does not open the row link while text is selected on the page', async () => {
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    const amount = within(table).getByText('¥100');
    const selection = window.getSelection();
    expect(selection).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(amount);
    selection!.removeAllRanges();
    selection!.addRange(range);
    expect(selection!.toString()).toContain('¥100');
    await act(async () => {
      fireEvent.click(amount);
    });
    expect(locationText()).toBe('/');
    selection!.removeAllRanges();
  });

  it('opens the row link in a new tab on Ctrl, Meta and middle clicks', async () => {
    const open = vi.fn(() => null);
    vi.stubGlobal('open', open);
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    const amount = within(table).getByText('¥100');
    fireEvent.click(amount, { ctrlKey: true });
    expect(open).toHaveBeenLastCalledWith(
      '/records/doc-0',
      '_blank',
      'noopener,noreferrer',
    );
    fireEvent.click(amount, { metaKey: true });
    expect(open).toHaveBeenLastCalledWith(
      '/records/doc-0',
      '_blank',
      'noopener,noreferrer',
    );
    fireEvent(amount, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    expect(open).toHaveBeenLastCalledWith(
      '/records/doc-0',
      '_blank',
      'noopener,noreferrer',
    );
    expect(open).toHaveBeenCalledTimes(3);
    expect(locationText()).toBe('/');
  });
});

describe('DataTable rowLink on phone cards', () => {
  it('makes the whole default card clickable and keeps the title a link', async () => {
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={plainColumns}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
      420,
    );
    const list = await screen.findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;
    const body = card.querySelector('[data-slot="data-table-card-body"]')!;
    expect(body).toHaveClass('cursor-pointer');
    expect(
      await within(card).findByRole('link', { name: 'doc-0' }),
    ).toHaveAttribute('href', '/records/doc-0');
    await user.click(within(card).getByText('¥100'));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/records/doc-0'),
    );
    expect(events.button).not.toHaveBeenCalled();
  });

  it('keeps a card title link from becoming a nested link when the title cell already links', async () => {
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
      420,
    );
    const list = await screen.findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;
    expect(card.querySelector('a a')).toBeNull();
    expect(
      await within(card).findByRole('link', { name: 'doc-0' }),
    ).toHaveAttribute('href', '/other/doc-0');
  });

  it('does not nest links or log a nesting error when a custom title component renders a link inside', async () => {
    function WrappedLinkTitle({
      id,
    }: {
      readonly id: string;
    }): ReactElement {
      return (
        <span>
          <Link to={`/other/${id}`}>{id}</Link>
        </span>
      );
    }
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await renderTable(
        <DataTable<Item>
          columns={[
            {
              accessorKey: 'id',
              header: 'Doc No',
              cell: ({ row }) => <WrappedLinkTitle id={row.original.id} />,
            },
            plainColumns[1]!,
            plainColumns[2]!,
          ]}
          data={[rows[0]!]}
          getRowId={(row) => row.id}
          showSelectedCount={false}
          rowLink={(row) => `/records/${row.original.id}`}
        />,
        420,
      );
      const list = await screen.findByRole('list');
      const card = within(list).getAllByRole('listitem')[0]!;
      expect(card.querySelector('a a')).toBeNull();
      expect(
        await within(card).findByRole('link', { name: 'doc-0' }),
      ).toHaveAttribute('href', '/other/doc-0');
      const errors = errorSpy.mock.calls.flat().map(String).join('\n');
      expect(errors).not.toMatch(/cannot be a descendant|nested.*<a>/i);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('leaves the card body unclickable when neither rowLink nor onRowClick is given', async () => {
    const user = userEvent.setup();
    await renderTable(
      <DataTable<Item>
        columns={plainColumns}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      420,
    );
    const list = await screen.findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;
    const body = card.querySelector('[data-slot="data-table-card-body"]')!;
    expect(body).not.toHaveClass('cursor-pointer');
    expect(body).not.toHaveAttribute('role');
    expect(body).not.toHaveAttribute('tabindex');
    await user.click(within(card).getByText('¥100'));
    expect(locationText()).toBe('/');
  });

  it('does not open the row link from card controls, checkbox or marked areas', async () => {
    const user = userEvent.setup();
    const events = rowEvents();
    await renderTable(
      <DataTable<Item>
        columns={columnsFor(events)}
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
      420,
    );
    const list = await screen.findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;
    const actions = card.querySelector('[data-slot="data-table-card-actions"]')!;
    expect(actions).toHaveAttribute('data-row-link-ignore');
    const menuTrigger = within(card).getByRole('button', {
      name: 'Actions for doc-0',
    });
    const button = within(card).getByRole('button', {
      name: 'Button doc-0',
    });
    const input = within(card).getByRole('textbox', { name: 'Name doc-0' });
    const ignore = within(card).getByText('Ignore doc-0');
    const checkbox = within(card).getByRole('checkbox', {
      name: 'Select doc-0',
    });
    await user.click(menuTrigger);
    expect(locationText()).toBe('/');
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(events.edit).toHaveBeenCalledTimes(1);
    expect(locationText()).toBe('/');
    await user.click(button);
    expect(events.button).toHaveBeenCalledTimes(1);
    expect(locationText()).toBe('/');
    await user.type(input, 'x');
    expect(locationText()).toBe('/');
    await user.click(ignore);
    expect(events.ignore).toHaveBeenCalledTimes(1);
    expect(locationText()).toBe('/');
    await user.click(checkbox);
    expect(events.checkbox).toHaveBeenCalled();
    expect(locationText()).toBe('/');
  });
});

type BlockableItem = { id: string; amount: number; blocked: boolean };

function BlockableTitle({
  id,
  blocked,
}: {
  readonly id: string;
  readonly blocked: boolean;
}): ReactElement {
  useRowLinkBlocked(blocked);
  return <span>{id}</span>;
}

const blockableColumns: ColumnDef<BlockableItem>[] = [
  {
    accessorKey: 'id',
    header: 'Doc No',
    cell: ({ row }) => (
      <BlockableTitle id={row.original.id} blocked={row.original.blocked} />
    ),
  },
  {
    accessorKey: 'amount',
    header: 'Amount',
    cell: ({ row }) => <span>{row.original.amount}</span>,
  },
];

const blockableRows: BlockableItem[] = [
  { id: 'open', amount: 1, blocked: false },
  { id: 'blocked', amount: 2, blocked: true },
];

describe('DataTable row-level click blocking', () => {
  it('leaves a blocked desktop row unclickable while another row still opens', async () => {
    const user = userEvent.setup();
    await renderTable(
      <DataTable<BlockableItem>
        columns={blockableColumns}
        data={blockableRows}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
    );
    const table = await screen.findByRole('table');
    const openRow = within(table).getByText('open').closest('tr')!;
    const blockedRow = within(table).getByText('blocked').closest('tr')!;
    await waitFor(() => expect(blockedRow).not.toHaveClass('cursor-pointer'));
    expect(openRow).toHaveClass('cursor-pointer');
    await user.click(within(blockedRow).getByText('2'));
    expect(locationText()).toBe('/');
    await user.click(within(openRow).getByText('1'));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/records/open'),
    );
  });

  it('leaves a blocked phone card unclickable while another card still opens', async () => {
    const user = userEvent.setup();
    await renderTable(
      <DataTable<BlockableItem>
        columns={blockableColumns}
        data={blockableRows}
        getRowId={(row) => row.id}
        showSelectedCount={false}
        rowLink={(row) => `/records/${row.original.id}`}
      />,
      420,
    );
    const list = await screen.findByRole('list');
    const cards = within(list).getAllByRole('listitem');
    const openBody = cards[0]!.querySelector('[data-slot="data-table-card-body"]')!;
    const blockedBody = cards[1]!.querySelector('[data-slot="data-table-card-body"]')!;
    await waitFor(() => expect(blockedBody).not.toHaveClass('cursor-pointer'));
    expect(openBody).toHaveClass('cursor-pointer');
    await user.click(within(cards[1]!).getByText('2'));
    expect(locationText()).toBe('/');
    await user.click(within(cards[0]!).getByText('1'));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/records/open'),
    );
  });
});

describe('RecordCard whole-card click', () => {
  it('opens the record from the card body and keeps actions out of the row click', async () => {
    stubWideViewport();
    stubContainerWidth(1200);
    const user = userEvent.setup();
    const action = vi.fn();
    await renderWithApp(
      <>
        <LocationProbe />
        <RecordCard
          to='/customers/c1'
          title='Sample Buyer Co.'
          fields={[
            { label: 'Code', value: 'CU-1' },
            { label: 'Group', value: 'Sample group' },
          ]}
          actions={
            <button type='button' onClick={action}>
              Card action
            </button>
          }
        />
      </>,
      { namespace, namespaces, locale: 'en-US' },
    );
    const card = screen
      .getByRole('link', { name: 'Sample Buyer Co.' })
      .closest('[data-slot="record-card"]')!;
    expect(card).toHaveClass('cursor-pointer');
    await user.click(screen.getByText('Sample group'));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/customers/c1'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Card action' }));
    expect(action).toHaveBeenCalledTimes(1);
    expect(locationText()).toBe('/customers/c1');
  });
});

describe('DataSelectDialog card click', () => {
  it('selects the row when the phone card body is clicked', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const user = userEvent.setup();
    const pick = vi.fn();
    await renderWithApp(
      <DataSelectDialog<{ id: string; name: string }>
        open
        onOpenChange={() => undefined}
        title='Pick a supplier'
        rows={[{ id: 's1', name: 'Sample Supplier Co.' }]}
        columns={[
          {
            id: 'name',
            header: 'Name',
            cell: (row) => row.name,
          },
        ]}
        getRowId={(row) => row.id}
        detail={(row) => <p>{row.name}</p>}
        searchLabel='Search'
        emptyMessage='Nothing found'
        onPick={pick}
      />,
      {
        namespace,
        namespaces,
        locale: 'en-US',
        fetch: answerApi(async () => ({
          items: [],
          total: 0,
          page: 1,
          pageSize: 100,
        })),
      },
    );
    const dialog = await screen.findByRole('dialog');
    const list = await within(dialog).findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;
    const detail = dialog.querySelector('[data-slot="data-select-detail"]')!;
    expect(within(detail).queryByText('Sample Supplier Co.')).toBeNull();
    await user.click(card.querySelector('[data-slot="data-table-card-body"]')!);
    await waitFor(() =>
      expect(
        within(detail).getByText('Sample Supplier Co.', { selector: 'p' }),
      ).toBeVisible(),
    );
  });
});
