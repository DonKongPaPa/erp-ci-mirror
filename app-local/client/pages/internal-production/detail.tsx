import { useApiClient, usePageBreadcrumb, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link, useParams } from 'react-router';

import { ConfirmDialog } from '#components/erp/confirm';
import {
  DocumentPage,
  DocumentSection,
  DocumentStatusBar,
  DocumentHeaderFields,
  LinesTable,
} from '#components/erp/document';
import type { DetailField } from '#components/erp/detail';
import { useOptionPage } from '#components/erp/options';
import { PendingButton } from '#components/pending-button';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { StatusBadge } from '#components/status-badge';

import { workOrderErrorText } from '../work-orders/model.js';
import { WORK_ORDERS_PATH } from '../work-orders/page-id.js';
import {
  InternalProductionClient,
  type ChildWorkOrder,
  type InternalOrderDetail,
  type InternalOrderLine,
  type IssueInternalOrderInput,
} from './client.js';
import { InternalOrderStatusBadge } from './index.js';
import { IssueOrderDialog } from './issue-dialog.js';
import {
  INTERNAL_PRODUCTION_PATH,
  INTERNAL_PRODUCTION_RESOURCE,
} from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;

interface ItemOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/** 工单当前状态能不能领料 / 退料 / 完工入库；服务端只放行 online 与 completed。 */
const materialActionsOpen = (status: string): boolean =>
  status === 'online' || status === 'completed';

/**
 * RS-MFG-015：内部生产单详情。下达、生产完成两个动作直接调 W3-3 的端点；
 * 领料 / 退料 / 成品入库不在这里新建单据，跳到现成的生产物料与入库页并带出工单。
 */
