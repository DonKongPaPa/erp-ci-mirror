import { renderWithApp, answerApi, type ApiCall } from '@nocobase/app-testing/client';
import type { ColumnDef } from '@tanstack/react-table';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataTable } from '../../client/components/data-table/index.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import { LinesEditor } from '../../client/pages/orders/lines-editor.js';
import { newLine } from '../../client/pages/orders/model.js';

import packageMetadata from '../../package.json' with { type: 'json' };

const namespace = packageMetadata.name;
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

interface Row {
  readonly id: string;
  readonly c2: string;
  readonly c3: string;
  readonly c4: string;
  readonly c5: string;
  readonly c6: string;
  readonly c7: string;
  readonly c8: string;
  readonly c9: string;
  readonly c10: string;
  readonly qty?: string;
}

const fieldKeys = [
  'c2',
  'c3',
  'c4',
  'c5',
  'c6',
  'c7',
  'c8',
  'c9',
  'c10',
] as const;

function makeRow(id: string, overrides: Partial<Row> = {}): Row {
  return {
    id,
    c2: `${id}-2`,
    c3: `${id}-3`,
    c4: `${id}-4`,
    c5: `${id}-5`,
    c6: `${id}-6`,
    c7: `${id}-7`,
    c8: `${id}-8`,
    c9: `${id}-9`,
    c10: `${id}-10`,
    ...overrides,
  };
}

function makeColumns(
  overrides: Partial<Record<(typeof fieldKeys)[number], Partial<ColumnDef<Row>>>> = {},
): ColumnDef<Row>[] {
  return [
    {
      id: 'id',
      header: 'ID',
      cell: ({ row }) => <span>{row.original.id}</span>,
    },
    ...fieldKeys.map((key, index) => {
      const base: ColumnDef<Row> = {
        id: key,
        header: `Column ${index + 2}`,
        cell: ({ row }) => <span>{row.original[key]}</span>,
      };
      return { ...base, ...(overrides[key] ?? {}) };
    }),
  ];
}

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

