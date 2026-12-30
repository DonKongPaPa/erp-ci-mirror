import { firstLabel } from '../../lib/display-values.js';
import { unitName, useItemDictionaries } from '../items/dictionaries.js';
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
import { Alert, AlertDescription } from '#components/ui/alert';
import {
  DocumentHeaderFields, DocumentPage, DocumentSection, DocumentStatusBar, LinesTable,
} from '#components/erp/document';
import type { DetailField } from '#components/erp/detail';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { useRecord } from '#components/erp/record';
import { PendingButton } from '#components/pending-button';
import { RecordLink } from '#components/record-link';
import { Button } from '#components/ui/button';

import { dateTimeText } from '#lib/format';

import { useAncestorSearch } from '../../routing/route-context.js';
import { formatAmount } from '../orders/model.js';
import { ReconciliationClient, type ReconRecord, type SettlementSource, type SettlementSourceKind, type SnapshotLine, type VoidPreviewTarget } from './client.js';
import { Dash, DocStatusBadge, ReconStatusBadge } from './fields.js';
import type { ReconKind } from './kinds.js';
import { financeErrorText } from './model.js';
import { ITEMS_RESOURCE } from '../items/page-id.js';
import { EXPENSES_RESOURCE, INVOICE_RECEIPTS_RESOURCE } from '../finance/page-id.js';
import {
  INCOME_RECORDS_RESOURCE, RECON_LIST_KEYS, SALE_INVOICE_RECORDS_RESOURCE,
} from './page-id.js';
import { SourceDocPicker } from './pickers.js';

const SETTLEMENT_SOURCE: Readonly<Record<SettlementSourceKind, {
  readonly base: string;
  readonly labelKey: string;
}>> = {
  income: { base: '/income-records', labelKey: 'navigation.incomeRecords' },
  saleInvoice: { base: '/sale-invoice-records', labelKey: 'saleInvoiceRecords.detailTitle' },
  expense: { base: '/expenses', labelKey: 'navigation.expenses' },
  invoiceReceipt: { base: '/invoice-receipts', labelKey: 'navigation.invoiceReceipts' },
};

