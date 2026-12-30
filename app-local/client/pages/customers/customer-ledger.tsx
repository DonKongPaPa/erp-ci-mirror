import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef, Row } from '@tanstack/react-table';
import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react';

import { RecordCardShell } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { Tabs, TabsList, TabsTrigger } from '#components/ui/tabs';

import { formatAmount } from '../orders/model.js';
import { ContactRecordsPanel } from '../contact-records/panel.js';
import { Dash } from '../reconciliation/fields.js';
import { LedgerTable } from './ledger.js';
import { LEDGER_PERMISSIONS, ledgerQuery } from './ledger-model.js';

/**
 * 客户详情抽屉的一行页签：详细信息、联系记录（R-096 第 3 条 / #642）、
 * 报价记录 / 出库记录 / 开票记录 / 收款记录（R-096 第二批）。
 * 每个往来页签是一张分页只读表，列照旧系统；没有读动作的页签画「没有权限」的空态、不发请求。
 * 单号只在持有那张单据的读动作时才是链接。
 */
export type CustomerTab = 'info' | 'contacts' | 'quotations' | 'stock' | 'invoices' | 'incomes';

const TABS: readonly CustomerTab[] = ['info', 'contacts', 'quotations', 'stock', 'invoices', 'incomes'];

export function CustomerDetailTabs({ children, customerId, canViewContactRecords, canCreateContactRecords }: {
  readonly children: ReactNode;
  readonly customerId: string;
  readonly canViewContactRecords: boolean;
  readonly canCreateContactRecords: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const [tab, setTab] = useState<CustomerTab>('info');
  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as CustomerTab)}>
      {/* 页签行在自己容器里横向滚，不换行、不撑宽抽屉。 */}
      <TabsList variant='line' className='w-full max-w-full justify-start overflow-x-auto'>
        {TABS.filter((one) => one !== 'contacts' || canViewContactRecords).map((one) => (
          <TabsTrigger key={one} value={one} className='shrink-0' data-testid={`customer-tab-${one}`}>
            {one === 'contacts' ? t('contactRecords.title') : t(`customers.ledger.tab.${one}`)}
          </TabsTrigger>
        ))}
      </TabsList>
      {tab === 'info' ? <div className='flex flex-col gap-4'>{children}</div> : null}
      {tab === 'contacts'
        ? <ContactRecordsPanel customerId={customerId} canCreate={canCreateContactRecords} />
        : null}
      {tab === 'quotations' ? <QuotationsTab customerId={customerId} /> : null}
      {tab === 'stock' ? <StockTab customerId={customerId} /> : null}
      {tab === 'invoices' ? <FinanceTab customerId={customerId} kind='invoice' /> : null}
      {tab === 'incomes' ? <FinanceTab customerId={customerId} kind='income' /> : null}
    </Tabs>
  );
}

interface QuotationRow {
  readonly id: string;
  readonly docNo: string;
  readonly quoteDate: string;
  readonly payableTotal: number | null;
  readonly handler: { readonly userId: string; readonly name: string } | null;
}

