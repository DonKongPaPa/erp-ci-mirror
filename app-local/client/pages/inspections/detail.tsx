import { labelOrDash } from '../../lib/display-values.js';
import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import {
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useParams, useResolvedPath } from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
import { ConfirmDialog } from '#components/erp/confirm';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  DocumentHeaderFields,
  DocumentPage,
  DocumentSection,
  DocumentStatusBar,
  LinesTable,
} from '#components/erp/document';
import type { DetailField } from '#components/erp/detail';
import { OperationLogPanel } from '#components/erp/operation-log-panel';
import { errorText } from '#components/erp/messages';
import { Button } from '#components/ui/button';
import { TableCell } from '#components/ui/table';

import { useAncestorSearch } from '../../routing/route-context.js';
import { formatDateTime, formatNumber } from '../orders/model.js';
import {
  InspectionsClient,
  type InspectionLine,
} from './client.js';
import {
  Dash,
  InspectionSceneBadge,
  InspectionStatusBadge,
  InspectionVerdictText,
} from './fields.js';
import {
  INSPECTIONS_LIST_KEYS,
  INSPECTIONS_RESOURCE,
} from './page-id.js';
import { completionOutcomeOf } from './model.js';
import { useInspection } from './record.js';

/** 数量最多四位小数；服务端没算出来的画「—」，不当成 0。 */
function number(value: number, locale: string): ReactNode {
  return value === undefined || value === null ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatNumber(value, locale)}</span>
  );
}

/**
 * 一张检验单的详情：表头、明细与算列、可入库数量与这一刻能做的操作。
 * 「完成检验」只对质量员显隐，「作废」只对质量主管显隐；采购只看得到数据。
 */
