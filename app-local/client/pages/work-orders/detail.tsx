import { labelOrDash } from '../../lib/display-values.js';
import {
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Link, Outlet, useNavigate, useParams } from 'react-router';
import { ScanLine } from 'lucide-react';

import { ActionGlyph } from '#components/action-glyph';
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
import { Button } from '#components/ui/button';
import { StatusBadge } from '#components/status-badge';

import { formatNumber } from '../orders/model.js';
import { DOC_PRINT_ROUTE_PATH } from '../doc-print/model.js';
import { useListData } from '#hooks/use-list-data';
import { WorkOrdersClient } from './client.js';
import {
  operationTone,
  statusTone,
  workOrderErrorText,
  workOrderActions,
  type WorkOrder,
  type WorkOrderOperation,
} from './model.js';
import { WorkOrderIpqcBlock } from './ipqc-block.js';
import { WorkOrderFqcReceiptBlock } from './fqc-receipt-block.js';
import { WORK_ORDERS_PATH } from './page-id.js';
import {
  PRODUCT_UNITS_PATH,
  PRODUCT_UNITS_RESOURCE,
} from '../product-units/page-id.js';

interface OperationOption {
  readonly id: string;
  readonly defaultWorkCenterId?: string | null;
}
interface WorkCenterOption {
  readonly id: string;
  readonly name: string;
}

type ConfirmAction =
  | { readonly kind: 'workOrder'; readonly action: 'online' | 'complete' | 'close' }
  | { readonly kind: 'copy' }
  | { readonly kind: 'reopen'; readonly operationId: string };

const DASH = <span className='text-muted-foreground'>—</span>;

