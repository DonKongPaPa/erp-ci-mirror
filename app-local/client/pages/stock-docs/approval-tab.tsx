/* eslint-disable react-refresh/only-export-components -- 这个文件给审批注册表提供一个渲染函数，只读视图的组件与它放在一起 */
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { type ReactElement } from 'react';

import { DetailFields } from '#components/erp/detail';
import { LinesTable } from '#components/erp/document';

import type { ApprovalDetail } from '../approvals/client.js';
import { formatQty } from '../stock/format.js';

interface DocSnapshot {
  readonly docNo?: unknown;
  readonly docDate?: unknown;
  readonly reason?: unknown;
  readonly warehouses?: unknown;
  readonly createdByName?: unknown;
  readonly remark?: unknown;
  readonly lines?: unknown;
}

const text = (value: unknown): string =>
  value === null || value === undefined || value === ''
    ? ''
    : typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : '';

const num = (value: unknown): number => (typeof value === 'number' ? value : Number(value ?? 0));

/**
 * R-119 第二片：手工其他出库的审批页签。表头与明细都读提交时的轮次快照，
 * 不另读原单、不露成本与联系人。
 */
export function renderStockDocApprovalTab(detail: ApprovalDetail): ReactElement {
  return <StockDocApprovalContent detail={detail} />;
}

function StockDocApprovalContent({
  detail,
}: {
  readonly detail: ApprovalDetail;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const round =
    detail.rounds.find((item) => item.round === detail.currentRound) ??
    detail.rounds.at(-1);
  const snap = (round?.snapshot ?? {}) as DocSnapshot;
  const warehouses = Array.isArray(snap.warehouses)
    ? (snap.warehouses as readonly { readonly name?: unknown }[])
        .map((warehouse) => text(warehouse?.name))
        .filter((name) => name !== '')
    : [];
  const rawLines = Array.isArray(snap.lines) ? snap.lines : [];
  const lines = rawLines.map((rawLine, index) => {
    const line = (rawLine ?? {}) as Record<string, unknown>;
    return {
      key: `${index}-${text(line.itemCode)}`,
      itemCode: text(line.itemCode),
      itemName: text(line.itemName),
      unitCode: text(line.unitCode),
      qty: num(line.qty),
      batchNo: text(line.batchNo),
    };
  });
  const reason = text(snap.reason);
  const columns: ColumnDef<(typeof lines)[number]>[] = [
    {
      id: 'item',
      header: t('stockDocs.columns.item'),
      cell: ({ row }) => (
        <span className='flex min-w-0 flex-col'>
          <span className='font-medium tabular-nums'>{row.original.itemCode}</span>
          <span className='wrap-anywhere'>{row.original.itemName}</span>
        </span>
      ),
    },
    {
      id: 'unit',
      header: t('stockDocs.columns.unit'),
      cell: ({ row }) => row.original.unitCode || '—',
    },
    {
      id: 'qty',
      header: t('stockDocs.columns.qty'),
      cell: ({ row }) => (
        <span className='flex justify-end tabular-nums'>
          {formatQty(row.original.qty, locale)}
        </span>
      ),
    },
    {
      id: 'batchNo',
      header: t('stockDocs.columns.batch'),
      cell: ({ row }) => row.original.batchNo || '—',
    },
  ];
  return (
    <div
      data-testid='approval-stock-doc'
      className='flex flex-col gap-4 text-sm'
    >
      <DetailFields
        layout='stack'
        fields={[
          { label: t('stockDocs.columns.docNo'), value: text(snap.docNo) },
          { label: t('stockDocs.fields.docDate'), value: text(snap.docDate) },
          {
            label: t('stockDocs.fields.reason'),
            value: reason === ''
              ? ''
              : t(`stockDocs.reasons.${reason}`, { defaultValue: reason }),
          },
          {
            label: t('stockDocs.columns.warehouse'),
            value: warehouses.join('、'),
          },
          { label: t('stockDocs.fields.createdBy'), value: text(snap.createdByName) },
          { label: t('erp.fields.note'), value: text(snap.remark) },
        ]}
      />
      <div className='flex min-w-0 flex-col gap-2'>
        <h4 className='font-medium'>{t('stockDocs.lines')}</h4>
        <LinesTable<(typeof lines)[number]>
          columns={columns}
          rows={lines}
          getRowId={(line) => line.key}
          emptyMessage={t('stockDocs.noLines')}
        />
      </div>
    </div>
  );
}
