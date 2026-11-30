import { INVENTORY_RESOURCE } from '../warehouses/page-id.js';
import { INCOME_RECORDS_RESOURCE, SALE_INVOICE_RECORDS_RESOURCE } from '../reconciliation/page-id.js';
import { QUOTATIONS_RESOURCE } from '../quotations/page-id.js';
import { CUSTOMERS_RESOURCE } from './page-id.js';

/**
 * 客户详情里四个往来页签的读权限（R-096 第二批）。各用各的动作：报价 quotations.view、
 * 出库 inventory.stockView（金额另要 stockPriceView）、开票与收款优先用单据自己的 view，
 * 没有时退到客户的窄读 customers.financeLedgerView（只回单号、日期、金额、备注）。
 */
export const LEDGER_PERMISSIONS = {
  quotation: { resource: QUOTATIONS_RESOURCE, action: 'view' },
  stock: { resource: INVENTORY_RESOURCE, action: 'stockView' },
  stockPrice: { resource: INVENTORY_RESOURCE, action: 'stockPriceView' },
  invoice: { resource: SALE_INVOICE_RECORDS_RESOURCE, action: 'view' },
  income: { resource: INCOME_RECORDS_RESOURCE, action: 'view' },
  ledger: { resource: CUSTOMERS_RESOURCE, action: 'financeLedgerView' },
  incomeCreate: { resource: INCOME_RECORDS_RESOURCE, action: 'create' },
} as const;

export const LEDGER_PAGE_SIZE = 20;

export const ledgerQuery = (customerId: string): string =>
  `customerId=${encodeURIComponent(customerId)}`;
