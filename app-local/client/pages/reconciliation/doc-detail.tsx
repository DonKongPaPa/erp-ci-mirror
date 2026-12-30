import { firstLabel } from '../../lib/display-values.js';
import {
  useApiClient, usePageBreadcrumb, useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation, useParams, useResolvedPath } from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
import { ConfirmDialog } from '#components/erp/confirm';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import { VoidEffectList } from '#components/erp/void-effect-list';
import {
  DocumentHeaderFields, DocumentPage, DocumentSection, DocumentStatusBar, LinesTable,
} from '#components/erp/document';
import type { DetailField } from '#components/erp/detail';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { useRecord } from '#components/erp/record';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';

import { dateTimeText } from '#lib/format';

import { useAncestorSearch } from '../../routing/route-context.js';
import { formatAmount } from '../orders/model.js';
import { ReconciliationClient, type DocRecord, type ReconciliationLine, type VoidPreviewTarget } from './client.js';
import { Dash, DocStatusBadge } from './fields.js';
import type { DocKind } from './kinds.js';
import { financeErrorText } from './model.js';
import { RECON_LIST_KEYS } from './page-id.js';

/** 一张收入或开票记录：草稿可编辑、登记、作废；已登记只可作废；作废后只读。 */
export function DocDetailPage({ kind }: { readonly kind: DocKind }): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const params = useParams();
  const client = useMemo(() => new ReconciliationClient(api), [api]);
  const view = useCan({ resource: kind.resource, action: 'view' });
  const update = useCan({ resource: kind.resource, action: 'update' });
  const confirm = useCan({ resource: kind.resource, action: 'confirm' });
  const voiding = useCan({ resource: kind.resource, action: 'void' });
  const record = useRecord<DocRecord>(
    `${kind.api}/${encodeURIComponent(params[kind.param] ?? '')}`, view.can,
  );
  const doc = record.data;

  const owner = useResolvedPath('..').pathname;
  const self = useResolvedPath('.').pathname;
  usePageBreadcrumb([
    { label: t(`navigation.${kind.l}`), to: { pathname: owner, search: useAncestorSearch(owner, RECON_LIST_KEYS) } },
    { label: doc?.docNo ?? t(`${kind.l}.detailTitle`), to: { pathname: self, search: useAncestorSearch(self, RECON_LIST_KEYS) } },
  ]);

  const [confirming, setConfirming] = useState<'confirm' | 'void'>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [voidEffects, setVoidEffects] = useState<readonly VoidPreviewTarget[]>([]);

  const openVoid = (): void => {
    setConfirming('void');
    setVoidEffects([]);
    if (!doc || doc.status !== 'confirmed') return;
    const docType = kind.id === 'income' ? 'incomeRecords' : 'saleInvoiceRecords';
    void client.voidPreview(docType, doc.id)
      .then((result) => setVoidEffects(result.targets))
      // 预览拿不到时退回通用文案，不拦作废。
      .catch(() => undefined);
  };

  const act = async (action: 'confirm' | 'void', reason?: string): Promise<void> => {
    if (!doc) return;
    setBusy(true);
    setActionError(undefined);
    try {
      const saved = action === 'confirm'
        ? await client.confirm(kind.api, doc.id)
        : await client.void(kind.api, doc.id, reason ?? '');
      record.replaceData(saved as DocRecord);
      toaster.show({
        type: 'success',
        title: action === 'confirm'
          ? t('reconciliation.registeredToast', { docNo: saved.docNo })
          : t('reconciliation.voidedToast', { docNo: saved.docNo }),
      });
      setConfirming(undefined);
    } catch (next) {
      setActionError(financeErrorText(next, t));
      record.reload();
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<ReconciliationLine>[]>(() => [
    {
      id: 'upstream', header: t('reconciliation.upstream'),
      cell: ({ row }) => firstLabel(row.original.salesOrderNo, row.original.receivableReconNo),
    },
    {
      id: 'payable', header: t('reconciliation.orderPayable'),
      meta: { card: 'keep' as const },
      cell: ({ row }) => <span className='tabular-nums'>{formatAmount(row.original.orderPayableAmount, locale)}</span>,
    },
    {
      id: 'before', header: t(kind.id === 'income' ? 'reconciliation.receivedBefore' : 'reconciliation.invoicedBefore'),
      meta: { card: 'keep' as const },
      cell: ({ row }) => (
        <span className='tabular-nums'>
          {formatAmount(kind.id === 'income' ? row.original.receivedBefore ?? 0 : row.original.invoicedBefore ?? 0, locale)}
        </span>
      ),
    },
    {
      id: 'amount', header: t(kind.id === 'income' ? 'reconciliation.incomeAmount' : 'reconciliation.invoiceAmount'),
      meta: { card: 'keep' as const },
      cell: ({ row }) => (
        <span className={doc?.isRefund ? 'tabular-nums text-destructive' : 'tabular-nums'}>
          {`${doc?.isRefund ? '-' : ''}${formatAmount(row.original.amount, locale)}`}
        </span>
      ),
    },
    { id: 'note', header: t('erp.fields.note'), meta: { card: 'keep' as const }, cell: ({ row }) => row.original.note ?? <Dash /> },
  ], [t, kind.id, locale, doc?.isRefund]);

  if (!doc)
    return (
      <DocumentPage
        title={t(`${kind.l}.detailTitle`)}
        status={<DocumentStatusBar tone='destructive'>
          {!view.can ? t('erp.errors.denied') : record.error ? financeErrorText(record.error, t) : t('status.loading')}
        </DocumentStatusBar>}
      ><Outlet /></DocumentPage>
    );

  const dateField = kind.id === 'income' ? 'incomeDate' : 'invoiceDate';
  const fields: (DetailField | false)[] = [
    { label: t(kind.id === 'income' ? 'reconciliation.incomeDocNo' : 'reconciliation.invoiceDocNo'), value: doc.docNo },
    {
      label: t(kind.id === 'income' ? 'reconciliation.incomeDate' : 'reconciliation.invoiceDate'),
      value: doc.date,
      fieldKey: dateField,
      fieldType: 'date' as const,
      rawValue: doc.date,
    },
    { label: t('erp.fields.status'), value: <DocStatusBadge status={doc.status} /> },
    {
      label: t(kind.id === 'income' ? 'reconciliation.incomeType' : 'reconciliation.invoiceType'),
      value: doc.incomeTypeLabel ?? doc.invoiceTypeLabel,
      fieldKey: 'typeCode',
      fieldType: 'text' as const,
      rawValue: doc.incomeTypeCode ?? doc.invoiceTypeCode,
    },
    { label: t('reconciliation.customer'), value: doc.customer?.name },
    ...(kind.id === 'income' ? [{
      label: t('reconciliation.payerName'),
      value: doc.payerName,
      fieldKey: 'payerName',
      fieldType: 'text' as const,
      rawValue: doc.payerName,
    }] : []),
    ...(kind.id === 'saleInvoice' ? [{
      label: t('reconciliation.invoiceToName'),
      value: doc.invoiceToName,
      fieldKey: 'invoiceToName',
      fieldType: 'text' as const,
      rawValue: doc.invoiceToName,
    }] : []),
    {
      label: t('reconciliation.invoiceNo'),
      value: doc.invoiceNo,
      fieldKey: 'invoiceNo',
      fieldType: 'text' as const,
      rawValue: doc.invoiceNo,
    },
    {
      label: t('reconciliation.project'),
      value: doc.projectLabel,
      fieldKey: 'projectCode',
      fieldType: 'text' as const,
      rawValue: doc.projectCode,
    },
    { label: t('reconciliation.handler'), value: doc.handler?.name },
    {
      label: t('reconciliation.totalAmount'),
      value: <span className={doc.isRefund ? 'tabular-nums text-destructive' : 'tabular-nums'}>{`${doc.isRefund ? '-' : ''}${formatAmount(doc.totalAmount, locale)}`}</span>,
      fieldKey: 'totalAmount',
      fieldType: 'number' as const,
      rawValue: doc.totalAmount,
    },
    ...(doc.isRefund ? [{
      label: t('reconciliation.refund'),
      value: <span className='font-medium text-destructive'>{t('reconciliation.refund')}</span>,
    }] : []),
    ...(doc.salesReturnId ? [{
      label: t('reconciliation.salesReturn'),
      value: firstLabel(doc.salesReturnNo),
    }] : []),
    {
      label: t('erp.fields.note'),
      value: doc.remark,
      wide: true,
      fieldKey: 'remark',
      fieldType: 'text' as const,
      rawValue: doc.remark,
    },
  ];

  return (
    <DocumentPage
      title={doc.docNo}
      badge={<DocStatusBadge status={doc.status} />}
      correction={{
        docType: kind.id === 'income' ? 'incomeRecords' : 'saleInvoiceRecords',
        docId: doc.id,
        status: doc.status,
        editable: doc.status === 'draft',
        fields,
      }}
      status={
        doc.status === 'draft' ? <DocumentStatusBar>{t('reconciliation.draftStatus')}</DocumentStatusBar>
          : doc.status === 'confirmed' ? <DocumentStatusBar tone='info'>
            {t('reconciliation.confirmedStatus', {
              time: doc.updatedAt ? dateTimeText(doc.updatedAt, locale) : '',
            })}
          </DocumentStatusBar>
            : <DocumentStatusBar>{t('reconciliation.voidStatus')}</DocumentStatusBar>
      }
      actions={
        <>
          {doc.status === 'draft' && update.can ? (
            <Button variant='outline' nativeButton={false}
              render={<Link to={{ pathname: `${kind.base}/${encodeURIComponent(doc.id)}/edit`, search: location.search }} />}>
              {t('erp.actions.edit')}
            </Button>
          ) : null}
          {doc.status === 'draft' && confirm.can ? (
            <PendingButton busy={busy} action='review' onClick={() => setConfirming('confirm')}>{t('reconciliation.register')}</PendingButton>
          ) : null}
          {doc.status !== 'void' && voiding.can ? (
            <Button variant='outline' disabled={busy} onClick={openVoid}><ActionGlyph action='void' />{t('reconciliation.void')}</Button>
          ) : null}
        </>
      }
    >
      <DocumentSection title={t('reconciliation.header')}><DocumentHeaderFields fields={fields} /></DocumentSection>
      <DocumentSection title={t('reconciliation.lines')}>
        <LinesTable<ReconciliationLine>
          columns={columns} rows={doc.lines}
          getRowId={(line) => line.id} emptyMessage={t('reconciliation.noLines')}
        />
      </DocumentSection>
      <DocumentSection title={t('erp.docFiles.title')}>
        <DocFilesPanel
          files={doc.files ?? []} ids={(doc.files ?? []).map((file) => file.id)}
          disabled={doc.status !== 'draft'} onChange={() => undefined}
        />
      </DocumentSection>
      <ConfirmDialog
        open={confirming === 'confirm'}
        title={t('reconciliation.confirmTitle', { docNo: doc.docNo })}
        description={t('reconciliation.confirmDescription')}
        confirmLabel={t('reconciliation.register')}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => setConfirming(undefined)}
        onConfirm={() => void act('confirm')}
      />
      <VoidReasonDialog
        open={confirming === 'void'}
        summary={doc.docNo}
        details={voidEffects.length > 0 ? <VoidEffectList targets={voidEffects} /> : undefined}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => setConfirming(undefined)}
        onConfirm={(reason) => void act('void', reason)}
      />
      <Outlet />
    </DocumentPage>
  );
}
