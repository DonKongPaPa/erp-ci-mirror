import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import {
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import { Link, Outlet, useLocation, useParams, useResolvedPath } from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  DocumentHeaderFields,
  DocumentPage,
  DocumentSection,
  DocumentStatusBar,
  LinesTable,
} from '#components/erp/document';
import type { DetailField } from '#components/erp/detail';
import { errorText } from '#components/erp/messages';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';

import { useAncestorSearch } from '../../routing/route-context.js';
import { formatQty } from '../stock/format.js';
import {
  OutsourcingClient,
  type GeneratedDoc,
  type OutsourceLine,
} from './client.js';
import { Dash, Money, OutsourceStatusBadge } from './fields.js';
import { ruleMessage } from './model.js';
import { OUTSOURCING_LIST_KEYS, OUTSOURCING_RESOURCE } from './page-id.js';
import { useOutsourcing } from './record.js';

/** 一张委外单的详情：两区明细、生成的领料出库单、按动作显隐的完成与作废。 */
export default function OutsourcingDetailPage(): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const id = useParams().orderId ?? '';
  const client = useMemo(() => new OutsourcingClient(api), [api]);
  const view = useCan({ resource: OUTSOURCING_RESOURCE, action: 'view' });
  const update = useCan({ resource: OUTSOURCING_RESOURCE, action: 'update' });
  const feeView = useCan({ resource: OUTSOURCING_RESOURCE, action: 'feeView' });
  const completeAction = useCan({ resource: OUTSOURCING_RESOURCE, action: 'complete' });
  const voiding = useCan({ resource: OUTSOURCING_RESOURCE, action: 'void' });
  const record = useOutsourcing(id, view.can);
  const order = record.data;
  const [issueDoc, setIssueDoc] = useState<GeneratedDoc>();
  const [receiptDocId, setReceiptDocId] = useState<string>();
  const [voidOpen, setVoidOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  const owner = useResolvedPath('..').pathname;
  usePageBreadcrumb([
    {
      label: t('navigation.outsourcingOrders'),
      to: {
        pathname: owner,
        search: useAncestorSearch(owner, OUTSOURCING_LIST_KEYS),
      },
    },
    { label: order?.docNo ?? t('outsourcing.detailTitle') },
  ]);

  /** 服务端没有按委外单反查库存单的端点，用既有列表端点按来源过滤出领料出库单。 */
  const partnerId = order?.partner.id;
  const orderId = order?.id;
  const canView = view.can;
  const reloadIssue = useCallback(() => {
    if (!partnerId || !orderId || !canView) return;
    void (async () => {
      try {
        const result = await client.generatedDocs(partnerId, 'out');
        const found = result.items.find(
          (doc) => doc.sourceType === 'outsourcingOrder' && doc.sourceId === orderId,
        );
        setIssueDoc(found);
      } catch {
        // 库存单据读不到就不放链接，详情本身照常显示。
      }
    })();
  }, [client, partnerId, orderId, canView]);
  useEffect(() => {
    reloadIssue();
  }, [reloadIssue]);

  const runComplete = async (): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      const result = await client.complete(id);
      setReceiptDocId(result.receiptDocId);
      toaster.show({ type: 'success', title: t('outsourcing.toasts.completed') });
      record.reload();
      reloadIssue();
    } catch (error) {
      setActionError(ruleMessage(error, t));
    } finally {
      setBusy(false);
    }
  };

  const runVoid = async (reason: string): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.void(id, reason);
      toaster.show({
        type: 'success',
        title: t('outsourcing.toasts.voided', { docNo: order?.docNo ?? '' }),
      });
      setVoidOpen(false);
      record.reload();
    } catch (error) {
      setActionError(ruleMessage(error, t));
      setVoidOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<OutsourceLine>[]>(
    () => [
      {
        id: 'index',
        header: '#',
        cell: ({ row }) => (
          <span className='text-muted-foreground tabular-nums'>{row.index + 1}</span>
        ),
      },
      {
        id: 'item',
        header: t('outsourcing.fields.item'),
        cell: ({ row }) => (
          <span className='flex min-w-0 flex-col'>
            <span className='font-medium tabular-nums'>{row.original.item.code}</span>
            <span className='wrap-anywhere'>{row.original.item.name}</span>
          </span>
        ),
      },
      {
        id: 'batchNo',
        header: t('outsourcing.fields.batchNo'),
        cell: ({ row }) => row.original.batchNo || <Dash />,
      },
      {
        id: 'qty',
        header: t('outsourcing.fields.qty'),
        cell: ({ row }) => (
          <span className='text-right tabular-nums'>
            {formatQty(row.original.qty, locale)} {unitName(dictionaries.data, row.original.item.unitCode)}
          </span>
        ),
      },
      {
        id: 'note',
        header: t('outsourcing.fields.note'),
        cell: ({ row }) => row.original.note || <Dash />,
      },
    ],
    [ t, locale, dictionaries.data ],
  );

  let status: ReactElement;
  if (!view.isPending && !view.can)
    status = <DocumentStatusBar tone='destructive'>{t('erp.errors.denied')}</DocumentStatusBar>;
  else if (!order)
    status = (
      <DocumentStatusBar tone='destructive'>
        {record.error !== undefined ? (
          errorText(record.error, t)
        ) : (
          <p role='status'>{t('status.loading')}</p>
        )}
      </DocumentStatusBar>
    );
  else
    status = (
      <DocumentStatusBar tone={order.status === 'void' ? 'destructive' : 'neutral'}>
        {t(`outsourcing.statusBar.${order.status}`)}
      </DocumentStatusBar>
    );

  const base = `/outsourcing-orders/${encodeURIComponent(order?.id ?? id)}`;
  const fields: (DetailField | false)[] = order
    ? [
        { label: t('outsourcing.fields.recordDate'), value: order.recordDate },
        { label: t('outsourcing.fields.partner'), value: order.partner.name },
        {
          label: t('outsourcing.fields.sourceWarehouse'),
          value: order.sourceWarehouse.name,
        },
        {
          label: t('outsourcing.fields.targetWarehouse'),
          value: order.targetWarehouse.name,
        },
        ...(feeView.can && order.processingFee !== undefined
          ? [
              {
                label: t('outsourcing.fields.processingFee'),
                value: <Money value={order.processingFee} />,
              },
            ]
          : []),
        { label: t('outsourcing.fields.remark'), value: order.remark, wide: true },
      ]
    : [];

  return (
    <>
      <DocumentPage
        title={order?.docNo ?? t('outsourcing.detailTitle')}
        badge={order ? <OutsourceStatusBadge status={order.status} /> : undefined}
        status={status}
        actions={
          order ? (
            <>
              {order.status === 'draft' && update.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to={{ pathname: `${base}/edit`, search: location.search }} />}
                >
                  {t('erp.actions.edit')}
                </Button>
              ) : null}
              {order.status === 'issued' && completeAction.can ? (
                <PendingButton busy={busy} action='post' onClick={() => void runComplete()}>
                  {t('outsourcing.actions.complete')}
                </PendingButton>
              ) : null}
              {order.status === 'draft' && voiding.can ? (
                <Button variant='outline' disabled={busy} onClick={() => setVoidOpen(true)}>
                  <ActionGlyph action='void' />
                  {t('outsourcing.actions.void')}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {order ? (
          <>
            <DocumentSection title={t('outsourcing.form.header')}>
              <DocumentHeaderFields fields={fields} />
            </DocumentSection>
            <DocumentSection title={t('outsourcing.lines.product')}>
              <LinesTable
                columns={columns}
                rows={order.productLines}
                getRowId={(line) => line.id}
                emptyMessage={t('outsourcing.lines.empty')}
              />
            </DocumentSection>
            <DocumentSection title={t('outsourcing.lines.material')}>
              <LinesTable
                columns={columns}
                rows={order.materialLines}
                getRowId={(line) => line.id}
                emptyMessage={t('outsourcing.lines.empty')}
              />
            </DocumentSection>
            <DocumentSection title={t('outsourcing.generated.title')}>
              <div className='flex flex-col gap-2'>
                <div>
                  <span className='text-sm text-muted-foreground'>
                    {t('outsourcing.generated.issue')}
                  </span>{' '}
                  {issueDoc ? (
                    <Link to={`/outbound-orders/${encodeURIComponent(issueDoc.id)}`}>
                      {issueDoc.docNo}
                    </Link>
                  ) : (
                    <Dash />
                  )}
                </div>
                {receiptDocId ? (
                  <div>
                    <span className='text-sm text-muted-foreground'>
                      {t('outsourcing.generated.receipt')}
                    </span>{' '}
                    <Link to={`/inbound-orders/${encodeURIComponent(receiptDocId)}`}>
                      {t('outsourcing.generated.receiptLink')}
                    </Link>
                  </div>
                ) : null}
              </div>
            </DocumentSection>
            {actionError ? (
              <p role='alert' className='text-sm text-destructive'>
                {actionError}
              </p>
            ) : null}
          </>
        ) : null}
      </DocumentPage>
      <VoidReasonDialog
        open={voidOpen}
        summary={order?.docNo ?? ''}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => setVoidOpen(false)}
        onConfirm={(reason) => void runVoid(reason)}
      />
      <Outlet />
    </>
  );
}