function stubPhoneViewport(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  stubContainerWidth(375);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DataTable card keeps interactive columns (R-101)', () => {
  it('keeps an input column past the field limit on a phone card', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c8: {
        cell: ({ row }) => (
          <input
            aria-label='Eighth field'
            defaultValue={row.original.c8}
          />
        ),
      },
    });
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1', { c8: '' })]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(
      within(list).getByRole('textbox', { name: 'Eighth field' }),
    ).toBeVisible();
    expect(within(list).getByText('Column 8')).toBeVisible();
  });

  it('still cuts a pure display column past the field limit', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    await renderWithApp(
      <DataTable<Row>
        columns={makeColumns()}
        data={[makeRow('row-1')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(within(list).getByText('Column 7')).toBeVisible();
    expect(within(list).getByText('row-1-7')).toBeVisible();
    expect(within(list).queryByText('Column 8')).not.toBeInTheDocument();
    expect(within(list).queryByText('row-1-8')).not.toBeInTheDocument();
  });

  it('detects an input wrapped in a custom component', async () => {
    function WrappedInput({
      label,
      value,
    }: {
      readonly label: string;
      readonly value: string;
    }) {
      return (
        <div>
          <span>wrapper</span>
          <input aria-label={label} defaultValue={value} />
        </div>
      );
    }
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c8: {
        cell: ({ row }) => (
          <WrappedInput label='Wrapped eighth' value={row.original.c8} />
        ),
      },
    });
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(
      within(list).getByRole('textbox', { name: 'Wrapped eighth' }),
    ).toBeVisible();
  });

  it('keeps a column with data-card-keep past the field limit', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c8: {
        cell: ({ row }) => (
          <span data-card-keep=''>{row.original.c8}</span>
        ),
      },
    });
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(within(list).getByText('Column 8')).toBeVisible();
    expect(within(list).getByText('row-1-8')).toBeVisible();
  });

  it('keeps an empty interactive column that would otherwise take a summary role', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c8: {
        id: 'qty',
        header: 'Quantity',
        cell: ({ row }) => (
          <input aria-label='Quantity field' defaultValue={row.original.qty} />
        ),
      },
    });
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1', { qty: '' })]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(
      within(list).getByRole('textbox', { name: 'Quantity field' }),
    ).toBeVisible();
    expect(within(list).getByText('Quantity')).toBeVisible();
  });

  it('keeps a card: keep column without using a field slot', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c7: { meta: { card: 'keep' } },
    });
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(within(list).getByText('Column 7')).toBeVisible();
    expect(within(list).getByText('row-1-7')).toBeVisible();
    // c2..c6 are five slots, c7 (keep) is free, c8 is the sixth slot, c9/c10 stay cut.
    expect(within(list).getByText('Column 8')).toBeVisible();
    expect(within(list).getByText('row-1-8')).toBeVisible();
    expect(within(list).queryByText('Column 9')).not.toBeInTheDocument();
    expect(within(list).queryByText('row-1-9')).not.toBeInTheDocument();
  });

  it('keeps a card: keep column whose id looks like a key quantity', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c8: {
        id: 'unqualifiedQty',
        header: 'Unqualified',
        meta: { card: 'keep' },
      },
      c9: {
        id: 'releasableQty',
        header: 'Releasable',
        meta: { card: 'keep' },
      },
    });
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(within(list).getByText('Unqualified')).toBeVisible();
    expect(within(list).getByText('row-1-8')).toBeVisible();
    expect(within(list).getByText('Releasable')).toBeVisible();
    expect(within(list).getByText('row-1-9')).toBeVisible();
  });

  it('hides a card: drop column on the card but keeps it in the table', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c2: { meta: { card: 'drop' } },
    });
    const view = await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(within(list).queryByText('Column 2')).not.toBeInTheDocument();
    expect(within(list).queryByText('row-1-2')).not.toBeInTheDocument();
    // The dropped column does not count: c3..c8 are six slots.
    expect(within(list).getByText('Column 8')).toBeVisible();
    expect(within(list).queryByText('Column 9')).not.toBeInTheDocument();

    view.unmount();
    stubContainerWidth(1200);
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const table = await screen.findByRole('table');
    expect(
      within(table).getByRole('columnheader', { name: 'Column 2' }),
    ).toBeVisible();
    expect(within(table).getByText('row-1-2')).toBeVisible();
  });

  it('ignores card: drop when the column has interactive content', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c9: {
        meta: { card: 'drop' },
        cell: ({ row }) => (
          <input
            aria-label='Drop ignored input'
            defaultValue={row.original.c9}
          />
        ),
      },
    });
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(
      within(list).getByRole('textbox', { name: 'Drop ignored input' }),
    ).toBeVisible();
    expect(within(list).getByText('Column 9')).toBeVisible();
  });

  it('keeps an interactive column on every row card when only the second row has controls', async () => {
    stubWideViewport();
    stubContainerWidth(420);
    const columns = makeColumns({
      c8: {
        cell: ({ row }) =>
          row.original.id === 'row-2' ? (
            <input
              aria-label='Second row input'
              defaultValue={row.original.c8}
            />
          ) : (
            <span>{row.original.c8}</span>
          ),
      },
    });
    await renderWithApp(
      <DataTable<Row>
        columns={columns}
        data={[makeRow('row-1'), makeRow('row-2')]}
        getRowId={(row) => row.id}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    const cards = within(list).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText('Column 8')).toBeVisible();
    expect(within(cards[0]!).getByText('row-1-8')).toBeVisible();
    expect(
      within(cards[1]!).getByRole('textbox', { name: 'Second row input' }),
    ).toBeVisible();
  });
});

