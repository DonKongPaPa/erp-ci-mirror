import { renderWithApp } from '@nocobase/app-testing/client';
import type { ColumnDef } from '@tanstack/react-table';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DataTable } from '../../client/components/data-table/index.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const namespace = '@nocobase/datatable-sticky-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

type Row = { no: string; amount: number };
const rows: Row[] = [
  { no: 'PO-0001', amount: 10 },
  { no: 'PO-0002', amount: 20 },
];
const columns: ColumnDef<Row>[] = [
  { id: 'no', accessorKey: 'no', header: 'No', meta: { sticky: 'left' } },
  { id: 'amount', accessorKey: 'amount', header: 'Amount' },
  {
    id: 'actions',
    header: 'Actions',
    meta: { sticky: 'right' },
    cell: () => <button type='button'>Open</button>,
  },
];

describe('DataTable sticky columns', () => {
  it('pins declared headers and body cells to the scroll edges and leaves other columns alone', async () => {
    await renderWithApp(
      <DataTable columns={columns} data={rows} showSelectedCount={false} />,
      { namespace, namespaces },
    );

    const noHeader = screen.getByRole('columnheader', { name: 'No' });
    const amountHeader = screen.getByRole('columnheader', { name: 'Amount' });
    const actionsHeader = screen.getByRole('columnheader', { name: 'Actions' });
    expect(noHeader).toHaveClass('sticky', 'left-0');
    expect(actionsHeader).toHaveClass('sticky', 'right-0');
    expect(amountHeader).not.toHaveClass('sticky');

    const firstRow = within(screen.getByRole('table')).getAllByRole('row')[1]!;
    const cells = within(firstRow).getAllByRole('cell');
    expect(cells).toHaveLength(3);
    expect(cells[0]).toHaveClass('sticky', 'left-0');
    expect(cells[2]).toHaveClass('sticky', 'right-0');
    expect(cells[1]).not.toHaveClass('sticky');
  });

  it('stickyHeader: false keeps the body cells pinned and lets the header scroll with the table', async () => {
    const scrollingHeaderColumns: ColumnDef<Row>[] = columns.map((column) =>
      column.id === 'actions'
        ? { ...column, meta: { sticky: 'right', stickyHeader: false } }
        : column,
    );
    await renderWithApp(
      <DataTable
        columns={scrollingHeaderColumns}
        data={rows}
        showSelectedCount={false}
      />,
      { namespace, namespaces },
    );

    const actionsHeader = screen.getByRole('columnheader', { name: 'Actions' });
    expect(actionsHeader).not.toHaveClass('sticky');
    const firstRow = within(screen.getByRole('table')).getAllByRole('row')[1]!;
    const cells = within(firstRow).getAllByRole('cell');
    expect(cells[2]).toHaveClass('sticky', 'right-0');
  });
});
