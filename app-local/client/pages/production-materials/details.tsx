import { labelOrDash } from '../../lib/display-values.js';
import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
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
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';

import { formatNumber } from '../orders/model.js';
import { Dash, ProductionStatusBadge } from './fields.js';
import { errorHint } from './model.js';
import { DOC_BASE, ISSUE_RESOURCE, RETURN_RESOURCE } from './page-id.js';
import { useDoc } from './record.js';
import {
  ProductionMaterialsClient,
  type IssueDoc,
  type IssueLine,
  type ReturnDoc,
  type ReturnLine,
} from './client.js';

function qty(value: number, locale: string): ReactNode {
  return <span className='tabular-nums'>{formatNumber(value, locale, 2)}</span>;
}

/** 详情：单头与行、状态、过账与作废（草稿且有动作）；过账后生成出库单。 */
export function IssueDetailPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const id = useParams().issueId ?? '';
  const client = useMemo(() => new ProductionMaterialsClient(api), [api]);
  const view = useCan({ resource: ISSUE_RESOURCE, action: 'view' });
  const posting = useCan({ resource: ISSUE_RESOURCE, action: 'post' });
  const voiding = useCan({ resource: ISSUE_RESOURCE, action: 'void' });
  const canRead = view.can || posting.can || voiding.can;
  const load = useCallback(() => client.detailIssue(id), [client, id]);
  const record = useDoc<IssueDoc>(load, id, canRead);
  const doc = record.data;
  const [voidOpen, setVoidOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  /** R-155 S3：仓管过账——生成并过账 internal_use 出库单，库存按数量减少。 */
  const runPost = async (): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      const posted = await client.postIssue(id);
      toaster.show({
        type: 'success',
        title: t('productionMaterials.toasts.issuePosted', { docNo: posted.docNo }),
      });
      record.reload();
    } catch (cause) {
      setActionError(errorHint(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const runVoid = async (reason: string): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.voidIssue(id, reason);
      toaster.show({ type: 'success', title: t('productionMaterials.toasts.issueVoided') });
      setVoidOpen(false);
      record.reload();
    } catch (cause) {
      setActionError(errorHint(cause, t));
      setVoidOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<IssueLine>[]>(() => [
    { id: 'index', header: '#', cell: ({ row }) => <span className='text-muted-foreground tabular-nums'>{row.index + 1}</span> },
    {
      id: 'item',
      header: t('productionMaterials.fields.item'),
      cell: ({ row }) => (
        <span className='flex min-w-0 flex-col'>
          <span className='font-medium'>{row.original.item.code}</span>
          <span className='wrap-anywhere'>{row.original.item.name}</span>
        </span>
      ),
    },
    { id: 'plannedQty', header: t('productionMaterials.fields.plannedQty'), cell: ({ row }) => qty(row.original.plannedQty, locale) },
    { id: 'qty', header: t('productionMaterials.fields.thisQty'), cell: ({ row }) => qty(row.original.qty, locale) },
    { id: 'batchNo', header: t('productionMaterials.fields.batchNo'), cell: ({ row }) => row.original.batchNo || <Dash /> },
    {
      id: 'over',
      header: t('productionMaterials.fields.overIssued'),
      cell: ({ row }) => row.original.overIssued
        ? <span className='text-destructive'>{t('productionMaterials.labels.overIssued')}</span>
        : <Dash />,
    },
    { id: 'note', header: t('productionMaterials.fields.note'), cell: ({ row }) => row.original.note ?? <Dash /> },
  ], [t, locale]);

  let status: ReactNode;
  if (!canRead && !view.isPending && !voiding.isPending)
    status = <DocumentStatusBar tone='destructive'>{t('productionMaterials.notices.noPermission')}</DocumentStatusBar>;
  else if (!doc)
    status = (
      <DocumentStatusBar tone='destructive'>
        {record.error !== undefined ? errorText(record.error, t) : <p role='status'>{t('status.loading')}</p>}
      </DocumentStatusBar>
    );
  else
    status = (
      <DocumentStatusBar tone={doc.status === 'void' ? 'destructive' : 'neutral'}>
        {t(`productionMaterials.statusBar.${doc.status}`)}
      </DocumentStatusBar>
    );

  const fields: (DetailField | false)[] = doc
    ? [
        { label: t('productionMaterials.fields.workOrder'), value: labelOrDash(doc.workOrderId) },
        { label: t('productionMaterials.fields.warehouse'), value: labelOrDash(doc.warehouseId) },
        { label: t('productionMaterials.fields.issueDate'), value: doc.issueDate },
        { label: t('productionMaterials.fields.remark'), value: doc.remark, wide: true },
      ]
    : [];

  return (
    <>
      <DocumentPage
        title={doc?.docNo ?? t('productionMaterials.detailTitle.issue')}
        badge={doc ? <ProductionStatusBadge status={doc.status} /> : undefined}
        correction={
          doc
            ? {
                docType: 'productionIssues',
                docId: doc.id,
                editable: doc.status === 'draft',
              }
            : undefined
        }
        status={status}
        actions={
          doc?.status === 'draft' && (posting.can || voiding.can) ? (
            <>
              {voiding.can ? (
                <Button
                  variant='outline'
                  disabled={busy}
                  data-testid='issue-detail-void'
                  onClick={() => setVoidOpen(true)}
                >
                  <ActionGlyph action='void' />
                  {t('productionMaterials.actions.void')}
                </Button>
              ) : null}
              {posting.can ? (
                <PendingButton
                  type='button'
                  busy={busy}
                  action='post'
                  data-testid='issue-detail-post'
                  onClick={() => void runPost()}
                >
                  {t('productionMaterials.actions.post')}
                </PendingButton>
              ) : null}
            </>
          ) : undefined
        }
      >
        <DocumentSection title={t('productionMaterials.sections.header')}>
          <DocumentHeaderFields fields={fields} />
        </DocumentSection>
        <DocumentSection title={t('productionMaterials.sections.lines')}>
          <LinesTable columns={columns} rows={doc?.lines ?? []} getRowId={(line) => line.id} />
        </DocumentSection>
        <p role='status' className='text-sm text-muted-foreground' data-testid='issue-detail-destination'>
          {t('productionMaterials.hints.destination')}{' '}
          <Link to={DOC_BASE.out}>{t('productionMaterials.labels.outboundOrders')}</Link>
        </p>
        {actionError ? <p role='alert' className='text-sm text-destructive'>{actionError}</p> : null}
      </DocumentPage>
      <VoidReasonDialog
        open={voidOpen}
        summary={doc?.docNo ?? ''}
        busy={busy}
        onCancel={() => setVoidOpen(false)}
        onConfirm={(reason) => void runVoid(reason)}
      />
    </>
  );
}

export function ReturnDetailPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const id = useParams().returnId ?? '';
  const client = useMemo(() => new ProductionMaterialsClient(api), [api]);
  const view = useCan({ resource: RETURN_RESOURCE, action: 'view' });
  const voiding = useCan({ resource: RETURN_RESOURCE, action: 'void' });
  const canRead = view.can || voiding.can;
  const load = useCallback(() => client.detailReturn(id), [client, id]);
  const record = useDoc<ReturnDoc>(load, id, canRead);
  const doc = record.data;
  const [voidOpen, setVoidOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  const runVoid = async (reason: string): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.voidReturn(id, reason);
      toaster.show({ type: 'success', title: t('productionMaterials.toasts.returnVoided') });
      setVoidOpen(false);
      record.reload();
    } catch (cause) {
      setActionError(errorHint(cause, t));
      setVoidOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<ReturnLine>[]>(() => [
    { id: 'index', header: '#', cell: ({ row }) => <span className='text-muted-foreground tabular-nums'>{row.index + 1}</span> },
    {
      id: 'item',
      header: t('productionMaterials.fields.item'),
      cell: ({ row }) => (
        <span className='flex min-w-0 flex-col'>
          <span className='font-medium'>{row.original.item.code}</span>
          <span className='wrap-anywhere'>{row.original.item.name}</span>
        </span>
      ),
    },
    { id: 'issueLineId', header: t('productionMaterials.fields.issueLine'), cell: ({ row }) => labelOrDash(row.original.issueLineId) },
    { id: 'qty', header: t('productionMaterials.fields.returnQty'), cell: ({ row }) => qty(row.original.qty, locale) },
    { id: 'note', header: t('productionMaterials.fields.note'), cell: ({ row }) => row.original.note ?? <Dash /> },
  ], [t, locale]);

  let status: ReactNode;
  if (!canRead && !view.isPending && !voiding.isPending)
    status = <DocumentStatusBar tone='destructive'>{t('productionMaterials.notices.noPermission')}</DocumentStatusBar>;
  else if (!doc)
    status = (
      <DocumentStatusBar tone='destructive'>
        {record.error !== undefined ? errorText(record.error, t) : <p role='status'>{t('status.loading')}</p>}
      </DocumentStatusBar>
    );
  else
    status = (
      <DocumentStatusBar tone={doc.status === 'void' ? 'destructive' : 'neutral'}>
        {t(`productionMaterials.statusBar.${doc.status}`)}
      </DocumentStatusBar>
    );

  const fields: (DetailField | false)[] = doc
    ? [
        { label: t('productionMaterials.fields.workOrder'), value: labelOrDash(doc.workOrderId) },
        { label: t('productionMaterials.fields.warehouse'), value: labelOrDash(doc.warehouseId) },
        { label: t('productionMaterials.fields.returnDate'), value: doc.returnDate },
        { label: t('productionMaterials.fields.remark'), value: doc.remark, wide: true },
      ]
    : [];

  return (
    <>
      <DocumentPage
        title={doc?.docNo ?? t('productionMaterials.detailTitle.return')}
        badge={doc ? <ProductionStatusBadge status={doc.status} /> : undefined}
        correction={
          doc
            ? {
                docType: 'materialReturns',
                docId: doc.id,
                editable: doc.status === 'draft',
              }
            : undefined
        }
        status={status}
        actions={
          doc?.status === 'draft' && voiding.can ? (
            <Button
              variant='outline'
              disabled={busy}
              data-testid='return-detail-void'
              onClick={() => setVoidOpen(true)}
            >
              {t('productionMaterials.actions.void')}
            </Button>
          ) : undefined
        }
      >
        <DocumentSection title={t('productionMaterials.sections.header')}>
          <DocumentHeaderFields fields={fields} />
        </DocumentSection>
        <DocumentSection title={t('productionMaterials.sections.returnLines')}>
          <LinesTable columns={columns} rows={doc?.lines ?? []} getRowId={(line) => line.id} />
        </DocumentSection>
        <p role='status' className='text-sm text-muted-foreground' data-testid='return-detail-destination'>
          {t('productionMaterials.hints.destination')}{' '}
          <Link to={DOC_BASE.in}>{t('productionMaterials.labels.inboundOrders')}</Link>
        </p>
        {actionError ? <p role='alert' className='text-sm text-destructive'>{actionError}</p> : null}
      </DocumentPage>
      <VoidReasonDialog
        open={voidOpen}
        summary={doc?.docNo ?? ''}
        busy={busy}
        onCancel={() => setVoidOpen(false)}
        onConfirm={(reason) => void runVoid(reason)}
      />
    </>
  );
}
