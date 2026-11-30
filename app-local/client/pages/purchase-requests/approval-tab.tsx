/* eslint-disable react-refresh/only-export-components -- 这个文件给审批注册表提供一个渲染函数，只读视图的组件与它放在一起 */
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { type ReactElement } from 'react';
import { Link } from 'react-router';

import { LinesTable } from '#components/erp/document';
import { Button } from '#components/ui/button';

import { formatAmount, formatNumber } from '../orders/model.js';
import type { ApprovalDetail, ApprovalDocumentLine } from '../approvals/client.js';
import { Dash } from './fields.js';

interface RequestSnapshot {
  readonly docNo?: unknown;
  readonly requestDate?: unknown;
  readonly department?: unknown;
  readonly requester?: unknown;
  readonly projectLabel?: unknown;
  readonly projectCode?: unknown;
  readonly customText1?: unknown;
  readonly customText2?: unknown;
  readonly description?: unknown;
  readonly totalQty?: unknown;
  readonly estimatedTotal?: unknown;
}

const text = (value: unknown): string =>
  value === null || value === undefined || value === ''
    ? ''
    : typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : '';

const num = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;

function Field({
  label,
  value,
}: {
  readonly label: string;
  readonly value: ReactElement | string;
}): ReactElement {
  return (
    <div className='contents'>
      <dt className='font-medium text-muted-foreground'>{label}</dt>
      <dd className='break-words'>{value || <Dash />}</dd>
    </div>
  );
}

/**
 * 审批详情里的请购单页签：表头与明细都优先读提交快照。明细由审批端点按自己授权回包，
 * 旧审批的快照没带行时端点回落到当前原单并标 live，这里给出「不是提交时内容」的提示。
 */
export function renderPurchaseRequestApprovalTab(detail: ApprovalDetail): ReactElement {
  return <PurchaseRequestApprovalContent detail={detail} />;
}

function PurchaseRequestApprovalContent({
  detail,
}: {
  readonly detail: ApprovalDetail;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const round =
    detail.rounds.find((item) => item.round === detail.currentRound) ??
    detail.rounds.at(-1);
  const snap = (round?.snapshot ?? {}) as RequestSnapshot;
  const department = snap.department as { name?: unknown } | undefined;
  const requester = snap.requester as { name?: unknown } | undefined;
  const lines = detail.documentLines ?? [];
  const columns: ColumnDef<ApprovalDocumentLine>[] = [
    {
      id: 'item',
      header: t('purchaseRequests.fields.item'),
      cell: ({ row }) => (
        <span className='flex min-w-0 flex-col'>
          <span className='font-medium tabular-nums'>{row.original.itemCode}</span>
          <span className='wrap-anywhere'>{row.original.itemName}</span>
        </span>
      ),
    },
    {
      id: 'unit',
      header: t('purchaseRequests.fields.unit'),
      cell: ({ row }) => row.original.unitCode,
    },
    {
      id: 'qty',
      header: t('purchaseRequests.fields.qty'),
      cell: ({ row }) => formatNumber(row.original.qty, locale),
    },
    {
      id: 'expectedPrice',
      header: t('purchaseRequests.fields.expectedPrice'),
      cell: ({ row }) =>
        row.original.expectedPrice === null
          ? <Dash />
          : formatAmount(row.original.expectedPrice, locale),
    },
    {
      id: 'expectedAmount',
      header: t('purchaseRequests.fields.expectedAmount'),
      cell: ({ row }) =>
        row.original.expectedAmount === null
          ? <Dash />
          : formatAmount(row.original.expectedAmount, locale),
    },
  ];

  return (
    <div data-testid='approval-purchase-request' className='flex flex-col gap-4 text-sm'>
      <div>
        <Button
          variant='outline'
          size='sm'
          nativeButton={false}
          render={<Link to={`/purchase-requests/${detail.dataKey}`} />}
        >
          {t('purchaseRequests.actions.openRequest')}
        </Button>
      </div>
      <dl className='grid grid-cols-2 gap-x-4 gap-y-2'>
        <Field label={t('purchaseRequests.fields.docNo')} value={text(snap.docNo)} />
        <Field label={t('purchaseRequests.fields.requestDate')} value={text(snap.requestDate)} />
        <Field label={t('purchaseRequests.fields.department')} value={text(department?.name)} />
        <Field label={t('purchaseRequests.fields.requester')} value={text(requester?.name)} />
        <Field
          label={t('purchaseRequests.fields.project')}
          value={text(snap.projectLabel) || text(snap.projectCode)}
        />
        <Field label={t('purchaseRequests.fields.customText1')} value={text(snap.customText1)} />
        <Field label={t('purchaseRequests.fields.customText2')} value={text(snap.customText2)} />
        <Field label={t('purchaseRequests.fields.description')} value={text(snap.description)} />
        <Field
          label={t('purchaseRequests.fields.totalQty')}
          value={num(snap.totalQty) === null ? '' : formatNumber(num(snap.totalQty)!, locale)}
        />
        <Field
          label={t('purchaseRequests.fields.estimatedTotal')}
          value={
            num(snap.estimatedTotal) === null
              ? ''
              : formatAmount(num(snap.estimatedTotal)!, locale)
          }
        />
      </dl>
      <div className='flex min-w-0 flex-col gap-2'>
        <h4 className='font-medium'>{t('purchaseRequests.fields.lines')}</h4>
        {detail.documentLinesSource === 'live' ? (
          <p role='status' className='text-xs text-muted-foreground'>
            {t('approvals.detail.liveLinesHint')}
          </p>
        ) : null}
        <LinesTable<ApprovalDocumentLine>
          columns={columns}
          rows={lines}
          getRowId={(line) => line.itemCode}
          emptyMessage={t('purchaseRequests.form.linesEmpty')}
        />
      </div>
    </div>
  );
}
