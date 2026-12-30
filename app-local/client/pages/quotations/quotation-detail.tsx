import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import {
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation, useNavigate, useParams, useResolvedPath } from 'react-router';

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
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { errorText } from '#components/erp/messages';
import { useRecord } from '#components/erp/record';
import { PendingButton } from '#components/pending-button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#components/ui/alert-dialog';
import { Button } from '#components/ui/button';
import { UNIT_COST_MESSAGE_KEYS } from '#lib/unit-cost';

import { useAncestorSearch } from '../../routing/route-context.js';
import { CustomerDocActions } from '../doc-print/customer-actions.js';
import { QuotationsClient, type Quotation, type QuotationLine } from './client.js';
import { Dash, ExpiredBadge, QuotationStatusBadge, QuotationTotals } from './fields.js';
import {
  belowCostLines,
  firstPendingLineRow,
  formatAmount,
  formatDateTime,
  formatNumber,
  type LowCostLine,
} from './model.js';
import { QUOTATIONS_LIST_KEYS, QUOTATIONS_RESOURCE } from './page-id.js';

/** 数量最多四位小数、金额至少两位；服务端没算出来的画「—」，不当成 0。 */
function number(value: number | null, locale: string): ReactElement {
  return value === null || value === undefined ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatNumber(value, locale)}</span>
  );
}

/** 单价也是钱：同金额一样带货币符号。 */
function unitPrice(value: number | null, locale: string): ReactElement {
  return value === null || value === undefined ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatAmount(value, locale)}</span>
  );
}

function money(value: number | null, locale: string): ReactElement {
  return value === null || value === undefined ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatAmount(value, locale)}</span>
  );
}

/** R-133：一行的单件估算成本（合计 + 材料/工序明细 + 不完整提示）。 */
function UnitCostCell({
  line,
  locale,
}: {
  readonly line: QuotationLine;
  readonly locale: string;
}): ReactElement {
  const { t } = useTranslation();
  const cost = line.unitCost;
  if (cost === undefined || cost === null) return <Dash />;
  const messages = cost.messages.map((message) =>
    t(`quotations.unitCost.messages.${UNIT_COST_MESSAGE_KEYS[message]}`));
  if (cost.totalCost === null) {
    return messages.length === 0 ? (
      <Dash />
    ) : (
      <span className='flex min-w-0 flex-col text-xs text-muted-foreground'>
        {messages.map((message) => <span key={message}>{message}</span>)}
      </span>
    );
  }
  return (
    <span className='flex min-w-0 flex-col gap-0.5'>
      <span className='font-medium tabular-nums'>
        {formatAmount(cost.totalCost, locale)}
      </span>
      <span className='min-w-0 break-words text-xs text-muted-foreground'>
        {t('quotations.unitCost.material', {
          amount: formatAmount(cost.materialCost ?? 0, locale),
        })}
      </span>
      <span className='min-w-0 break-words text-xs text-muted-foreground'>
        {t('quotations.unitCost.operation', {
          amount: formatAmount(cost.operationCost ?? 0, locale),
        })}
      </span>
      {!cost.complete ? (
        <>
          <span className='text-xs text-destructive'>
            {t('quotations.unitCost.incomplete')}
          </span>
          {messages.map((message) => (
            <span key={message} className='text-xs text-destructive'>
              {message}
            </span>
          ))}
        </>
      ) : null}
    </span>
  );
}

/**
 * 一张报价单的详情：状态与有效期标记、表头、明细、六个只读合计、附件，
 * 以及这一刻能做的操作。写动作按会话实际持有的动作显隐，不按角色名猜。
 */