function QuotationsTab({ customerId }: { readonly customerId: string }): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const view = useCan(LEDGER_PERMISSIONS.quotation);
  const columns = useMemo<ColumnDef<QuotationRow, unknown>[]>(() => [
    {
      id: 'docNo', header: t('quotations.fields.docNo'),
      cell: ({ row }) => (
        <RecordLink to={`/quotations/${encodeURIComponent(row.original.id)}`}>{row.original.docNo}</RecordLink>
      ),
    },
    { id: 'quoteDate', header: t('quotations.fields.quoteDate'), cell: ({ row }) => row.original.quoteDate ?? <Dash /> },
    {
      id: 'payableTotal', header: t('quotations.fields.payableTotal'),
      cell: ({ row }) => (
        <span className='tabular-nums text-right'>
          {typeof row.original.payableTotal === 'number' ? formatAmount(row.original.payableTotal, locale) : <Dash />}
        </span>
      ),
    },
    { id: 'handler', header: t('quotations.fields.handler'), cell: ({ row }) => row.original.handler?.name ?? <Dash /> },
  ], [t, locale]);
  return (
    <LedgerTable<QuotationRow>
      path={`quotations?${ledgerQuery(customerId)}`}
      enabled={!view.isPending && view.can}
      columns={columns}
      rowId={(row) => row.id}
      rowLink={(row) => `/quotations/${encodeURIComponent(row.original.id)}`}
      columnLabels={{
        docNo: t('quotations.fields.docNo'), quoteDate: t('quotations.fields.quoteDate'),
        payableTotal: t('quotations.fields.payableTotal'), handler: t('quotations.fields.handler'),
      }}
      renderCard={(row) => (
        <RecordCardShell
          to={`/quotations/${encodeURIComponent(row.original.id)}`}
          aria-label={row.original.docNo}
          className='flex flex-col gap-1 text-sm'
        >
          <RecordLink to={`/quotations/${encodeURIComponent(row.original.id)}`}>{row.original.docNo}</RecordLink>
          <span className='text-muted-foreground'>{row.original.quoteDate ?? <Dash />}</span>
          <span className='tabular-nums text-right'>
            {typeof row.original.payableTotal === 'number' ? formatAmount(row.original.payableTotal, locale) : <Dash />}
          </span>
          <span className='text-muted-foreground'>{row.original.handler?.name ?? <Dash />}</span>
        </RecordCardShell>
      )}
    />
  );
}

/** 出库页签的行：有库存读授权走单据列表（带经办人、金额按 stockPriceView），否则走客户的窄读（四键 + 仓库）。 */
interface StockLedgerView {
  readonly id?: string;
  readonly docNo: string;
  readonly docDate?: string | null;
  /** 窄读的日期键。 */
  readonly date?: string;
  readonly payableTotal?: number | null;
  /** 窄读的金额键。 */
  readonly amount?: number;
  readonly handler?: { readonly userId: string; readonly name: string } | null;
  readonly warehouses?: readonly { readonly id: string; readonly name: string }[];
}

