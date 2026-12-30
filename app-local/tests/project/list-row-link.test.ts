import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * R-101：新增有详情路由的列表页必须进这张清单。
 *
 * 有可去地址的列表页（27 个详情路由 + 8 个链到编辑页或关联记录）以及内嵌台账
 * （customers/ledger、customers/customer-ledger、items/entity-table）都必须给
 * `DataTable` 传 `rowLink=`，让桌面整行与手机整卡都可进详情。
 * 清单按 2026-12-20 的盘点写死；新增列表页时把相对 `app-local/client/` 的路径加进来。
 */
const ROW_LINK_FILES = [
  // 27 个页面级列表（对应详情路由）
  'pages/approvals/list.tsx',
  'pages/boms/index.tsx',
  'pages/customers/index.tsx',
  'pages/document-corrections/list.tsx',
  'pages/finance/index.tsx',
  'pages/finance-requests/index.tsx',
  'pages/inspection-results/index.tsx',
  'pages/inspections/index.tsx',
  'pages/internal-production/index.tsx',
  'pages/items/item-list.tsx',
  'pages/material-shortages/index.tsx',
  'pages/order-ledger/index.tsx',
  'pages/orders/order-list.tsx',
  'pages/outsourcing-orders/index.tsx',
  'pages/process-document-changes/index.tsx',
  'pages/production-materials/lists.tsx',
  'pages/purchase-requests/index.tsx',
  'pages/quotations/quotation-list.tsx',
  'pages/reconciliation/list.tsx',
  'pages/returns/index.tsx',
  'pages/stock-docs/index.tsx',
  'pages/stocktaking/index.tsx',
  'pages/suppliers/index.tsx',
  'pages/transfer/index.tsx',
  'pages/work-orders/index.tsx',
  'pages/work-reports/index.tsx',
  'pages/stock/index.tsx',
  // 8 个首列链到编辑页或关联记录的页面级列表
  'pages/biz-dict/dict-list.tsx',
  'pages/contact-records/index.tsx',
  'pages/contact-records/follow-ups.tsx',
  'pages/mes/settings-list.tsx',
  'pages/mes/work-times/index.tsx',
  'pages/settings/default-access.tsx',
  'pages/settings/users.tsx',
  'pages/supplier-quotations/index.tsx',
  // 行有可去地址的内嵌台账
  'pages/customers/ledger.tsx',
  'pages/customers/customer-ledger.tsx',
  'pages/items/entity-table.tsx',
] as const;

const appLocal = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

describe('list row links (R-101)', () => {
  it.each(ROW_LINK_FILES)('%s wires rowLink into DataTable', (file) => {
    const source = readFileSync(path.join(appLocal, 'client', file), 'utf8');
    expect(
      source.includes('rowLink='),
      `${file} 没有 rowLink=；有可去地址的列表页必须把整行/整卡接到详情`,
    ).toBe(true);
  });
});
