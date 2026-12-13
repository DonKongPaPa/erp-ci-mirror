import { describe, expect, it } from 'vitest';

import { requiredObjectDimensions } from '../../client/pages/reports/model.ts';
import {
  REPORT_DEFINITION_BY_KEY,
  REPORT_DEFINITIONS,
} from '../../server/providers/report-definitions.ts';

/**
 * RS-RPT-002「先选对象才出列」：设计 R-078.md:262 只写「由定义维度与页面控制」，
 * 没写逐张的必填维度；任务书给的保守口径是「维度含物品或仓库的，至少选一个」。
 * 本地图逐张写死结论，新增报表时按同一口径补一行。
 */
const REQUIRED_OBJECT_DIMENSIONS: Readonly<Record<string, readonly string[]>> = {
  purchase_detail: ['warehouse', 'item'],
  purchase_tracking: [],
  purchase_summary_by_supplier: ['warehouse'],
  purchase_return_stats: ['item'],
  inspection_records: ['item'],
  purchase_reconciliation: [],
  sales_detail: ['item'],
  sales_tracking: [],
  sales_summary_by_customer: ['warehouse'],
  purchase_summary_by_item: ['warehouse', 'item'],
  purchase_price_trend: ['item'],
  sales_summary_by_item: ['warehouse', 'item'],
  sales_summary_by_salesperson: ['warehouse'],
  sales_return_stats: ['item'],
  quotation_detail: ['item'],
  sales_reconciliation: [],
  sales_income_expense: [],
  sales_delivery: ['item'],
  sales_target_completion: [],
  stock_movement_detail: ['item', 'warehouse'],
  sales_issue_detail: ['item', 'warehouse'],
  purchase_receipt_detail: ['item', 'warehouse'],
  stock_summary: ['item', 'warehouse'],
  stock_batch_query: ['item', 'warehouse'],
  stock_slow_moving_query: ['item', 'warehouse'],
  income_expense_detail: [],
  invoice_receipt_detail: [],
  sale_invoice_detail: [],
  income_record_detail: [],
  expense_record_detail: [],
  customer_churn_warning: [],
  // 生15 的「不良物品」筛选项 filter 类型是 item，按同一口径算对象维度（本片判断，报告里说明）。
  defect_analysis: ['defectItem'],
  maintenance_task_detail: [],
  production_cost_analysis: ['item'],
};

describe('report required object dimensions (RS-RPT-002)', () => {
  it('every known report declaration agrees with the conclusion table', () => {
    for (const [key, expected] of Object.entries(REQUIRED_OBJECT_DIMENSIONS)) {
      const definition = REPORT_DEFINITION_BY_KEY.get(key);
      expect(definition, `${key} 必须在 REPORT_DEFINITIONS 里`).toBeDefined();
      expect(requiredObjectDimensions(definition!), `${key} 的必填对象维度`)
        .toEqual(expected);
    }
  });

  it('only reports with item / warehouse declarations are gated', () => {
    const gated = REPORT_DEFINITIONS
      .filter((definition) => requiredObjectDimensions(definition).length > 0)
      .map((definition) => definition.key);
    expect(gated).toEqual(
      Object.entries(REQUIRED_OBJECT_DIMENSIONS)
        .filter(([, dimensions]) => dimensions.length > 0)
        .map(([key]) => key),
    );
  });
});