function StockTab({ customerId }: { readonly customerId: string }): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const full = useCan(LEDGER_PERMISSIONS.stock);
  const narrow = useCan(LEDGER_PERMISSIONS.ledger);
  const price = useCan(LEDGER_PERMISSIONS.stockPrice);
  const enabled = !full.isPending && !narrow.isPending && (full.can || narrow.can);
  const path = full.can
    ? `stock-docs?docType=out&${ledgerQuery(customerId)}`
    : `customers/${encodeURIComponent(customerId)}/finance-ledger?kind=out`;
  const dateOf = (row: StockLedgerView): string | null | undefined => row.docDate ?? row.date;
  const amountOf = (row: StockLedgerView): number | null | undefined => row.payableTotal ?? row.amount;
  const columns = useMemo<ColumnDef<StockLedgerView, unknown>[]>(() => {
    const cols: ColumnDef<StockLedgerView, unknown>[] = [
      {
        id: 'docNo', header: t('stockDocs.columns.docNo'),
        cell: ({ row }) => (full.can && row.original.id
          ? <RecordLink to={`/outbound-orders/${encodeURIComponent(row.original.id)}`}>{row.original.docNo}</RecordLink>
          : row.original.docNo),
      },
      {
        id: 'warehouses', header: t('stockDocs.columns.warehouse'),
        cell: ({ row }) => {
          const names = (row.original.warehouses ?? []).map((one) => one.name).filter(Boolean);
          return names.length > 0 ? names.join('、') : <Dash />;
        },
      },
      { id: 'docDate', header: t('stockDocs.fields.docDate'), cell: ({ row }) => dateOf(row.original) ?? <Dash /> },
    ];
    // 有库存读授权时金额跟 stockPriceView 走；窄读按裁决固定回金额。
    if (!full.can || price.can) cols.push({
      id: 'payableTotal', header: t('quotations.fields.payableTotal'),
      cell: ({ row }) => {
        const value = amountOf(row.original);
        return (
          <span className='tabular-nums text-right'>
            {typeof value === 'number' ? formatAmount(value, locale) : <Dash />}
          </span>
        );
      },
    });
    if (full.can) cols.push({
      id: 'handler', header: t('stockDocs.fields.handler'),
      cell: ({ row }) => row.original.handler?.name ?? <Dash />,
    });
    return cols;
  }, [t, locale, full.can, price.can]);
  const renderCard = (row: Row<StockLedgerView>): ReactNode => {
    const value = amountOf(row.original);
    const to = full.can && row.original.id
      ? `/outbound-orders/${encodeURIComponent(row.original.id)}`
      : undefined;
    return (
      <RecordCardShell
        to={to}
        aria-label={row.original.docNo}
        className='flex flex-col gap-1 text-sm'
      >
        {full.can && row.original.id
          ? <RecordLink to={`/outbound-orders/${encodeURIComponent(row.original.id)}`}>{row.original.docNo}</RecordLink>
          : <span className='font-medium'>{row.original.docNo}</span>}
        <span className='text-muted-foreground'>{dateOf(row.original) ?? <Dash />}</span>
        <span>{(row.original.warehouses ?? []).map((one) => one.name).filter(Boolean).join('、') || <Dash />}</span>
        {!full.can || price.can ? (
          <span className='tabular-nums text-right'>
            {typeof value === 'number' ? formatAmount(value, locale) : <Dash />}
          </span>
        ) : null}
        {full.can ? <span className='text-muted-foreground'>{row.original.handler?.name ?? <Dash />}</span> : null}
      </RecordCardShell>
    );
  };
  return (
    <LedgerTable<StockLedgerView>
      path={path}
      enabled={enabled}
      columns={columns}
      rowId={(row) => row.id ?? `${row.docNo}-${row.date ?? row.docDate ?? ''}`}
      rowLink={(row) => (full.can && row.original.id
        ? `/outbound-orders/${encodeURIComponent(row.original.id)}`
        : undefined)}
      columnLabels={{
        docNo: t('stockDocs.columns.docNo'), warehouses: t('stockDocs.columns.warehouse'),
        docDate: t('stockDocs.fields.docDate'), payableTotal: t('quotations.fields.payableTotal'),
        handler: t('stockDocs.fields.handler'),
      }}
      renderCard={renderCard}
    />
  );
}

type FinanceKind = 'invoice' | 'income';

interface FinanceRow {
  readonly id?: string;
  readonly docNo: string;
  readonly invoiceNo?: string | null;
  readonly date: string;
  readonly totalAmount?: number;
  readonly amount?: number;
  readonly isRefund?: boolean;
  readonly remark: string;
}

/**
 * 开票记录 / 收款记录。持有单据自己的 view（财务）走单据列表端点，单号可点、开票带发票号码；
 * 只持客户的窄读（销售）走 `/customers/:id/finance-ledger`，四列、单号不是链接。
 */
