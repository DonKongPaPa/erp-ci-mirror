/* eslint-disable react-refresh/only-export-components -- 这个文件给审批注册表提供一个渲染函数，只读视图的组件与它放在一起 */
import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { type ReactElement } from 'react';
import { Link, useLocation } from 'react-router';

import { DetailFields } from '#components/erp/detail';
import { LinesTable } from '#components/erp/document';
import { Button } from '#components/ui/button';

import { formatAmount, formatNumber } from '../orders/model.js';
import type {
  ApprovalDetail,
  ApprovalDocumentLine,
} from '../approvals/client.js';
import { Dash } from './fields.js';

interface RequestSnapshot {
  readonly docNo?: unknown;
  readonly requestDate?: unknown;
  readonly requiredDate?: unknown;
  readonly department?: unknown;
  readonly requester?: unknown;
  readonly projectLabel?: unknown;
  readonly projectCode?: unknown;
  readonly customText1?: unknown;
  readonly customText2?: unknown;
  readonly description?: unknown;
  readonly totalQty?: unknown;
  readonly estimatedTotal?: unknown;
  // R-130 第一片：快照里的来源销售订单单号（只有单号）。
  readonly salesOrderNo?: unknown;
}

const text = (value: unknown): string =>
  value === null || value === undefined || value === ''
    ? ''
    : typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : '';

const num = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;

/**
 * 审批详情里的请购单页签：表头与明细都优先读提交快照。明细由审批端点按自己授权回包，
 * 旧审批的快照没带行时端点回落到当前原单并标 live，这里给出「不是提交时内容」的提示。
 */
export function renderPurchaseRequestApprovalTab(
  detail: ApprovalDetail,
): ReactElement {
  return <PurchaseRequestApprovalContent detail={detail} />;
}

function PurchaseRequestApprovalContent({
  detail,
}: {
  readonly detail: ApprovalDetail;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const round =
    detail.rounds.find((item) => item.round === detail.currentRound) ??
    detail.rounds.at(-1);
  const dictionaries = useItemDictionaries(true);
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
          <span className='font-medium tabular-nums'>
            {row.original.itemCode}
          </span>
          <span className='wrap-anywhere'>{row.original.itemName}</span>
        </span>
      ),
    },
    {
      id: 'unit',
      header: t('purchaseRequests.fields.unit'),
      cell: ({ row }) => unitName(dictionaries.data, row.original.unitCode),
    },
    {
      id: 'qty',
      meta: { mobile: 'field', card: 'keep' as const },
      header: t('purchaseRequests.fields.qty'),
      cell: ({ row }) => formatNumber(row.original.qty, locale),
    },
    {
      id: 'expectedPrice',
      meta: { mobile: 'field', card: 'keep' as const },
      header: t('purchaseRequests.fields.expectedPrice'),
      cell: ({ row }) =>
        row.original.expectedPrice === null ? (
          <Dash />
        ) : (
          formatAmount(row.original.expectedPrice, locale)
        ),
    },
    {
      id: 'expectedAmount',
      meta: { mobile: 'field', card: 'keep' as const },
      header: t('purchaseRequests.fields.expectedAmount'),
      cell: ({ row }) =>
        row.original.expectedAmount === null ? (
          <Dash />
        ) : (
          formatAmount(row.original.expectedAmount, locale)
        ),
    },
  ];

  return (
    <div data-testid='approval-purchase-request' className='flex flex-col gap-4 text-sm'>
      <DetailFields
        layout='stack'
        fields={[
          { label: t('purchaseRequests.fields.docNo'), value: text(snap.docNo) },
          {
            label: t('purchaseRequests.fields.requestDate'),
            value: text(snap.requestDate),
          },
          {
            label: t('purchaseRequests.fields.requiredDate'),
            value: text(snap.requiredDate) || t('purchaseRequests.notFilled'),
          },
          {
            label: t('purchaseRequests.fields.department'),
            value: text(department?.name),
          },
          {
            label: t('purchaseRequests.fields.requester'),
            value: text(requester?.name),
          },
          ...(text(snap.projectLabel) === '' && text(snap.projectCode) === ''
            ? []
            : [
                {
                  label: t('purchaseRequests.fields.project'),
                  value: text(snap.projectLabel) || text(snap.projectCode),
                },
              ]),
          ...(text(snap.customText1) === ''
            ? []
            : [
                {
                  label: t('purchaseRequests.fields.customText1'),
                  value: text(snap.customText1),
                },
              ]),
          ...(text(snap.customText2) === ''
            ? []
            : [
                {
                  label: t('purchaseRequests.fields.customText2'),
                  value: text(snap.customText2),
                },
              ]),
          {
            label: t('purchaseRequests.fields.description'),
            value: text(snap.description),
          },
          ...(text(snap.salesOrderNo) === ''
            ? []
            : [{
                label: t('purchaseRequests.fields.sourceSalesOrderLabel'),
                value: text(snap.salesOrderNo),
              }]),
          {
            label: t('purchaseRequests.fields.totalQty'),
            value:
              num(snap.totalQty) === null
                ? ''
                : formatNumber(num(snap.totalQty)!, locale),
          },
          {
            label: t('purchaseRequests.fields.estimatedTotal'),
            value:
              num(snap.estimatedTotal) === null
                ? ''
                : formatAmount(num(snap.estimatedTotal)!, locale),
          },
        ]}
      />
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
      {/* 操作在卡片右下角；打开的是预览抽屉（子路由浮层），不再整页跳走。 */}
      <div className='flex justify-end'>
        <Button
          variant='outline'
          size='sm'
          nativeButton={false}
          render={<Link to={`preview${location.search}`} />}
        >
          {t('purchaseRequests.actions.openRequest')}
        </Button>
      </div>
    </div>
  );
}
