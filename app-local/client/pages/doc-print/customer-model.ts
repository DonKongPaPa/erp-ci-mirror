import { formatAmount, formatNumber } from '../orders/model.js';

/**
 * R-132：给客户看的报价单 / 销售订单打印数据与「复制单据文字」的纯文本。
 * 形状与 `server/routes/doc-print-schemas.ts` 的两个客户打印 schema 一致：
 * 只有公司信息、单号日期、客户与单据头联系方式、明细、合计、备注、经办人与作废标记。
 */
export interface PrintCompanyInfo {
  readonly name: string;
  readonly address: string;
  readonly phone: string;
  readonly bankName: string;
  readonly accountNo: string;
}

export interface CustomerPrintLine {
  readonly seq: number;
  readonly itemName: string;
  readonly spec: string | null;
  readonly unit: string;
  readonly qty: number;
  readonly price: number | null;
  readonly deliveryDate: string | null;
}

export interface CustomerPrintBase {
  readonly docType: 'quotation' | 'sales_order';
  readonly company: PrintCompanyInfo;
  readonly docNo: string;
  readonly docDate: string;
  readonly customerName: string;
  readonly contactName?: string;
  readonly contactPhone?: string;
  readonly deliveryAddress?: string;
  readonly lines: readonly CustomerPrintLine[];
  readonly remark: string;
  readonly handlerName: string;
  readonly voided: boolean;
}

export interface QuotationPrintData extends CustomerPrintBase {
  readonly docType: 'quotation';
  readonly validUntil: string | null;
  readonly totals: {
    readonly taxIncludedTotal: number | null;
    readonly taxExcludedTotal: number | null;
    readonly taxTotal: number | null;
    readonly discountAmount: number | null;
    readonly payableTotal: number | null;
  };
}

export interface SalesOrderPrintData extends CustomerPrintBase {
  readonly docType: 'sales_order';
  readonly totals: {
    readonly taxIncludedTotal: number | null;
    readonly taxExcludedTotal: number | null;
    readonly taxTotal: number | null;
  };
}

export type CustomerPrintData = QuotationPrintData | SalesOrderPrintData;

export type CustomerPrintKind = 'quotation' | 'sales-order';

export const CUSTOMER_PRINT_KINDS: Readonly<
  Record<
    CustomerPrintKind,
    {
      readonly resource: string;
      readonly param: 'quotationId' | 'salesOrderId';
    }
  >
> = {
  quotation: { resource: 'docPrintQuotation', param: 'quotationId' },
  'sales-order': { resource: 'docPrintSalesOrder', param: 'salesOrderId' },
};

export const customerPrintPath = (
  kind: CustomerPrintKind,
  id: string,
): string => `doc-print/${kind}/${encodeURIComponent(id)}`;

export const customerPrintRoute = (
  kind: CustomerPrintKind,
  id: string,
): string => `/doc-print/${kind}/${encodeURIComponent(id)}`;

const money = (value: number | null | undefined, locale: string): string =>
  value === null || value === undefined ? '—' : formatAmount(value, locale);

/** 把单据排成干净的纯文本（给微信等直接粘贴）；不带导航、库存与内部状态码。 */
export function formatCustomerPrintText(
  data: CustomerPrintData,
  t: (key: string) => string,
  locale: string,
): string {
  const title = t(
    data.docType === 'quotation'
      ? 'docPrint.title.quotation'
      : 'docPrint.title.salesOrder',
  );
  const rows: string[] = [
    `${title} ${data.docNo}${data.voided ? t('docPrint.customer.voidedTag') : ''}`,
    `${t('docPrint.customer.date')}：${data.docDate}`,
  ];
  if (data.docType === 'quotation') {
    rows.push(
      `${t('docPrint.customer.validUntil')}：${data.validUntil ?? '—'}`,
    );
  }
  rows.push(`${t('docPrint.customer.customer')}：${data.customerName}`);
  if (data.contactName)
    rows.push(`${t('docPrint.customer.contactName')}：${data.contactName}`);
  if (data.contactPhone)
    rows.push(`${t('docPrint.customer.contactPhone')}：${data.contactPhone}`);
  if (data.deliveryAddress)
    rows.push(
      `${t('docPrint.customer.deliveryAddress')}：${data.deliveryAddress}`,
    );

  for (const line of data.lines) {
    const parts = [
      `${line.seq}. ${line.itemName}`,
      line.spec ?? '',
      line.unit,
      formatNumber(line.qty, locale),
      money(line.price, locale),
      line.deliveryDate ?? '—',
    ].filter((part) => part !== '');
    rows.push(parts.join(' / '));
  }

  rows.push(
    `${t('docPrint.customer.taxIncludedTotal')}：${money(data.totals.taxIncludedTotal, locale)}`,
  );
  rows.push(
    `${t('docPrint.customer.taxExcludedTotal')}：${money(data.totals.taxExcludedTotal, locale)}`,
  );
  rows.push(
    `${t('docPrint.customer.taxTotal')}：${money(data.totals.taxTotal, locale)}`,
  );
  if (data.docType === 'quotation') {
    rows.push(
      `${t('docPrint.customer.discountAmount')}：${money(data.totals.discountAmount, locale)}`,
    );
    rows.push(
      `${t('docPrint.customer.payableTotal')}：${money(data.totals.payableTotal, locale)}`,
    );
  }
  if (data.remark)
    rows.push(`${t('docPrint.customer.remark')}：${data.remark}`);
  if (data.handlerName)
    rows.push(`${t('docPrint.customer.handler')}：${data.handlerName}`);
  return rows.join('\n');
}

/** 落款 / 抬头里显示的公司信息：只列非空项，避免空行。 */
export function companyDisplayLines(company: PrintCompanyInfo): readonly {
  readonly labelKey: string;
  readonly value: string;
}[] {
  const entries: readonly [string, string][] = [
    ['companyInfo.name', company.name],
    ['companyInfo.address', company.address],
    ['companyInfo.phone', company.phone],
    ['companyInfo.bankName', company.bankName],
    ['companyInfo.accountNo', company.accountNo],
  ];
  return entries
    .filter(([, value]) => value.trim() !== '')
    .map(([labelKey, value]) => ({ labelKey, value }));
}

export const hasCompanyInfo = (company: PrintCompanyInfo): boolean =>
  companyDisplayLines(company).length > 0;
