import { renderWithApp } from '@nocobase/app-testing/client';
import type { ColumnDef } from '@tanstack/react-table';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LinesTable } from '../../client/components/erp/document.js';
import { CorrectionRecordsTab } from '../../client/components/erp/correction-records.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const namespace = '@nocobase/detail-cards-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

/** jsdom has no layout: matchMedia decides cards, ResizeObserver must not turn them off. */
function stubPhone(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

type Line = { id: string; item: string; qty: number };
const columns: ColumnDef<Line>[] = [
  { id: 'item', header: 'Item', cell: ({ row }) => row.original.item },
  { id: 'qty', header: 'Qty', cell: ({ row }) => row.original.qty },
];
const lines: Line[] = [
  { id: 'l1', item: 'Bolt', qty: 2 },
  { id: 'l2', item: 'Nut', qty: 4 },
];

describe('shared detail tables on a phone', () => {
  it('stacks LinesTable rows as cards instead of a wide table', async () => {
    stubPhone();
    await renderWithApp(
      <LinesTable
        columns={columns}
        rows={lines}
        getRowId={(row) => row.id}
      />,
      { namespace, namespaces },
    );
    const list = await screen.findByRole('list');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('stacks the totals summary as a card under the phone cards', async () => {
    stubPhone();
    await renderWithApp(
      <LinesTable
        columns={columns}
        rows={lines}
        getRowId={(row) => row.id}
        totals={<td className='text-right font-medium'>Total 6</td>}
      />,
      { namespace, namespaces },
    );
    expect(await screen.findByText('Total 6')).toBeVisible();
    expect(
      document.querySelector('[data-slot="data-table-summary-card"]'),
    ).not.toBeNull();
  });

  it('stacks correction records as cards instead of a wide table without clipping long text', async () => {
    stubPhone();
    const longReason =
      'A deliberately long correction reason that used to be clipped on a phone card';
    await renderWithApp(
      <CorrectionRecordsTab
        list={
          {
            data: {
              items: [
                {
                  id: 'c1',
                  createdAt: '2026-11-30T00:00:00.000Z',
                  applicant: { name: 'Tester', userId: 'tester' },
                  reason: longReason,
                  details: [
                    {
                      field: 'contactPhone',
                      before: '000-1111',
                      after: '000-2222',
                    },
                  ],
                  status: 'approved',
                  approvalId: 'AP-1',
                },
              ],
              total: 1,
            },
            error: undefined,
            loading: false,
            reload: () => undefined,
          } as never
        }
        items={[
          {
            id: 'c1',
            createdAt: '2026-11-30T00:00:00.000Z',
            applicant: { name: 'Tester', userId: 'tester' },
            reason: longReason,
            details: [
              {
                field: 'contactPhone',
                before: '000-1111',
                after: '000-2222',
              },
            ],
            approvalId: 'AP-1',
          },
        ]}
        path='/sales-orders/SO-1'
      />,
      { namespace, namespaces },
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = await screen.findByTestId('correction-record-card');
    expect(document.querySelectorAll('[data-slot="data-table-card"]')).toHaveLength(1);
    expect(card).toHaveTextContent(longReason);
    expect(card.querySelector('.truncate')).toBeNull();
    expect(screen.getByText(longReason)).toHaveClass('wrap-anywhere');
    expect(card).toHaveTextContent(/000-1111.*000-2222/u);
  });
});
