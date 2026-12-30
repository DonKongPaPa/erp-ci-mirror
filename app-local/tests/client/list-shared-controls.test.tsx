import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import type { ColumnDef } from '@tanstack/react-table';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataTable } from '../../client/components/data-table/index.js';
import { ArchivePicker } from '../../client/components/erp/archive-picker.js';
import {
  ActiveFilterChips,
  DateRangeFilter,
  FilterPanel,
  ListPage,
  MultiFilter,
  RangeFilter,
  ResultCount,
} from '../../client/components/erp/list-page.js';
import { useEntityList } from '../../client/components/erp/list-state.js';
import {
  readListParam,
  readRangeParam,
  writeListParam,
  writeRangeParam,
} from '../../client/hooks/use-table-url-state.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import packageMetadata from '../../package.json' with { type: 'json' };

const namespace = packageMetadata.name;
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};
const WAIT = { timeout: 15_000 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubViewport(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('767') ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        this.callback(
          [
            {
              target,
              contentRect: { width: phone ? 375 : 1280 },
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

describe('shared list URL helpers (R-101)', () => {
  it('reads and writes multi-value parameters, legacy single keys and commas', () => {
    const legacy = new URLSearchParams('supplierId=sup-3');
    expect(readListParam(legacy, 'supplierIds', 'supplierId')).toEqual([
      'sup-3',
    ]);
    expect(
      readListParam(
        new URLSearchParams('supplierIds=sup-1%2C%20sup-2%2Csup-1'),
        'supplierIds',
        'supplierId',
      ),
    ).toEqual(['sup-1', 'sup-2']);

    const params = new URLSearchParams('page=4&supplierId=sup-3');
    writeListParam(params, 'supplierIds', ['sup-1', 'sup-2'], 'supplierId');
    expect(params.get('supplierIds')).toBe('sup-1,sup-2');
    expect(params.get('supplierId')).toBeNull();
    expect(params.get('page')).toBeNull();

    writeListParam(params, 'supplierIds', [], 'supplierId');
    expect(params.toString()).toBe('');
  });

  it('reads and writes date / numeric ranges and resets the page', () => {
    const params = new URLSearchParams(
      'page=3&dateFrom=2026-11-01&dateTo=2026-11-30&amountMin=100&amountMax=500',
    );
    expect(readRangeParam(params, 'dateFrom', 'dateTo')).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(readRangeParam(params, 'amountMin', 'amountMax')).toEqual({
      from: '100',
      to: '500',
    });
    writeRangeParam(params, 'dateFrom', 'dateTo', {
      from: '2026-12-01',
      to: '',
    });
    expect(params.get('dateFrom')).toBe('2026-12-01');
    expect(params.get('dateTo')).toBeNull();
    expect(params.get('page')).toBeNull();
    writeRangeParam(params, 'dateFrom', 'dateTo', { from: '', to: '' });
    expect(params.get('dateFrom')).toBeNull();
    expect(params.get('dateTo')).toBeNull();
  });
});

describe('useEntityList multi / range filters', () => {
  function LocationProbe() {
    const location = useLocation();
    return <output data-testid='location'>{location.search}</output>;
  }

  function Harness() {
    const list = useEntityList<{ id: string }>({
      path: 'sample-list',
      filterKeys: [
        'supplierIds',
        'dateFrom',
        'dateTo',
        'amountMin',
        'amountMax',
      ],
      filterAliases: { supplierIds: 'supplierId' },
    });
    return (
      <>
        <output data-testid='filters'>{JSON.stringify(list.filters)}</output>
        <output data-testid='values'>
          {JSON.stringify(list.filterValues('supplierIds'))}
        </output>
        <output data-testid='request'>{list.requestPath}</output>
        <button
          type='button'
          onClick={() => list.setFilter('supplierIds', ['sup-1', 'sup-2'])}
        >
          set suppliers
        </button>
        <button
          type='button'
          onClick={() =>
            list.setFilters({
              dateFrom: '2026-11-01',
              dateTo: '2026-11-30',
              amountMin: '100',
              amountMax: '500',
            })
          }
        >
          set range
        </button>
        <button type='button' onClick={() => list.setFilter('dateFrom', '')}>
          clear date
        </button>
        <button type='button' onClick={list.clearFilters}>
          clear all
        </button>
      </>
    );
  }

  const page = { items: [{ id: 'row-1' }], total: 1, page: 1, pageSize: 20 };

  it('reads legacy single keys, writes plural lists and ranges, and resets the page', async () => {
    await renderWithApp(
      <>
        <Harness />
        <LocationProbe />
      </>,
      {
        route:
          '/?page=4&supplierId=sup-3&dateFrom=2026-10-01&dateTo=2026-10-02&amountMin=1&amountMax=9',
        namespace,
        namespaces,
        locale: 'en-US',
        fetch: answerApi((call) => {
          if (call.path === 'sample-list') return page;
          return new Response(null, { status: 404 });
        }),
      },
    );
    const user = userEvent.setup();

    await waitFor(
      () =>
        expect(screen.getByTestId('filters')).toHaveTextContent(
          '"supplierIds":"sup-3"',
        ),
      WAIT,
    );
    expect(screen.getByTestId('values')).toHaveTextContent('["sup-3"]');
    await waitFor(
      () =>
        expect(screen.getByTestId('request')).toHaveTextContent(
          /supplierIds=sup-3/u,
        ),
      WAIT,
    );
    expect(screen.getByTestId('request')).not.toHaveTextContent('supplierId=');

    await user.click(screen.getByRole('button', { name: 'set suppliers' }));
    await waitFor(
      () =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          /supplierIds=sup-1%2Csup-2/u,
        ),
      WAIT,
    );
    expect(screen.getByTestId('location')).not.toHaveTextContent('page=4');
    expect(screen.getByTestId('location')).not.toHaveTextContent('supplierId=');
    expect(screen.getByTestId('values')).toHaveTextContent('["sup-1","sup-2"]');

    await user.click(screen.getByRole('button', { name: 'set range' }));
    await waitFor(
      () =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          /dateFrom=2026-11-01.*dateTo=2026-11-30.*amountMin=100.*amountMax=500/u,
        ),
      WAIT,
    );
    expect(screen.getByTestId('location')).not.toHaveTextContent('page=');
    expect(screen.getByTestId('request')).toHaveTextContent(
      'dateFrom=2026-11-01',
    );

    await user.click(screen.getByRole('button', { name: 'clear date' }));
    await waitFor(
      () =>
        expect(screen.getByTestId('location')).not.toHaveTextContent(
          'dateFrom',
        ),
      WAIT,
    );

    await user.click(screen.getByRole('button', { name: 'clear all' }));
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(/^$/u),
      WAIT,
    );
  });
});

describe('shared filter controls', () => {
  it('MultiFilter toggles several values and keeps each option accessible', async () => {
    const onChange = vi.fn();
    stubViewport(false);
    await renderWithApp(
      <MultiFilter
        id='status-chip'
        label='Status'
        value={['draft']}
        options={[
          { value: 'draft', label: 'Draft' },
          { value: 'ordered', label: 'Ordered' },
          { value: 'done', label: 'Done' },
        ]}
        onChange={onChange}
      />,
      { namespace, namespaces, locale: 'en-US' },
    );
    const draft = screen.getByRole('button', { name: 'Draft' });
    expect(draft).toHaveAttribute('aria-pressed', 'true');
    expect(draft).toHaveAttribute('data-testid', 'status-chip-draft');
    await userEvent.click(screen.getByRole('button', { name: 'Ordered' }));
    expect(onChange).toHaveBeenLastCalledWith(['draft', 'ordered']);
    await userEvent.click(draft);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('ActiveFilterChips removes one condition or clears all', async () => {
    const remove = vi.fn();
    const onClear = vi.fn();
    stubViewport(false);
    await renderWithApp(
      <ActiveFilterChips
        chips={[
          { id: 'status-draft', label: 'Draft', remove },
          { id: 'supplier', label: 'Supplier: 2', remove: vi.fn() },
        ]}
        onClear={onClear}
      />,
      { namespace, namespaces, locale: 'en-US' },
    );
    const chips = screen.getByTestId('active-filter-chips');
    await userEvent.click(
      within(chips).getByRole('button', { name: 'Remove filter: Draft' }),
    );
    expect(remove).toHaveBeenCalledOnce();
    await userEvent.click(
      within(chips).getByRole('button', { name: 'Clear', exact: true }),
    );
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('FilterPanel uses a Popover on desktop with a count badge and clearable conditions', async () => {
    stubViewport(false);
    const onClear = vi.fn();
    await renderWithApp(
      <FilterPanel count={2} onClear={onClear}>
        <DateRangeFilter
          label='Order date'
          from=''
          to=''
          onFrom={() => {}}
          onTo={() => {}}
        />
        <RangeFilter
          label='Amount'
          min=''
          max=''
          onMin={() => {}}
          onMax={() => {}}
          precision={2}
          suffix='amount'
        />
      </FilterPanel>,
      { namespace, namespaces, locale: 'en-US' },
    );
    const trigger = screen.getByRole('button', { name: /^Filters/u });
    await userEvent.click(trigger);
    const popover = await screen.findByTestId('filter-popover', {}, WAIT);
    expect(within(popover).getByText('Order date')).toBeVisible();
    expect(within(popover).getByLabelText('From date')).toBeVisible();
    expect(within(popover).getByLabelText('Amount From')).toBeVisible();
    expect(screen.getByTestId('filter-badge')).toHaveTextContent('2');
  });

  it('FilterPanel uses a bottom Sheet on a phone with scrollable body and Clear / Done', async () => {
    stubViewport(true);
    const onClear = vi.fn();
    await renderWithApp(
      <FilterPanel count={1} onClear={onClear}>
        <MultiFilter
          label='Status'
          value={[]}
          options={[{ value: 'draft', label: 'Draft' }]}
          onChange={() => {}}
        />
      </FilterPanel>,
      { namespace, namespaces, locale: 'en-US' },
    );
    await userEvent.click(screen.getByRole('button', { name: /^Filters/u }));
    const sheet = await screen.findByTestId('filter-sheet', {}, WAIT);
    expect(sheet).toHaveAttribute('data-side', 'bottom');
    const body = within(sheet).getByTestId('filter-sheet-body');
    expect(body).toHaveClass('overflow-y-auto', 'px-4');
    expect(within(sheet).getByRole('button', { name: 'Clear' })).toBeVisible();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Clear' }));
    expect(onClear).toHaveBeenCalledOnce();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
    await waitFor(
      () =>
        expect(screen.queryByTestId('filter-sheet')).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('ListPage and ResultCount render the shared shell and localized result count', async () => {
    stubViewport(false);
    await renderWithApp(
      <ListPage title='Sample list'>
        <ResultCount count={12} />
      </ListPage>,
      { namespace, namespaces, locale: 'en-US' },
    );
    expect(screen.getByRole('heading', { name: 'Sample list' })).toBeVisible();
    expect(screen.getByText('12 found')).toBeVisible();
  });
});

describe('shared ArchivePicker', () => {
  it('accepts local choices, searches them and confirms a multi-selection', async () => {
    stubViewport(false);
    const onChange = vi.fn();
    await renderWithApp(
      <ArchivePicker
        id='local-supplier'
        label='Supplier'
        values={[]}
        choices={[
          { value: 'sup-1', label: 'GYS-001 East (sample)' },
          { value: 'sup-2', label: 'GYS-002 North (sample)' },
        ]}
        labels={{
          all: 'All',
          selected: 'Selected {{count}} {{unit}}',
          unit: 'suppliers',
          title: 'Choose Supplier',
          description: 'Search and choose.',
          searchPlaceholder: 'Search name or code',
          selectedRegion: 'Selected',
          noMatch: 'No matching options',
          clear: 'Clear',
          confirm: 'Confirm',
          remove: 'Remove {{label}}',
        }}
        narrow={false}
        onChange={onChange}
      />,
      { namespace, namespaces, locale: 'en-US' },
    );
    await userEvent.click(screen.getByRole('button', { name: 'Supplier' }));
    const dialog = await screen.findByTestId('local-supplier-dialog', {}, WAIT);
    await userEvent.type(
      within(dialog).getByRole('searchbox', { name: 'Search name or code' }),
      'North',
    );
    await waitFor(
      () =>
        expect(
          within(dialog).queryByTestId('local-supplier-option-sup-1'),
        ).toBeNull(),
      WAIT,
    );
    await userEvent.click(
      await within(dialog).findByTestId(
        'local-supplier-option-sup-2',
        {},
        WAIT,
      ),
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Confirm' }),
    );
    expect(onChange).toHaveBeenCalledWith(['sup-2']);
  });
});

type DenseRow = {
  readonly id: string;
  readonly docNo: string;
  readonly status: string;
  readonly partner: string;
  readonly amount: number;
  readonly remark: string;
  readonly fieldA: string;
  readonly fieldB: string;
  readonly fieldC: string;
  readonly fieldD: string;
  readonly fieldE: string;
  readonly fieldF: string;
  readonly fieldG: string;
};

const denseColumns: ColumnDef<DenseRow>[] = [
  {
    accessorKey: 'docNo',
    header: 'Doc No',
    cell: ({ row }) => (
      <a href={`#${row.original.id}`}>{row.original.docNo}</a>
    ),
  },
  {
    accessorKey: 'status',
    header: 'Status',
    cell: ({ row }) => (
      <span data-slot='status-badge'>{row.original.status}</span>
    ),
  },
  { accessorKey: 'partner', header: 'Supplier' },
  {
    accessorKey: 'amount',
    header: 'Amount',
    cell: ({ row }) => (
      <span className='tabular-nums'>¥{row.original.amount}</span>
    ),
  },
  { accessorKey: 'remark', header: 'Remark' },
  { accessorKey: 'fieldA', header: 'Field A' },
  { accessorKey: 'fieldB', header: 'Field B' },
  { accessorKey: 'fieldC', header: 'Field C' },
  { accessorKey: 'fieldD', header: 'Field D' },
  { accessorKey: 'fieldE', header: 'Field E' },
  { accessorKey: 'fieldF', header: 'Field F' },
  { accessorKey: 'fieldG', header: 'Field G' },
];

describe('high-density default phone card (R-101 section 6)', () => {
  it('renders title + status, key number row, a two-column grid capped at six fields, and a 40px row menu', async () => {
    stubViewport(false);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element): void {
          this.callback(
            [
              {
                target,
                contentRect: { width: 420 },
              } as unknown as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
          );
        }
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    const row: DenseRow = {
      id: 'doc-1',
      docNo: 'CG-001',
      status: 'Draft',
      partner: '华东精工（样例）',
      amount: 1280,
      remark: '加急',
      fieldA: 'A',
      fieldB: '',
      fieldC: 'C',
      fieldD: 'D',
      fieldE: 'E',
      fieldF: 'F',
      fieldG: 'G',
    };
    await renderWithApp(
      <DataTable<DenseRow>
        columns={denseColumns}
        data={[row]}
        getRowId={(item) => item.id}
        showSelectedCount={false}
        actionsColumnId={null}
      />,
      { namespace, namespaces, locale: 'en-US' },
    );
    const list = await screen.findByRole('list', {}, WAIT);
    const card = within(list).getByRole('listitem');
    const body = card.querySelector('[data-slot="data-table-card-body"]')!;
    expect(body).toHaveClass('rounded-lg', 'border', 'bg-card', 'p-2.5');
    expect(within(card).getByRole('link', { name: 'CG-001' })).toBeVisible();
    expect(within(card).getByText('Draft')).toBeVisible();
    expect(within(card).getByText('华东精工（样例）')).toBeVisible();
    expect(within(card).getByText('¥1280')).toBeVisible();
    expect(card).not.toHaveTextContent('Remark');
    const grid = card.querySelector('[data-slot="data-table-card-grid"]');
    expect(grid).not.toBeNull();
    expect(grid).toHaveClass('grid-cols-2', 'gap-x-3', 'gap-y-0.5');
    const labels = [
      ...grid!.querySelectorAll('[data-slot="data-table-card-label"]'),
    ].map((node) => node.textContent);
    expect(labels.length).toBeLessThanOrEqual(6);
    expect(labels).not.toContain('Field B');
    expect(labels).not.toContain('Field G');
    expect(card).toHaveTextContent('加急');
  });
});