describe('LinesEditor phone card', () => {
  const ITEM = {
    id: 'item-1',
    code: 'M-001',
    name: 'Sample Item',
    spec: null,
    itemType: 'material' as const,
    categoryCode: null,
    unitCode: 'PCS',
    status: 'active' as const,
    englishName: 'Sample English',
    brand: 'Sample Brand',
    manufacturerModel: 'Model-1',
    itemImageFileId: null,
    barcode: null,
    unitRatio: null,
  };

  function renderEditor(
    viewport: 'phone' | 'desktop',
    overrides: {
      readonly onRemove?: (key: string) => void;
      readonly showImageColumn?: boolean;
      readonly locale?: 'zh-CN' | 'en-US';
    } = {},
  ) {
    if (viewport === 'phone') {
      stubPhoneViewport();
    } else {
      stubWideViewport();
      stubContainerWidth(1200);
    }
    const api = vi.fn((call: ApiCall) => {
      if (call.method === 'GET' && (call.path === 'units' || call.path === 'item-categories')) {
        return { items: [], total: 0, page: 1, pageSize: 100 };
      }
      return null;
    });
    const line = { ...newLine('13'), itemId: ITEM.id };
    return renderWithApp(
      <LinesEditor
        formId='lines-form'
        lines={[line]}
        errors={{}}
        items={[ITEM]}
        taxRateChoices={[]}
        disabled={false}
        showImageColumn={overrides.showImageColumn ?? true}
        onAddItems={() => {}}
        onChange={() => {}}
        onRemove={overrides.onRemove ?? (() => {})}
      />,
      {
        namespace,
        namespaces,
        fetch: answerApi(api),
        ...(overrides.locale ? { locale: overrides.locale } : {}),
      },
    );
  }

  it('shows quantity, price, delivery date and remove controls while dropping the four read-only item columns', async () => {
    const onRemove = vi.fn();
    await renderEditor('phone', { onRemove });
    const user = userEvent.setup();
    const list = await screen.findByRole('list');
    const card = within(list).getAllByRole('listitem')[0]!;

    expect(
      within(card).getByRole('textbox', { name: 'Quantity, line 1' }),
    ).toBeVisible();
    expect(
      within(card).getByRole('textbox', { name: 'Unit price, line 1' }),
    ).toBeVisible();
    expect(
      within(card).getByRole('textbox', { name: 'Delivery date, line 1' }),
    ).toBeVisible();
    for (const label of [
      enUS.orderDocs.fields.image,
      enUS.orderDocs.fields.brand,
      enUS.orderDocs.fields.manufacturerModel,
      enUS.orderDocs.fields.englishName,
    ]) {
      expect(within(card).queryByText(label)).not.toBeInTheDocument();
    }

    await user.click(
      within(card).getByRole('button', { name: 'Remove line 1' }),
    );
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sales', true],
    ['purchase/quotation', false],
  ] as const)(
    'shows Chinese card labels and no text label on the remove column (%s)',
    async ([, showImageColumn]) => {
      await renderEditor('phone', {
        locale: 'zh-CN',
        showImageColumn,
      });
      const list = await screen.findByRole('list');
      const card = within(list).getAllByRole('listitem')[0]!;
      const labels = Array.from(
        card.querySelectorAll('[data-slot="data-table-card-label"]'),
      ).map((element) => element.textContent);
      expect(labels).toEqual([
        '#',
        '物料',
        '单位',
        '类目',
        '条码',
        '数量',
        '单位关系',
        '基本单位数量',
        '辅助单位',
        '单价',
        '未税单价',
        '税率',
        '交付日期',
        '备注',
      ]);
      expect(
        labels
          .slice(1)
          .every((label) => /^[\u4e00-\u9fff]+$/u.test(label ?? '')),
      ).toBe(true);
      expect(within(card).queryByText('deliveryDate')).not.toBeInTheDocument();
      expect(within(card).queryByText('remove')).not.toBeInTheDocument();
      expect(
        within(card).getByRole('button', { name: '删除第 1 行' }),
      ).toBeVisible();
    },
  );

  it('keeps the same four columns in the desktop table', async () => {
    await renderEditor('desktop');
    const table = await screen.findByRole('table');
    for (const label of [
      enUS.orderDocs.fields.image,
      enUS.orderDocs.fields.brand,
      enUS.orderDocs.fields.manufacturerModel,
      enUS.orderDocs.fields.englishName,
    ]) {
      expect(
        within(table).getByRole('columnheader', { name: label }),
      ).toBeVisible();
    }
  });
});