function FinanceTab({ customerId, kind }: {
  readonly customerId: string; readonly kind: FinanceKind;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const own = useCan(LEDGER_PERMISSIONS[kind]);
  const narrow = useCan(LEDGER_PERMISSIONS.ledger);
  const full = own.can;
  const enabled = !own.isPending && !narrow.isPending && (full || narrow.can);
  const listPath = kind === 'invoice' ? 'sale-invoice-records' : 'income-records';
  const base = kind === 'invoice' ? '/sale-invoice-records' : '/income-records';
  const dateLabel = t(kind === 'invoice' ? 'reconciliation.invoiceDate' : 'reconciliation.incomeDate');
  const noLabel = t('reconciliation.docNo');
  const amountLabel = t('reconciliation.totalAmount');
  const remarkLabel = t('erp.fields.note');
  const amountOf = useCallback((row: FinanceRow): number | undefined => row.totalAmount ?? row.amount, []);
  const isRefundRow = useCallback((row: FinanceRow): boolean => {
    const value = amountOf(row);
    return kind === 'income' && (row.isRefund === true || (typeof value === 'number' && value < 0));
  }, [kind, amountOf]);
  const amountText = useCallback((row: FinanceRow): string | undefined => {
    const value = amountOf(row);
    if (typeof value !== 'number') return undefined;
    const signed = kind === 'income' && row.isRefund === true && value > 0 ? -value : value;
    return signed < 0 ? `-${formatAmount(Math.abs(signed), locale)}` : formatAmount(signed, locale);
  }, [kind, locale, amountOf]);

  const columns = useMemo<ColumnDef<FinanceRow, unknown>[]>(() => {
    const cols: ColumnDef<FinanceRow, unknown>[] = [{
      id: 'docNo', header: noLabel,
      cell: ({ row }) => (
        <span className='inline-flex items-center gap-1'>
          {full && row.original.id
            ? <RecordLink to={`${base}/${encodeURIComponent(row.original.id)}`}>{row.original.docNo}</RecordLink>
            : row.original.docNo}
          {isRefundRow(row.original)
            ? <span className='text-xs font-medium text-destructive'>{t('reconciliation.refund')}</span>
            : null}
        </span>
      ),
    }];
    if (kind === 'invoice' && full) cols.push({
      id: 'invoiceNo', header: t('customers.ledger.invoiceNo'), cell: ({ row }) => row.original.invoiceNo ?? <Dash />,
    });
    cols.push(
      { id: 'date', header: dateLabel, cell: ({ row }) => row.original.date ?? <Dash /> },
      {
        id: 'amount', header: amountLabel,
        cell: ({ row }) => {
          const text = amountText(row.original);
          if (text === undefined) return <Dash />;
          return (
            <span className={isRefundRow(row.original)
              ? 'tabular-nums text-right text-destructive' : 'tabular-nums text-right'}>
              {text}
            </span>
          );
        },
      },
      { id: 'remark', header: remarkLabel, cell: ({ row }) => row.original.remark || <Dash /> },
    );
    return cols;
  }, [full, base, kind, noLabel, dateLabel, amountLabel, remarkLabel, t, amountText, isRefundRow]);
  return (
    <LedgerTable<FinanceRow>
      path={full
        ? `${listPath}?${ledgerQuery(customerId)}`
        : `customers/${encodeURIComponent(customerId)}/finance-ledger?kind=${kind}`}
      enabled={enabled}
      columns={columns}
      rowLink={(row) => (full && row.original.id
        ? `${base}/${encodeURIComponent(row.original.id)}`
        : undefined)}
      rowId={(row) => row.id ?? `${row.docNo}-${row.date}`}
      columnLabels={{
        docNo: noLabel, invoiceNo: t('customers.ledger.invoiceNo'), date: dateLabel, amount: amountLabel, remark: remarkLabel,
      }}
      renderCard={(row) => {
        const text = amountText(row.original);
        const refund = isRefundRow(row.original);
        return (
          <RecordCardShell
            to={full && row.original.id
              ? `${base}/${encodeURIComponent(row.original.id)}`
              : undefined}
            aria-label={row.original.docNo}
            className='flex flex-col gap-1 text-sm'
          >
            <span className='flex items-center gap-1'>
              {full && row.original.id
                ? <RecordLink to={`${base}/${encodeURIComponent(row.original.id)}`}>{row.original.docNo}</RecordLink>
                : <span className='font-medium'>{row.original.docNo}</span>}
              {refund
                ? <span className='text-xs font-medium text-destructive'>{t('reconciliation.refund')}</span>
                : null}
            </span>
            <span className='text-muted-foreground'>{row.original.date ?? <Dash />}</span>
            {text === undefined
              ? <Dash />
              : <span className={refund ? 'tabular-nums text-right text-destructive' : 'tabular-nums text-right'}>{text}</span>}
            {row.original.remark ? <span className='break-words'>{row.original.remark}</span> : null}
          </RecordCardShell>
        );
      }}
    />
  );
}