export default function InternalProductionDetailPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const id = useParams().orderId ?? '';
  const client = useMemo(() => new InternalProductionClient(api), [api]);
  const resource = { type: 'composite' as const, id: INTERNAL_PRODUCTION_RESOURCE };
  const view = useCan({ resource, action: 'view' });
  const issue = useCan({ resource, action: 'issue' });
  const complete = useCan({ resource, action: 'complete' });
  const [order, setOrder] = useState<InternalOrderDetail>();
  const [workOrders, setWorkOrders] = useState<readonly ChildWorkOrder[]>([]);
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState<'issue' | 'complete'>();
  // 每次打开下达弹窗换一个 key，清掉上一次按成品选过的工艺流程。
  const [issueSeq, setIssueSeq] = useState(0);
  const [busy, setBusy] = useState(false);
  const items = useOptionPage<ItemOption>('items', view.can);

  const load = useCallback(async (): Promise<void> => {
    setError(undefined);
    try {
      const detail = await client.detail(id);
      setOrder(detail);
      const children = await client.workOrders(id);
      setWorkOrders(children.items);
    } catch (next) {
      setError(workOrderErrorText(next, t));
    }
  }, [client, id, t]);

  useEffect(() => {
    if (!view.can || view.isPending || id === '') return;
    // 与全站列表/详情同一写法：异步取数，setState 在回调里；卸载后不再落状态。
    let alive = true;
    void (async () => {
      try {
        const detail = await client.detail(id);
        if (!alive) return;
        setOrder(detail);
        const children = await client.workOrders(id);
        if (!alive) return;
        setWorkOrders(children.items);
      } catch (next) {
        if (alive) setError(workOrderErrorText(next, t));
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, id, t, view.can, view.isPending]);

  usePageBreadcrumb([
    { label: t('internalProduction.title'), to: INTERNAL_PRODUCTION_PATH },
    { label: order?.docNo ?? t('internalProduction.detailTitle') },
  ]);

  const run = async (
    action: 'issue' | 'complete',
    body?: IssueInternalOrderInput,
  ): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      if (action === 'issue') {
        const result = await client.issue(id, body);
        toaster.show({
          type: 'success',
          title: t('internalProduction.toasts.issued', {
            count: result.workOrderIds.length,
          }),
        });
      } else {
        await client.complete(id);
        toaster.show({ type: 'success', title: t('internalProduction.toasts.completed') });
      }
      setConfirming(undefined);
      await load();
    } catch (next) {
      setError(workOrderErrorText(next, t));
      setConfirming(undefined);
    } finally {
      setBusy(false);
    }
  };

  const itemName = useCallback(
    (itemId: string): string => {
      const found = (items.items ?? []).find((item) => item.id === itemId);
      return found === undefined ? itemId : `${found.code} ${found.name}`.trim();
    },
    [items.items],
  );

  const lineColumns = useMemo<ColumnDef<InternalOrderLine>[]>(
    () => [
      {
        id: 'section',
        header: t('internalProduction.fields.section'),
        cell: ({ row }) => t(`internalProduction.sections.${row.original.section}`),
      },
      {
        id: 'item',
        header: t('internalProduction.fields.item'),
        cell: ({ row }) => itemName(row.original.itemId),
      },
      {
        id: 'plannedQty',
        header: t('internalProduction.fields.plannedQty'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.plannedQty}</span>
        ),
      },
      {
        id: 'note',
        header: t('internalProduction.fields.note'),
        cell: ({ row }) => row.original.note || DASH,
      },
    ],
    [itemName, t],
  );

  const childColumns = useMemo<ColumnDef<ChildWorkOrder>[]>(
    () => [
      {
        id: 'docNo',
        header: t('workOrders.fields.docNo'),
        cell: ({ row }) => (
          <RecordLink
            to={`${WORK_ORDERS_PATH}/${encodeURIComponent(row.original.id)}`}
          >
            {row.original.docNo}
          </RecordLink>
        ),
      },
      {
        id: 'product',
        header: t('workOrders.fields.product'),
        cell: ({ row }) => `${row.original.product.code} ${row.original.product.name}`,
      },
      {
        id: 'planQty',
        header: t('workOrders.fields.planQty'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.planQty}</span>
        ),
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <StatusBadge
            size='sm'
            tone={
              row.original.status === 'completed'
                ? 'success'
                : row.original.status === 'online'
                  ? 'warning'
                  : 'info'
            }
          >
            {t(`workOrders.status.${row.original.status}`)}
          </StatusBadge>
        ),
      },
      {
        id: 'actions',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => {
          const one = row.original;
          const open = materialActionsOpen(one.status);
          return (
            <RowActions
              label={t('internalProduction.actionsFor', { name: one.docNo })}
              actions={[
                {
                  key: 'issue-material',
                  label: t('internalProduction.actions.issueMaterial'),
                  disabled: !open,
                  render: open ? (
                    <Link
                      to={`/production-issue-docs/new?workOrderId=${encodeURIComponent(one.id)}`}
                    />
                  ) : undefined,
                },
                {
                  key: 'return-material',
                  label: t('internalProduction.actions.returnMaterial'),
                  disabled: !open,
                  render: open ? (
                    <Link
                      to={`/material-return-docs/new?workOrderId=${encodeURIComponent(one.id)}`}
                    />
                  ) : undefined,
                },
                {
                  key: 'receipt',
                  label: t('internalProduction.actions.receipt'),
                  disabled: !open,
                  render: open ? (
                    <Link
                      to={`/inbound-orders/new?reason=production_receipt&workOrderId=${encodeURIComponent(one.id)}`}
                    />
                  ) : undefined,
                },
                {
                  key: 'open-work-order',
                  label: t('internalProduction.actions.openWorkOrder'),
                  render: <Link to={`${WORK_ORDERS_PATH}/${encodeURIComponent(one.id)}`} />,
                },
              ]}
            />
          );
        },
      },
    ],
    [t],
  );

  const fields: DetailField[] = order
    ? [
        { label: t('internalProduction.fields.docNo'), value: order.docNo },
        {
          label: t('internalProduction.fields.demandDate'),
          value: order.demandDate?.slice(0, 10) ?? DASH,
        },
        {
          label: t('internalProduction.fields.productionUser'),
          value: order.productionUser.name || DASH,
        },
        {
          label: t('internalProduction.fields.status'),
          value: <InternalOrderStatusBadge status={order.status} />,
        },
        {
          label: t('internalProduction.fields.remark'),
          value: order.remark || DASH,
          wide: true,
        },
      ]
    : [];

  const openIssueDialog = (): void => {
    setIssueSeq((value) => value + 1);
    setConfirming('issue');
  };

  const actions =
    order?.status === 'draft' && issue.can ? (
      <PendingButton busy={busy} onClick={openIssueDialog}>
        {t('internalProduction.actions.issue')}
      </PendingButton>
    ) : order?.status === 'issued' && complete.can ? (
      <PendingButton busy={busy} onClick={() => setConfirming('complete')}>
        {t('internalProduction.actions.complete')}
      </PendingButton>
    ) : undefined;

  return (
    <>
      <DocumentPage
        title={order?.docNo ?? t('internalProduction.detailTitle')}
        badge={order ? <InternalOrderStatusBadge status={order.status} /> : undefined}
        actions={actions}
        status={
          !view.isPending && !view.can ? (
            <DocumentStatusBar tone='destructive'>{t('erp.errors.denied')}</DocumentStatusBar>
          ) : undefined
        }
      >
        {error ? (
          <p role='alert' className='text-sm text-destructive'>
            {error}
          </p>
        ) : null}
        {order ? (
          <>
            <DocumentSection title={t('internalProduction.sections.header')}>
              <DocumentHeaderFields fields={fields} />
            </DocumentSection>
            <DocumentSection title={t('internalProduction.sections.lines')}>
              <LinesTable<InternalOrderLine>
                columns={lineColumns}
                rows={order.lines}
                getRowId={(line) => line.id}
                emptyMessage={t('internalProduction.linesEmpty')}
              />
            </DocumentSection>
            <DocumentSection title={t('internalProduction.sections.workOrders')}>
              <LinesTable<ChildWorkOrder>
                columns={childColumns}
                rows={workOrders}
                getRowId={(child) => child.id}
                emptyMessage={t('internalProduction.workOrdersEmpty')}
              />
              {order.status === 'draft' ? (
                <p className='pt-3 text-sm text-muted-foreground'>
                  {t('internalProduction.issueHint')}
                </p>
              ) : null}
            </DocumentSection>
          </>
        ) : null}
      </DocumentPage>
      {order ? (
        <IssueOrderDialog
          key={issueSeq}
          open={confirming === 'issue'}
          order={order}
          itemName={itemName}
          busy={busy}
          onCancel={() => setConfirming(undefined)}
          onConfirm={(body) => void run('issue', body)}
        />
      ) : null}
      <ConfirmDialog
        open={confirming === 'complete'}
        title={t('internalProduction.confirm.complete', {
          docNo: order?.docNo ?? '',
        })}
        description={t('internalProduction.confirm.description')}
        confirmLabel={t('internalProduction.actions.complete')}
        busy={busy}
        onCancel={() => setConfirming(undefined)}
        onConfirm={() => {
          if (confirming === 'complete') void run('complete');
        }}
      />
    </>
  );
}
