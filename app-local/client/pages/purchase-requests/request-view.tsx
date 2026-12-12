/* eslint-disable react-refresh/only-export-components -- 列定义与只读视图的组件放同一份：单据详情页与审批预览抽屉共用，不另拆文件 */
import { unitName, useItemDictionaries, ItemDictionaries } from '../items/dictionaries.js';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router';

import { DocumentHeaderFields, LinesTable } from '#components/erp/document';
import type { DetailField } from '#components/erp/detail';
import { TableCell } from '#components/ui/table';
import type { Translate } from '#components/erp/messages';

import { formatAmount, formatNumber } from '../orders/model.js';
import type { PurchaseRequest, RequestLine } from './client.js';
import { Dash } from './fields.js';

/** 数量最多四位小数、金额至少两位；服务端没算出来的合计画「—」，不当成 0。 */
function number(value: number | null, locale: string): ReactNode {
  return value === null || value === undefined ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatNumber(value, locale)}</span>
  );
}

function money(value: number | null, locale: string, t: Translate): ReactNode {
  return value === null || value === undefined ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>
      {t('purchaseRequests.money', { amount: formatAmount(value, locale) })}
    </span>
  );
}

/**
 * 请购单明细表的列定义，一处维护：单据详情页与审批的「打开单据」预览抽屉共用。
 */
export function purchaseRequestLineColumns(
  t: Translate,
  locale: string,
  dictionaries: ItemDictionaries | undefined,
): ColumnDef<RequestLine>[] {
  return [
    {
      id: 'index',
      header: '#',
      cell: ({ row }) => (
        <span className='text-muted-foreground tabular-nums'>
          {row.index + 1}
        </span>
      ),
    },
    {
      id: 'item',
      header: t('purchaseRequests.fields.item'),
      cell: ({ row }) => (
        <span className='flex min-w-0 flex-col'>
          <span className='font-medium tabular-nums'>
            {row.original.item.code}
          </span>
          <span className='wrap-anywhere'>{row.original.item.name}</span>
          {row.original.item.spec ? (
            <span className='wrap-anywhere text-muted-foreground'>
              {row.original.item.spec}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      id: 'unit',
      header: t('purchaseRequests.fields.unit'),
      cell: ({ row }) => unitName(dictionaries, row.original.item.unitCode) || <Dash />,
    },
    {
      id: 'qty',
      header: t('purchaseRequests.fields.qty'),
      cell: ({ row }) => number(row.original.qty, locale),
    },
    {
      id: 'expectedPrice',
      header: t('purchaseRequests.fields.expectedPrice'),
      cell: ({ row }) => money(row.original.expectedPrice, locale, t),
    },
    {
      id: 'expectedAmount',
      header: t('purchaseRequests.fields.expectedAmount'),
      cell: ({ row }) => money(row.original.expectedAmount, locale, t),
    },
  ];
}

/**
 * 请购单明细表（含表尾合计），一处维护：详情页与审批的预览抽屉共用。
 */
export function PurchaseRequestLines({
  request,
}: {
  readonly request: PurchaseRequest;
}): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const { locale } = useLocale();
  const columns = purchaseRequestLineColumns(t, locale, dictionaries.data);
  return (
    <LinesTable<RequestLine>
      columns={columns}
      rows={request.lines}
      getRowId={(line) => line.id}
      totals={
        <>
          <TableCell
            colSpan={columns.length - 3}
            className='text-right font-medium'
          >
            {t('purchaseRequests.fields.totalQty')}
          </TableCell>
          <TableCell
            className='text-right font-medium'
            data-testid='request-total-qty'
          >
            {number(request.totalQty, locale)}
          </TableCell>
          <TableCell className='text-right font-medium'>
            {t('purchaseRequests.fields.estimatedTotal')}
          </TableCell>
          <TableCell
            className='text-right font-medium'
            data-testid='request-estimated-total'
          >
            {money(request.estimatedTotal, locale, t)}
          </TableCell>
        </>
      }
      emptyMessage={t('purchaseRequests.form.linesEmpty')}
    />
  );
}

/**
 * 请购单的表头只读字段，一处维护：单据详情页与审批的「打开单据」预览抽屉共用
 * 同一份字段清单。`withRecordLinks` 为 false（预览抽屉里）时不带「打开审批 /
 * 打开采购订单」两行链接 —— 预览要留在审批页的上下文里，不把人从当前审批引走。
 */
export function PurchaseRequestHeaderFields({
  request,
  withRecordLinks = true,
}: {
  readonly request: PurchaseRequest;
  readonly withRecordLinks?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const fields: (DetailField | false)[] = [
    {
      label: t('purchaseRequests.fields.requestDate'),
      value: request.requestDate,
    },
    {
      label: t('purchaseRequests.fields.department'),
      value: request.department.name,
    },
    {
      label: t('purchaseRequests.fields.requester'),
      value: request.requester.name,
    },
    {
      label: t('purchaseRequests.fields.project'),
      value: request.projectLabel ?? request.projectCode,
    },
    {
      label: t('purchaseRequests.fields.customText1'),
      value: request.customText1,
    },
    {
      label: t('purchaseRequests.fields.customText2'),
      value: request.customText2,
    },
    {
      label: t('purchaseRequests.fields.description'),
      value: request.description,
      wide: true,
    },
    withRecordLinks && request.approvalId
      ? {
          label: t('purchaseRequests.fields.approval'),
          value: (
            <Link to={`/approvals/${request.approvalId}`}>
              {t('purchaseRequests.actions.openApproval')}
            </Link>
          ),
        }
      : false,
    withRecordLinks && request.convertedOrderId
      ? {
          label: t('purchaseRequests.fields.convertedOrder'),
          value: (
            <Link to={`/purchase-orders/${request.convertedOrderId}`}>
              {t('purchaseRequests.actions.openOrder')}
            </Link>
          ),
        }
      : false,
  ];
  return <DocumentHeaderFields fields={fields} />;
}