/** 一张对账单：表头、只读快照、两列核销金额与核销状态、确认与作废。 */
export function ReconDetailPage({ kind }: { readonly kind: ReconKind }): ReactElement {
  const { t } = useTranslation();
  const itemsView = useCan({ resource: ITEMS_RESOURCE, action: 'view' });
  const dictionaries = useItemDictionaries(itemsView.can, itemsView.isPending);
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
  const incomeView = useCan({ resource: INCOME_RECORDS_RESOURCE, action: 'view' });
  const saleInvoiceView = useCan({ resource: SALE_INVOICE_RECORDS_RESOURCE, action: 'view' });
  const expenseView = useCan({ resource: EXPENSES_RESOURCE, action: 'view' });
  const invoiceReceiptView = useCan({ resource: INVOICE_RECEIPTS_RESOURCE, action: 'view' });
  const canViewSource = useMemo<Readonly<Record<SettlementSourceKind, boolean>>>(
    () => ({
      income: incomeView.can,
      saleInvoice: saleInvoiceView.can,
      expense: expenseView.can,
      invoiceReceipt: invoiceReceiptView.can,
    }),
    [incomeView.can, saleInvoiceView.can, expenseView.can, invoiceReceiptView.can],
  );
  const record = useRecord<ReconRecord>(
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
  const [appending, setAppending] = useState(false);
  const [appendBusy, setAppendBusy] = useState(false);
  const [appendError, setAppendError] = useState<string>();

  const openVoid = (): void => {
    setConfirming('void');
    setVoidEffects([]);
    if (!doc || doc.status !== 'confirmed') return;
    const docType = kind.id === 'receivable' ? 'receivableRecons' : 'payableRecons';
    void client.voidPreview(docType, doc.id)
      .then((result) => setVoidEffects(result.targets))
      // 预览拿不到时退回通用文案，不拦作废。
      .catch(() => undefined);
  };

  const appendReturns = async (ids: readonly string[]): Promise<void> => {
    if (!doc || ids.length === 0) return;
    setAppendBusy(true);
    setAppendError(undefined);
    try {
      const saved = await client.appendReturns(doc.id, ids);
      record.replaceData(saved);
      toaster.show({
        type: 'success',
        title: t('reconciliation.appendReturnSuccess', { amount: formatAmount(saved.periodAmount, locale) }),
      });
      setAppending(false);
    } catch (next) {
      setAppendError(financeErrorText(next, t));
    } finally {
      setAppendBusy(false);
    }
  };

  const act = async (action: 'confirm' | 'void', reason?: string): Promise<void> => {
    if (!doc) return;
    setBusy(true);
    setActionError(undefined);
    try {
      const saved = action === 'confirm'
        ? await client.confirm(kind.api, doc.id)
        : await client.void(kind.api, doc.id, reason ?? '');
      record.replaceData(saved as ReconRecord);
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

  // 逐列只读明细：只展示快照里已有的键，不为凑旧系统的 14/18/26 列改快照结构。
  const columns = useMemo<ColumnDef<SnapshotLine>[]>(() => [
    { id: 'source', header: t('reconciliation.sourceDoc'), cell: ({ row }) => firstLabel(row.original.sourceDocNo) },
    { id: 'itemCode', header: t('reconciliation.itemCode'), cell: ({ row }) => row.original.item.code },
    { id: 'itemName', header: t('reconciliation.itemName'), cell: ({ row }) => row.original.item.name },
    { id: 'spec', header: t('reconciliation.spec'), cell: ({ row }) => row.original.item.spec ?? <Dash /> },
    { id: 'unit', header: t('reconciliation.unit'), cell: ({ row }) => unitName(dictionaries.data, row.original.item.unitCode) || <Dash /> },
    { id: 'qty', header: t('reconciliation.qty'), meta: { card: 'keep' as const }, cell: ({ row }) => <span className='tabular-nums'>{row.original.qty}</span> },
    { id: 'taxRate', header: t('reconciliation.taxRate'), cell: ({ row }) => <span className='tabular-nums'>{row.original.taxRate ?? <Dash />}</span> },
    { id: 'price', header: t('reconciliation.taxIncludedPrice'), meta: { card: 'keep' as const }, cell: ({ row }) => row.original.taxIncludedPrice === null || row.original.taxIncludedPrice === undefined ? <Dash /> : <span className='tabular-nums'>{formatAmount(row.original.taxIncludedPrice, locale)}</span> },
    { id: 'amount', header: t('reconciliation.taxIncludedAmount'), meta: { card: 'keep' as const }, cell: ({ row }) => row.original.taxIncludedAmount === null || row.original.taxIncludedAmount === undefined ? <Dash /> : <span className='tabular-nums'>{formatAmount(row.original.taxIncludedAmount, locale)}</span> },
    { id: 'note', header: t('reconciliation.remark'), meta: { card: 'keep' as const }, cell: ({ row }) => row.original.note || <Dash /> },
  ], [ t, locale, dictionaries.data ]);

  const sourceColumns = useMemo<ColumnDef<SettlementSource>[]>(() => [
    {
      id: 'docNo', header: t('reconciliation.docNo'),
      cell: ({ row }) => {
        const source = row.original;
        if (!canViewSource[source.kind]) return source.docNo;
        return (
          <RecordLink to={`${SETTLEMENT_SOURCE[source.kind].base}/${encodeURIComponent(source.id)}`}>
            {source.docNo}
          </RecordLink>
        );
      },
    },
    {
      id: 'kind', header: t('reconciliation.settlementSourceKind'),
      cell: ({ row }) => t(SETTLEMENT_SOURCE[row.original.kind].labelKey),
    },
    { id: 'date', header: t('reconciliation.date'), cell: ({ row }) => row.original.date },
    {
      id: 'amount', header: t('reconciliation.settlementSourceAmount'),
      meta: { card: 'keep' as const },
      cell: ({ row }) => (
        <span className='tabular-nums'>{formatAmount(row.original.amount, locale)}</span>
      ),
    },
  ], [t, locale, canViewSource]);

  if (!doc)
    return (
      <DocumentPage
        title={t(`${kind.l}.detailTitle`)}
        status={<DocumentStatusBar tone='destructive'>
          {!view.can ? t('erp.errors.denied') : record.error ? financeErrorText(record.error, t) : t('status.loading')}
        </DocumentStatusBar>}
      ><Outlet /></DocumentPage>
    );

  const fields: (DetailField | false)[] = [
    { label: t('reconciliation.reconDocNo'), value: doc.docNo },
    {
      label: t('reconciliation.reconDate'),
      value: doc.reconDate,
      fieldKey: 'reconDate',
      fieldType: 'date' as const,
      rawValue: doc.reconDate,
    },
    { label: t('erp.fields.status'), value: <DocStatusBadge status={doc.status} /> },
    {
      label: t('reconciliation.expectedPayDate'),
      value: doc.expectedPayDate,
      fieldKey: 'expectedPayDate',
      fieldType: 'date' as const,
      rawValue: doc.expectedPayDate,
    },
    { label: t(kind.partnerKind === 'customer' ? 'reconciliation.customer' : 'reconciliation.supplier'), value: (kind.partnerKind === 'customer' ? doc.customer : doc.supplier)?.name },
    {
      label: t('reconciliation.contactName'),
      value: doc.contactName,
      fieldKey: 'contactName',
      fieldType: 'text' as const,
      rawValue: doc.contactName,
    },
    {
      label: t('reconciliation.phone'),
      value: doc.phone,
      fieldKey: 'phone',
      fieldType: 'text' as const,
      rawValue: doc.phone,
    },
    {
      label: t('reconciliation.periodAmount'),
      value: <span className='tabular-nums'>{formatAmount(doc.periodAmount, locale)}</span>,
      fieldKey: 'periodAmount',
      fieldType: 'number' as const,
      rawValue: doc.periodAmount,
    },
    {
      label: t('reconciliation.project'),
      value: doc.projectCode,
      fieldKey: 'projectCode',
      fieldType: 'text' as const,
      rawValue: doc.projectCode,
    },
    { label: t('reconciliation.handler'), value: doc.handler?.name },
    {
      label: t('erp.fields.note'),
      value: doc.remark,
      wide: true,
      fieldKey: 'remark',
      fieldType: 'text' as const,
      rawValue: doc.remark,
    },
  ];

  const reconFields: (DetailField | false)[] = [
    { label: t(kind.amountOneLabel), value: <span className='tabular-nums'>{formatAmount(doc[kind.amountOneKey] ?? 0, locale)}</span> },
    { label: t(kind.amountTwoLabel), value: <span className='tabular-nums'>{formatAmount(doc[kind.amountTwoKey] ?? 0, locale)}</span> },
    { label: t('reconciliation.reconStatus'), value: <ReconStatusBadge status={doc.reconStatus} /> },
    ...(kind.id === 'receivable'
      ? [{
          label: t('reconciliation.refundedAmount'),
          value: <span className='tabular-nums'>{formatAmount(doc.refundedAmount ?? 0, locale)}</span>,
        }]
      : []),
  ];

  return (
    <DocumentPage
      title={doc.docNo}
      badge={<DocStatusBadge status={doc.status} />}
      correction={{
        docType: kind.id === 'receivable' ? 'receivableRecons' : 'payableRecons',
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
            <PendingButton busy={busy} action='review' onClick={() => setConfirming('confirm')}>{t('reconciliation.confirmRecon')}</PendingButton>
          ) : null}
          {kind.id === 'receivable' && doc.status === 'confirmed' && voiding.can ? (
            <Button variant='outline' disabled={appendBusy} onClick={() => setAppending(true)}>
              {t('reconciliation.appendReturn')}
            </Button>
          ) : null}
          {doc.status !== 'void' && voiding.can ? (
            <Button variant='outline' disabled={busy} onClick={openVoid}><ActionGlyph action='void' />{t('reconciliation.void')}</Button>
          ) : null}
        </>
      }
    >
      <DocumentSection title={t('reconciliation.header')}><DocumentHeaderFields fields={fields} /></DocumentSection>
      <DocumentSection title={t('reconciliation.reconSection')}>
        <section aria-label={t('reconciliation.reconSection')}>
          <DocumentHeaderFields fields={reconFields} />
        </section>
      </DocumentSection>
      <DocumentSection title={t('reconciliation.settlementSources')}>
        <LinesTable<SettlementSource>
          columns={sourceColumns} rows={doc.settlementSources ?? []}
          getRowId={(source) => `${source.kind}:${source.id}`}
          emptyMessage={t('reconciliation.noSettlementSources')}
        />
      </DocumentSection>
      {appendError ? <Alert variant='destructive'><AlertDescription>{appendError}</AlertDescription></Alert> : null}
      {kind.id === 'receivable' ? (
        <>
          <DocumentSection title={t('reconciliation.outboundLines')}>
            <LinesTable<SnapshotLine>
              columns={columns} rows={doc.snapshotLines.filter((line) => line.side !== 'return')}
              getRowId={(line) => line.id} emptyMessage={t('reconciliation.noSnapshotLines')}
            />
          </DocumentSection>
          <DocumentSection title={t('reconciliation.returnLines')}>
            <LinesTable<SnapshotLine>
              columns={columns} rows={doc.snapshotLines.filter((line) => line.side === 'return')}
              getRowId={(line) => line.id} emptyMessage={t('reconciliation.noSnapshotLines')}
            />
          </DocumentSection>
        </>
      ) : (
        <DocumentSection title={t('reconciliation.snapshotLines')}>
          <LinesTable<SnapshotLine>
            columns={columns} rows={doc.snapshotLines}
            getRowId={(line) => line.id} emptyMessage={t('reconciliation.noSnapshotLines')}
          />
        </DocumentSection>
      )}
      <DocumentSection title={t('erp.docFiles.title')}>
        <DocFilesPanel
          files={doc.files ?? []} ids={(doc.files ?? []).map((file) => file.id)}
          disabled={doc.status !== 'draft'} onChange={() => undefined}
        />
      </DocumentSection>
      <ConfirmDialog
        open={confirming === 'confirm'}
        title={t('reconciliation.confirmReconTitle', { docNo: doc.docNo })}
        description={t('reconciliation.confirmDescription')}
        confirmLabel={t('reconciliation.confirmRecon')}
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
      {kind.id === 'receivable' ? (
        <SourceDocPicker
          kind={kind} sourceKind='return' open={appending} onOpenChange={setAppending}
          selected={[]}
          onPick={(ids) => { void appendReturns(ids); }}
        />
      ) : null}
      <Outlet />
    </DocumentPage>
  );
}