export default function QuotationDetailPage(): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const quotationId = useParams().quotationId ?? '';
  const client = useMemo(() => new QuotationsClient(api), [api]);
  const view = useCan({ resource: QUOTATIONS_RESOURCE, action: 'view' });
  const update = useCan({ resource: QUOTATIONS_RESOURCE, action: 'update' });
  const confirm = useCan({ resource: QUOTATIONS_RESOURCE, action: 'confirm' });
  const convert = useCan({ resource: QUOTATIONS_RESOURCE, action: 'convert' });
  const voiding = useCan({ resource: QUOTATIONS_RESOURCE, action: 'void' });
  const viewCost = useCan({ resource: QUOTATIONS_RESOURCE, action: 'viewCost' });
  const printCustomer = useCan({
    resource: { type: 'composite', id: 'docPrintQuotation' },
    action: 'print',
  });
  const request = useRecord<Quotation>(
    quotationId ? `quotations/${encodeURIComponent(quotationId)}` : '',
    view.can,
  );
  const quotation = request.data;

  const owner = useResolvedPath('..').pathname;
  const listLevel = {
    label: t('navigation.quotations'),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, QUOTATIONS_LIST_KEYS),
    },
  };
  usePageBreadcrumb([
    listLevel,
    { label: quotation?.docNo ?? t('quotations.detailTitle') },
  ]);

  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [lowCostRows, setLowCostRows] = useState<readonly LowCostLine[]>();
  const [actionError, setActionError] = useState<string>();
  const [filesBusy, setFilesBusy] = useState(false);
  const [fileError, setFileError] = useState<string>();

  const act = async (kind: 'confirm' | 'void' | 'convert', reason?: string): Promise<void> => {
    if (!quotation) return;
    if (kind === 'confirm') {
      const pendingRow = firstPendingLineRow(quotation.lines ?? []);
      if (pendingRow !== undefined) {
        toaster.show({
          type: 'error',
          title: t('quotations.errors.lineItemPending', { row: pendingRow }),
        });
        return;
      }
    }
    setBusy(true);
    setActionError(undefined);
    try {
      if (kind === 'convert') {
        const result = await client.createSalesOrder(quotation.id);
        toaster.show({
          type: 'success',
          title: t('quotations.toasts.converted', { name: quotation.docNo }),
        });
        await navigate(`/sales-orders/${encodeURIComponent(result.salesOrderId)}`);
        return;
      }
      if (kind === 'void') await client.void(quotation.id, reason);
      else await client[kind](quotation.id);
      toaster.show({
        type: 'success',
        title: t(
          kind === 'void' ? 'quotations.toasts.voided' : 'quotations.toasts.confirmed',
          { name: quotation.docNo },
        ),
      });
      setConfirming(false);
      setLowCostRows(undefined);
    } catch (next) {
      const text = errorText(next, t);
      if (kind === 'void') setActionError(text);
      else toaster.show({ type: 'error', title: text });
    } finally {
      setBusy(false);
      // 动作之后这一张单可能已经不是加载时的状态：重新读一次。
      request.reload();
    }
  };

  /**
   * R-133 / R-134：确定报价先弹确认框；有低于成本的行时把这几行一起列出。
   * 有待定行的本地拦下，不发确认请求。
   */
  const requestConfirm = (): void => {
    if (!quotation) return;
    const pendingRow = firstPendingLineRow(quotation.lines ?? []);
    if (pendingRow !== undefined) {
      toaster.show({
        type: 'error',
        title: t('quotations.errors.lineItemPending', { row: pendingRow }),
      });
      return;
    }
    const low = belowCostLines(quotation.lines ?? []);
    if (low.length > 0) {
      setLowCostRows(low);
      return;
    }
    setConfirmOpen(true);
  };

  const confirmLowCost = (): void => {
    setLowCostRows(undefined);
    void act('confirm');
  };

  const changeFiles = async (ids: readonly string[]): Promise<void> => {
    if (!quotation || quotation.status !== 'draft' || !update.can) return;
    setFilesBusy(true);
    setFileError(undefined);
    try {
      await client.update(quotation.id, { fileIds: [...ids] });
      request.reload();
    } catch (next) {
      setFileError(errorText(next, t));
    } finally {
      setFilesBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<QuotationLine>[]>(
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
        header: t('quotations.fields.item'),
        // R-135：待定行的 item 为 null，但卡片判空读的是 cell.getValue()/row.original.item；
        // 给这一列一个非空的显示值，手机卡片才不会把品名说明这一格丢掉（渲染仍走 cell）。
        accessorFn: (line) =>
          line.item
            ? `${line.item.code} ${line.item.name}`
            : (line.pendingItemName ?? ''),
        cell: ({ row }) => {
          const line = row.original;
          if (!line.item) {
            return line.pendingItemName ? (
              <span className='wrap-anywhere'>{line.pendingItemName}</span>
            ) : (
              <Dash />
            );
          }
          return (
            <span className='flex min-w-0 flex-col'>
              <span className='font-medium tabular-nums'>{line.item.code}</span>
              <span className='wrap-anywhere'>{line.item.name}</span>
              {line.item.spec ? (
                <span className='wrap-anywhere text-muted-foreground'>
                  {line.item.spec}
                </span>
              ) : null}
            </span>
          );
        },
      },
      {
        id: 'unit',
        header: t('quotations.fields.unit'),
        cell: ({ row }) => {
          const code = row.original.item?.unitCode ?? '';
          return code ? unitName(dictionaries.data, code) || <Dash /> : <Dash />;
        },
      },
      {
        id: 'qty',
        header: t('quotations.fields.qty'),
        cell: ({ row }) => number(row.original.qty, locale),
      },
      {
        id: 'price',
        header: t('quotations.fields.price'),
        cell: ({ row }) => unitPrice(row.original.price, locale),
      },
      ...(viewCost.can
        ? [
            {
              id: 'unitCost',
              header: t('quotations.fields.unitCost'),
              cell: ({ row }: { readonly row: { readonly original: QuotationLine } }) => (
                <UnitCostCell line={row.original} locale={locale} />
              ),
              meta: {
                cardLabel: t('quotations.fields.unitCost'),
                card: 'keep' as const,
              },
            },
          ]
        : []),
      {
        id: 'taxExcludedPrice',
        header: t('quotations.fields.taxExcludedPrice'),
        cell: ({ row }) => unitPrice(row.original.taxExcludedPrice, locale),
      },
      {
        id: 'taxRate',
        header: t('quotations.fields.taxRate'),
        cell: ({ row }) => number(row.original.taxRate, locale),
      },
      {
        id: 'deliveryDate',
        header: t('quotations.fields.deliveryDate'),
        cell: ({ row }) => row.original.deliveryDate ?? <Dash />,
      },
      {
        id: 'taxIncludedAmount',
        header: t('quotations.fields.taxIncludedAmount'),
        cell: ({ row }) => money(row.original.taxIncludedAmount, locale),
      },
      {
        id: 'note',
        header: t('erp.fields.note'),
        cell: ({ row }) => row.original.note || <Dash />,
      },
    ],
    [ t, locale, dictionaries.data, viewCost.can ],
  );

  let status: ReactElement;
  if (!view.isPending && !view.can)
    status = (
      <DocumentStatusBar tone='destructive'>{t('erp.errors.denied')}</DocumentStatusBar>
    );
  else if (!quotation)
    status = (
      <DocumentStatusBar tone='destructive'>
        {request.error !== undefined ? (
          errorText(request.error, t)
        ) : (
          <p role='status'>{t('status.loading')}</p>
        )}
      </DocumentStatusBar>
    );
  else
    status = (
      <DocumentStatusBar tone={quotation.status === 'void' ? 'destructive' : 'neutral'}>
        <span className='flex flex-wrap items-center gap-2'>
          <span>{t(`quotations.statusBar.${quotation.status}`)}</span>
          {quotation.expired ? <ExpiredBadge /> : null}
        </span>
      </DocumentStatusBar>
    );

  const base = `/quotations/${encodeURIComponent(quotation?.id ?? quotationId)}`;
  const fields: (DetailField | false)[] = quotation
    ? [
        {
          label: t('quotations.fields.customer'),
          value: quotation.customer
            ? `${quotation.customer.code} ${quotation.customer.name}`
            : undefined,
        },
        { label: t('quotations.fields.quoteDate'), value: quotation.quoteDate },
        { label: t('quotations.fields.validUntil'), value: quotation.validUntil },
        {
          label: t('quotations.fields.warehouse'),
          value: quotation.warehouse?.name,
        },
        { label: t('quotations.fields.contactName'), value: quotation.contactName },
        { label: t('quotations.fields.contactPhone'), value: quotation.contactPhone },
        { label: t('quotations.fields.deliveryAddress'), value: quotation.deliveryAddress, wide: true },
        {
          label: t('quotations.fields.settlement'),
          value: quotation.settlementLabel ?? quotation.settlementCode,
        },
        {
          label: t('quotations.fields.project'),
          value: quotation.projectLabel ?? quotation.projectCode,
        },
        { label: t('quotations.fields.customerOrderNo'), value: quotation.customerOrderNo },
        { label: t('quotations.fields.handler'), value: quotation.handler?.name },
        {
          label: t('quotations.fields.createdAt'),
          value: formatDateTime(quotation.createdAt, locale),
        },
        quotation.convertedOrderId
          ? {
              label: t('quotations.fields.convertedOrder'),
              value: (
                <Link to={`/sales-orders/${quotation.convertedOrderId}`}>
                  {t('quotations.actions.openOrder')}
                </Link>
              ),
            }
          : false,
      ]
    : [];

  return (
    <>
      <DocumentPage
        title={quotation?.docNo ?? t('quotations.detailTitle')}
        badge={quotation ? <QuotationStatusBadge status={quotation.status} /> : undefined}
        correction={
          quotation
            ? {
                docType: 'quotations',
                docId: quotation.id,
                editable: quotation.status === 'draft',
              }
            : undefined
        }
        status={status}
        actions={
          quotation ? (
            <>
              {quotation.status === 'draft' && update.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to={{ pathname: `${base}/edit`, search: location.search }} />}
                >
                  {t('quotations.actions.edit')}
                </Button>
              ) : null}
              {quotation.status === 'draft' && confirm.can ? (
                <PendingButton busy={busy} action='review' onClick={requestConfirm}>
                  {t('quotations.actions.confirm')}
                </PendingButton>
              ) : null}
              {(quotation.status === 'draft' || quotation.status === 'confirmed') &&
              voiding.can ? (
                <Button variant='outline' disabled={busy} onClick={() => setConfirming(true)}>
                  <ActionGlyph action='void' />
                  {t('quotations.actions.void')}
                </Button>
              ) : null}
              {quotation.status === 'confirmed' && convert.can ? (
                <Button disabled={busy} onClick={() => setConvertOpen(true)}>
                  {t('quotations.actions.convert')}
                </Button>
              ) : null}
              {printCustomer.can ? (
                <CustomerDocActions kind='quotation' id={quotation.id} />
              ) : null}
            </>
          ) : undefined
        }
      >
        {quotation ? (
          <>
            <DocumentSection title={t('quotations.form.header')}>
              <DocumentHeaderFields fields={fields} />
            </DocumentSection>
            <DocumentSection title={t('quotations.fields.lines')}>
              <LinesTable<QuotationLine>
                columns={columns}
                rows={quotation.lines}
                getRowId={(line) => line.id}
                emptyMessage={t('quotations.form.linesEmpty')}
              />
            </DocumentSection>
            <DocumentSection title={t('quotations.totals')}>
              <QuotationTotals quotation={quotation} />
            </DocumentSection>
            <DocumentSection title={t('erp.docFiles.title')}>
              <DocFilesPanel
                files={quotation.files ?? []}
                ids={(quotation.files ?? []).map((file) => file.id)}
                disabled={filesBusy || !update.can || quotation.status !== 'draft'}
                onChange={(ids) => void changeFiles(ids)}
              />
              {fileError ? (
                <p role='alert' className='text-sm text-destructive'>
                  {fileError}
                </p>
              ) : null}
            </DocumentSection>
          </>
        ) : null}
      </DocumentPage>
      <ConfirmDialog
        open={confirmOpen}
        title={t('quotations.confirmDialog.title', {
          name: quotation?.docNo ?? '',
        })}
        description={t('quotations.confirmDialog.description')}
        confirmLabel={t('quotations.actions.confirm')}
        busy={busy}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          void act('confirm');
        }}
      />
      <ConfirmDialog
        open={convertOpen}
        title={t('quotations.convertConfirm.title', {
          name: quotation?.docNo ?? '',
        })}
        description={t('quotations.convertConfirm.description')}
        confirmLabel={t('quotations.actions.convert')}
        busy={busy}
        onCancel={() => setConvertOpen(false)}
        onConfirm={() => {
          setConvertOpen(false);
          void act('convert');
        }}
      />
      <VoidReasonDialog
        open={confirming}
        summary={quotation?.docNo ?? ''}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={(reason) => void act('void', reason)}
      />
      <AlertDialog
        open={lowCostRows !== undefined}
        onOpenChange={(open) => {
          if (!open) setLowCostRows(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('quotations.confirmLowCost.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('quotations.confirmLowCost.description')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className='flex max-h-60 flex-col gap-2 overflow-y-auto text-sm'>
            {(lowCostRows ?? []).map((row) => (
              <li
                key={row.row}
                className='flex flex-wrap items-center justify-between gap-2 border-b border-border pb-1'
              >
                <span>
                  {t('quotations.confirmLowCost.row', {
                    row: row.row,
                    item: row.itemLabel || '—',
                  })}
                </span>
                <span className='flex flex-wrap gap-2 tabular-nums text-muted-foreground'>
                  <span>
                    {t('quotations.confirmLowCost.price')}{' '}
                    <span>{formatAmount(row.price, locale)}</span>
                  </span>
                  <span>
                    {t('quotations.confirmLowCost.cost')}{' '}
                    <span>{formatAmount(row.cost, locale)}</span>
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t('actions.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmLowCost} disabled={busy}>
              {t('quotations.confirmLowCost.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* 编辑的子页从这里出来：放在子页旁边，下一层盖住这一层。 */}
      <Outlet />
    </>
  );
}