export default function InspectionDetailPage(): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const id = useParams().inspectionId ?? '';
  const client = useMemo(() => new InspectionsClient(api), [api]);
  const view = useCan({ resource: INSPECTIONS_RESOURCE, action: 'view' });
  const update = useCan({ resource: INSPECTIONS_RESOURCE, action: 'update' });
  const complete = useCan({ resource: INSPECTIONS_RESOURCE, action: 'complete' });
  const voiding = useCan({ resource: INSPECTIONS_RESOURCE, action: 'void' });
  const record = useInspection(id, view.can);
  const inspection = record.data;
  const editable = inspection?.status === 'pending';
  const completed = inspection !== undefined && (
    inspection.status === 'passed' || inspection.status === 'partial' ||
    inspection.status === 'failed'
  );

  const owner = useResolvedPath('..').pathname;
  const listLevel = {
    label: t('navigation.inspections'),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, INSPECTIONS_LIST_KEYS),
    },
  };
  usePageBreadcrumb([
    listLevel,
    { label: inspection?.docNo ?? t('inspections.detailTitle') },
  ]);

  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<'void' | 'revokeComplete' | undefined>();
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [actionError, setActionError] = useState<string>();

  const act = async (
    kind: 'complete' | 'void' | 'revokeComplete',
    reason?: string,
  ): Promise<void> => {
    if (!inspection) return;
    setBusy(true);
    setActionError(undefined);
    try {
      if (kind === 'void') await client.void(inspection.id, reason ?? '');
      else if (kind === 'revokeComplete')
        await client.revokeComplete(inspection.id, reason ?? '');
      else await client.complete(inspection.id);
      toaster.show({
        type: 'success',
        title: t(
          kind === 'void'
            ? 'inspections.toasts.voided'
            : kind === 'revokeComplete'
              ? 'inspections.toasts.revoked'
              : 'inspections.toasts.completed',
          { name: inspection.docNo },
        ),
      });
      setConfirming(undefined);
    } catch (next) {
      const text = errorText(next, t);
      if (kind === 'void' || kind === 'revokeComplete') setActionError(text);
      else toaster.show({ type: 'error', title: text });
    } finally {
      setBusy(false);
      if (kind === 'complete') setConfirmComplete(false);
      record.reload();
    }
  };

  const columns = useMemo<ColumnDef<InspectionLine>[]>(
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
        header: t('inspections.fields.item'),
        cell: ({ row }) => (
          <span className='flex min-w-0 flex-col'>
            <span className='font-medium tabular-nums'>{row.original.item.code}</span>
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
        header: t('inspections.fields.unit'),
        cell: ({ row }) => unitName(dictionaries.data, row.original.item.unitCode) || <Dash />,
      },
      {
        id: 'workOrderOperation',
        header: t('inspections.fields.workOrderOperation'),
        cell: ({ row }) => labelOrDash(row.original.workOrderOperationId),
      },
      { id: 'purchaseQty', header: t('inspections.fields.purchaseQty'), meta: { card: 'keep' as const }, cell: ({ row }) => number(row.original.purchaseQty, locale) },
      { id: 'receivedQty', header: t('inspections.fields.receivedQty'), meta: { card: 'keep' as const }, cell: ({ row }) => number(row.original.receivedQty, locale) },
      { id: 'inspectionQty', header: t('inspections.fields.inspectionQty'), meta: { card: 'keep' as const }, cell: ({ row }) => number(row.original.inspectionQty, locale) },
      { id: 'qualifiedQty', header: t('inspections.fields.qualifiedQty'), meta: { card: 'keep' as const }, cell: ({ row }) => number(row.original.qualifiedQty, locale) },
      { id: 'unqualifiedQty', header: t('inspections.fields.unqualifiedQty'), meta: { card: 'keep' as const }, cell: ({ row }) => number(row.original.unqualifiedQty, locale) },
      { id: 'returnQty', header: t('inspections.fields.returnQty'), meta: { card: 'keep' as const }, cell: ({ row }) => number(row.original.returnQty, locale) },
      {
        id: 'samplingQty',
        header: t('inspections.fields.samplingQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => number(row.original.samplingQty, locale),
      },
      {
        id: 'samplingQualifiedQty',
        header: t('inspections.fields.samplingQualifiedQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => number(row.original.samplingQualifiedQty, locale),
      },
      {
        id: 'lossQty',
        header: t('inspections.fields.lossQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => (
          <span data-testid={`detail-loss-${row.index}`} className='tabular-nums'>
            {number(row.original.lossQty, locale)}
          </span>
        ),
      },
      {
        id: 'retainedQty',
        header: t('inspections.fields.retainedQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => (
          <span data-testid={`detail-retained-${row.index}`} className='tabular-nums'>
            {number(row.original.retainedQty, locale)}
          </span>
        ),
      },
      {
        id: 'releasableQty',
        header: t('inspections.fields.releasableQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => (
          <span data-testid={`detail-releasable-${row.index}`} className='font-medium tabular-nums'>
            {number(row.original.releasableQty, locale)}
          </span>
        ),
      },
    ],
    [ t, locale, dictionaries.data ],
  );

  let status: ReactNode;
  if (!view.isPending && !view.can)
    status = (
      <DocumentStatusBar tone='destructive'>
        {t('erp.errors.denied')}
      </DocumentStatusBar>
    );
  else if (!inspection)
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
      <DocumentStatusBar tone={inspection.status === 'void' ? 'destructive' : 'neutral'}>
        {t(`inspections.statusBar.${inspection.status}`)}
      </DocumentStatusBar>
    );

  const base = `/inspections/${encodeURIComponent(inspection?.id ?? id)}`;
  const scene = inspection?.scene ?? 'iqc';
  const completeOutcome = inspection
    ? completionOutcomeOf(inspection.lines)
    : undefined;
  const fields: (DetailField | false)[] = inspection
    ? [
        { label: t('inspections.fields.scene'), value: <InspectionSceneBadge scene={scene} /> },
        { label: t('inspections.fields.verdict'), value: <InspectionVerdictText verdict={inspection.verdict} /> },
        { label: t('inspections.fields.inspectionDate'), value: inspection.inspectionDate },
        { label: t('inspections.fields.purchaseOrder'), value: inspection.purchaseOrder?.orderNo ?? '—' },
        // 挂点只按详情接口回的字段显示；IPQC 的工单号在 workOrder，FQC 的来源入库单在 stockDoc。
        scene === 'ipqc'
          ? { label: t('inspections.fields.workOrder'), value: inspection.workOrder?.docNo ?? '—' }
          : false,
        scene === 'ipqc'
          ? {
              label: t('inspections.fields.workOrderOperationSummary'),
              value: inspection.workOrderOperation ? (
                <span data-testid='inspection-operation-summary' className='wrap-anywhere'>
                  {inspection.workOrderOperation.stepNo} {inspection.workOrderOperation.name}
                </span>
              ) : (
                <Dash />
              ),
            }
          : false,
        scene === 'fqc' && inspection.workOrder
          ? { label: t('inspections.fields.workOrder'), value: inspection.workOrder.docNo }
          : false,
        scene === 'fqc' && inspection.stockDoc
          ? {
              label: t('inspections.fields.stockDoc'),
              value: (
                <Link
                  data-testid='inspection-fqc-source-receipt'
                  to={`/inbound-orders/${encodeURIComponent(inspection.stockDoc.id)}`}
                >
                  {inspection.stockDoc.docNo}
                </Link>
              ),
            }
          : false,
        // R-117：OQC 挂的是销售出库单；单号可点到出库单详情，不带金额与联系人。
        scene === 'oqc'
          ? {
              label: t('inspections.fields.salesOut'),
              value: inspection.stockDoc ? (
                <Link
                  data-testid='inspection-oqc-source'
                  to={`/outbound-orders/${encodeURIComponent(inspection.stockDoc.id)}`}
                >
                  {inspection.stockDoc.docNo}
                </Link>
              ) : <Dash />,
            }
          : false,
        { label: t('inspections.fields.supplier'), value: inspection.supplier?.name ?? '—' },
        { label: t('inspections.fields.inspector'), value: inspection.inspector?.name ?? '—' },
        { label: t('erp.fields.note'), value: inspection.remark, wide: true },
        {
          label: t('inspections.fields.createdAt'),
          value: formatDateTime(inspection.createdAt, locale),
        },
      ]
    : [];

  return (
    <>
      <DocumentPage
        title={inspection?.docNo ?? t('inspections.detailTitle')}
        badge={
          inspection ? (
            <>
              <InspectionSceneBadge scene={scene} />
              <InspectionStatusBadge status={inspection.status} />
            </>
          ) : undefined
        }
        status={status}
        actions={
          inspection ? (
            <>
              {editable && update.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to={{ pathname: `${base}/edit`, search: location.search }} />}
                >
                  {t('inspections.actions.edit')}
                </Button>
              ) : null}
              {editable && complete.can ? (
                <Button disabled={busy} onClick={() => setConfirmComplete(true)}>
                  {t('inspections.actions.complete')}
                </Button>
              ) : null}
              {editable && voiding.can ? (
                <Button
                  variant='outline'
                  disabled={busy}
                  onClick={() => {
                    setActionError(undefined);
                    setConfirming('void');
                  }}
                >
                  <ActionGlyph action='void' />
                  {t('inspections.actions.void')}
                </Button>
              ) : null}
              {completed && voiding.can ? (
                <Button
                  variant='outline'
                  disabled={busy}
                  onClick={() => {
                    setActionError(undefined);
                    setConfirming('revokeComplete');
                  }}
                >
                  {t('inspections.actions.revokeComplete')}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {inspection ? (
          <>
            <DocumentSection title={t('inspections.form.header')}>
              <DocumentHeaderFields fields={fields} />
            </DocumentSection>
            {scene === 'fqc' ? (
              <DocumentSection title={t('inspections.fields.referencedBy')}>
                {(inspection.referencedBy ?? []).length === 0 ? (
                  <Dash />
                ) : (
                  <ul className='text-sm'>
                    {(inspection.referencedBy ?? []).map((ref) => (
                      <li key={ref.stockDocId} className='wrap-anywhere'>
                        <Link to={`/inbound-orders/${encodeURIComponent(ref.stockDocId)}`}>
                          {ref.docNo}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </DocumentSection>
            ) : null}
            <DocumentSection title={t('inspections.fields.lines')}>
              <LinesTable<InspectionLine>
                columns={columns}
                rows={inspection.lines}
                getRowId={(line) => line.id}
                totals={
                  <>
                    <TableCell colSpan={columns.length - 1} className='text-right font-medium'>
                      {t('inspections.fields.totalReleasable')}
                    </TableCell>
                    <TableCell className='text-right font-medium' data-testid='inspection-total-releasable'>
                      {number(
                        inspection.lines.reduce((sum, line) => sum + line.releasableQty, 0),
                        locale,
                      )}
                    </TableCell>
                  </>
                }
                emptyMessage={t('inspections.form.linesEmpty')}
              />
            </DocumentSection>
            {inspection.files.length > 0 ? (
              <DocumentSection title={t('erp.docFiles.title')}>
                <ul className='text-sm'>
                  {inspection.files.map((file) => (
                    <li key={file.id}>{file.name}</li>
                  ))}
                </ul>
              </DocumentSection>
            ) : null}
            <DocumentSection title={t('operationLog.tab')}>
              <OperationLogPanel
                docType='inspectionOrders'
                docId={inspection.id}
              />
            </DocumentSection>
          </>
        ) : null}
      </DocumentPage>
      <VoidReasonDialog
        open={confirming !== undefined}
        reasonKind={confirming === 'revokeComplete' ? 'revokeComplete' : 'void'}
        summary={inspection?.docNo ?? ''}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => {
          setConfirming(undefined);
          setActionError(undefined);
        }}
        onConfirm={(reason) => {
          if (confirming !== undefined) void act(confirming, reason);
        }}
      />
      <ConfirmDialog
        open={confirmComplete}
        title={t('inspections.completeConfirm.title', {
          name: inspection?.docNo ?? '',
        })}
        description={completeOutcome ? t('inspections.completeConfirm.description', {
          verdict: t(`inspections.status.${completeOutcome.status}`),
          qty: formatNumber(completeOutcome.releasable, locale),
        }) : ''}
        confirmLabel={t('inspections.actions.complete')}
        busy={busy}
        onCancel={() => setConfirmComplete(false)}
        onConfirm={() => void act('complete')}
      />
      <Outlet />
    </>
  );
}