/** 工单详情：四态徽标、工序累计、锁版摘要与销售订单摘要；操作按状态与动作授权显隐，没有删除。 */
export default function WorkOrderDetailPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const navigate = useNavigate();
  const id = useParams().workOrderId ?? '';
  const client = useMemo(() => new WorkOrdersClient(api), [api]);
  const view = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'view',
  });
  const operate = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'operate',
  });
  // RS-MFG-012：复制要 create 与 view 两个动作；没有 create 的人看不到复制按钮。
  const create = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'create',
  });
  // R-092：生成单台码是写动作，两个入口都只给持 generate 的人；数量读列表的 total。
  const generate = useCan({
    resource: PRODUCT_UNITS_RESOURCE,
    action: 'generate',
  });
  const [unitCount, setUnitCount] = useState<number>();
  const record = useListData<WorkOrder>(`work-orders/${encodeURIComponent(id)}`, {
    active: view.can && !view.isPending,
  });
  const workOrder = record.data;

  useEffect(() => {
    if (!generate.can || generate.isPending || id === '') return;
    const controller = new AbortController();
    void api
      .request<{ total: number }>({
        path: `product-units?workOrderId=${encodeURIComponent(id)}&page=1&pageSize=1`,
        signal: controller.signal,
      })
      .then((page) => {
        if (!controller.signal.aborted) setUnitCount(page.total);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, generate.can, generate.isPending, id]);
  // 服务端工序摘要不带工作中心；按工序的默认工作中心补一列名字，取不到就是「—」。
  const operationOptions = useOptionPage<OperationOption>('operations', view.can);
  const workCenters = useOptionPage<WorkCenterOption>('work-centers', view.can);
  const [confirm, setConfirm] = useState<ConfirmAction>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  usePageBreadcrumb([
    { label: t('workOrders.title'), to: WORK_ORDERS_PATH },
    { label: workOrder?.docNo ?? t('workOrders.detailTitle') },
  ]);

  const run = useCallback(
    async (target: ConfirmAction): Promise<void> => {
      setBusy(true);
      setActionError(undefined);
      try {
        if (target.kind === 'workOrder') {
          await client.operate(id, target.action);
          toaster.show({
            type: 'success',
            title: t(`workOrders.toasts.${target.action}`),
          });
        } else if (target.kind === 'copy') {
          // RS-MFG-012：复制成功后跳到新工单；新单从零开始，报工与良品数都是 0。
          const copy = await client.copy(id);
          setConfirm(undefined);
          setBusy(false);
          toaster.show({
            type: 'success',
            title: t('workOrders.toasts.copy', { docNo: copy.docNo }),
          });
          void navigate(`${WORK_ORDERS_PATH}/${encodeURIComponent(copy.id)}`);
          return;
        } else {
          await client.reopen(id, target.operationId);
          toaster.show({ type: 'success', title: t('workOrders.toasts.reopen') });
        }
        setConfirm(undefined);
        record.reload();
      } catch (error) {
        // 失败时保留确认框：错误以 role='alert' 渲染在框内，用户看得到被拒的原因，也能直接取消或重试。
        setActionError(workOrderErrorText(error, t));
      } finally {
        setBusy(false);
      }
    },
    [client, id, navigate, record, t, toaster],
  );

  const qty = useCallback(
    (value: number): ReactNode => (
      <span className='tabular-nums'>{formatNumber(value, locale)}</span>
    ),
    [locale],
  );
  const workCenterOf = useCallback(
    (operationId: string): string => {
      const operation = (operationOptions.items ?? []).find(
        (one) => one.id === operationId,
      );
      const centerId = operation?.defaultWorkCenterId;
      if (!centerId) return '';
      return (
        (workCenters.items ?? []).find((one) => one.id === centerId)?.name ??
        ''
      );
    },
    [operationOptions.items, workCenters.items],
  );

  const columns = useMemo<ColumnDef<WorkOrderOperation>[]>(
    () => [
      {
        id: 'operation',
        header: t('workOrders.operation.fields.name'),
        cell: ({ row }) => (
          <span className='flex min-w-0 flex-col'>
            <span className='font-medium tabular-nums'>
              {labelOrDash(row.original.operation?.code, labelOrDash(row.original.operationId))}
            </span>
            <span className='wrap-anywhere'>
              {row.original.operation?.name ?? ''}
            </span>
          </span>
        ),
      },
      {
        id: 'workCenter',
        header: t('workOrders.operation.fields.workCenter'),
        cell: ({ row }) => workCenterOf(row.original.operationId) || DASH,
      },
      {
        id: 'planQty',
        header: t('workOrders.operation.fields.planQty'),
        cell: ({ row }) => qty(row.original.planQty),
      },
      {
        id: 'goodQty',
        header: t('workOrders.operation.fields.goodQty'),
        cell: ({ row }) => qty(row.original.goodQty),
      },
      {
        id: 'badQty',
        header: t('workOrders.operation.fields.badQty'),
        cell: ({ row }) => qty(row.original.badQty),
      },
      {
        id: 'reopenCount',
        header: t('workOrders.operation.fields.reopenCount'),
        cell: ({ row }) => qty(row.original.reopenCount),
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <StatusBadge size='sm' tone={operationTone(row.original.status)}>
            {t(`workOrders.operation.status.${row.original.status}`)}
          </StatusBadge>
        ),
      },
    ],
    [t, qty, workCenterOf],
  );

  const status: ReactNode =
    !view.isPending && !view.can ? (
      <DocumentStatusBar tone='destructive'>
        {t('erp.errors.denied')}
      </DocumentStatusBar>
    ) : !workOrder ? (
      <DocumentStatusBar tone='destructive'>
        {record.error !== undefined ? (
          workOrderErrorText(record.error, t)
        ) : (
          <p role='status'>{t('status.loading')}</p>
        )}
      </DocumentStatusBar>
    ) : (
      <DocumentStatusBar tone={statusTone(workOrder.status) === 'neutral' ? 'neutral' : 'info'}>
        {t(`workOrders.status.${workOrder.status}`)}
      </DocumentStatusBar>
    );

  const fields: (DetailField | false)[] = workOrder
    ? [
        { label: t('workOrders.fields.docNo'), value: workOrder.docNo },
        {
          label: t('workOrders.fields.salesOrder'),
          value: workOrder.salesOrder?.orderNo ?? DASH,
        },
        {
          label: t('workOrders.fields.salesOrderDate'),
          value: workOrder.salesOrder?.orderDate?.slice(0, 10) ?? DASH,
        },
        {
          label: t('workOrders.fields.product'),
          value: `${workOrder.product.code} ${workOrder.product.name}`,
        },
        { label: t('workOrders.fields.planQty'), value: qty(workOrder.planQty) },
        {
          label: t('workOrders.fields.demandDate'),
          value: workOrder.demandDate?.slice(0, 10) ?? DASH,
        },
        {
          label: t('workOrders.fields.lockedBom'),
          value: `${workOrder.lockedBom.docNo || '—'} / ${workOrder.lockedBomVersion ?? '—'}`,
        },
        {
          label: t('workOrders.fields.effectiveFrom'),
          value: workOrder.lockedBom.effectiveFrom?.slice(0, 10) ?? DASH,
        },
        {
          label: t('workOrders.fields.priority'),
          value: workOrder.priority || DASH,
        },
                {
          label: t('workOrders.fields.remark'),
          value: workOrder.remark || DASH,
          wide: true,
        },
      ]
    : [];

  const actions = workOrder
    ? workOrderActions(workOrder.status).map((action) => ({
        key: action,
        label: t(`workOrders.actions.${action}`),
        node: (
          <PendingButton
            key={action}
            variant={action === 'close' ? 'outline' : 'default'}
            busy={busy}
            action={action === 'complete' ? 'post' : undefined}
            onClick={() => setConfirm({ kind: 'workOrder', action })}
          >
            {t(`workOrders.actions.${action}`)}
          </PendingButton>
        ),
      }))
    : [];
  // RS-MFG-012：复制不随四态变化（已关闭的服务端会拒绝），只看 create + view。
  const showCopy = Boolean(workOrder) && create.can && view.can;
  const confirmLabel = (() => {
    if (confirm === undefined) return '';
    if (confirm.kind === 'reopen') return t('workOrders.actions.reopenConfirm');
    if (confirm.kind === 'copy') return t('workOrders.actions.copyConfirm');
    return t(`workOrders.actions.${confirm.action}Confirm`);
  })();
  const confirmTitle = (() => {
    if (confirm === undefined) return '';
    if (confirm.kind === 'reopen')
      return t('workOrders.confirm.reopen', { docNo: workOrder?.docNo ?? '' });
    if (confirm.kind === 'copy')
      return t('workOrders.confirm.copy', { docNo: workOrder?.docNo ?? '' });
    return t(`workOrders.confirm.${confirm.action}`, {
      docNo: workOrder?.docNo ?? '',
    });
  })();

  return (
    <>
      <DocumentPage
        title={workOrder?.docNo ?? t('workOrders.detailTitle')}
        correction={
          workOrder
            ? { docType: 'internalProductionOrders', docId: workOrder.id, editable: false }
            : undefined
        }
        badge={
          workOrder ? (
            <StatusBadge size='sm' tone={statusTone(workOrder.status)}>
              {t(`workOrders.status.${workOrder.status}`)}
            </StatusBadge>
          ) : undefined
        }
        status={status}
        actions={
          workOrder ||
          (operate.can && actions.length > 0) ||
          showCopy ? (
            <>
              {operate.can
                ? actions.map((one) => one.node)
                : null}
              {showCopy ? (
                <PendingButton
                  variant='outline'
                  busy={busy}
                  onClick={() => setConfirm({ kind: 'copy' })}
                >
                  {t('workOrders.actions.copy')}
                </PendingButton>
              ) : null}
              {/* RS-MFG-012：打印走 doc-print 的只读版式，沿用 workOrders.view。 */}
              {workOrder ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={DOC_PRINT_ROUTE_PATH
                        .replace(':docType', 'work-order')
                        .replace(':docNo', encodeURIComponent(workOrder.docNo))}
                    />
                  }
                >
                  {t('workOrders.actions.print')}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {workOrder ? (
          <>
            <DocumentSection title={t('workOrders.sections.header')}>
              <DocumentHeaderFields fields={fields} />
            </DocumentSection>
            <DocumentSection title={t('workOrders.sections.operations')}>
              <LinesTable<WorkOrderOperation>
                columns={columns}
                rows={workOrder.operations ?? []}
                getRowId={(row) => row.id}
                emptyMessage={t('workOrders.operations.empty')}
              />
              {workOrder.status === 'online' && operate.can ? (
                <div className='flex flex-wrap gap-2 pt-3'>
                  {(workOrder.operations ?? [])
                    .filter((op) => op.status === 'completed')
                    .map((op) => (
                      <Button
                        key={op.id}
                        variant='outline'
                        size='sm'
                        aria-label={t('workOrders.actions.reopen')}
                        disabled={busy}
                        onClick={() =>
                          setConfirm({ kind: 'reopen', operationId: op.operationId })
                        }
                      >
                        <ActionGlyph action='review' />
                        {t('workOrders.actions.reopen')} ·{' '}
                        {labelOrDash(op.operation?.code, labelOrDash(op.operationId))}
                      </Button>
                    ))}
                </div>
              ) : null}
            </DocumentSection>
            <WorkOrderIpqcBlock workOrderId={id} workOrder={workOrder} />
            <WorkOrderFqcReceiptBlock
              workOrder={workOrder}
              onDone={() => record.reload()}
            />
            {generate.can ? (
              <DocumentSection title={t('productUnits.title')}>
                <div className='flex flex-wrap items-center gap-3'>
                  <Button
                    nativeButton={false}
                    render={
                      <Link
                        to={`${PRODUCT_UNITS_PATH}?workOrderId=${encodeURIComponent(id)}&generate=1`}
                      />
                    }
                  >
                    <ActionGlyph action='create' />
                    {t('productUnits.actions.generate')}
                  </Button>
                  <Button
                    variant='outline'
                    nativeButton={false}
                    render={
                      <Link
                        to={`${PRODUCT_UNITS_PATH}?workOrderId=${encodeURIComponent(id)}`}
                      />
                    }
                  >
                    <ScanLine data-icon='inline-start' aria-hidden='true' />
                    {t('workOrders.actions.viewProductUnits')}
                  </Button>
                  <span className='text-sm text-muted-foreground'>
                    {t('workOrders.fields.productUnitCount', {
                      count: unitCount ?? 0,
                    })}
                  </span>
                </div>
              </DocumentSection>
            ) : null}
          </>
        ) : null}
      </DocumentPage>
      <ConfirmDialog
        open={confirm !== undefined}
        title={confirmTitle}
        description={t('workOrders.confirm.description')}
        confirmLabel={confirmLabel}
        busy={busy}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        onCancel={() => {
          setConfirm(undefined);
          setActionError(undefined);
        }}
        onConfirm={() => {
          if (confirm !== undefined) void run(confirm);
        }}
      />
      <Outlet />
    </>
  );
}
