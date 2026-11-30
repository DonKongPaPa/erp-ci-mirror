import {
  SAMPLE_ORDERS,
  filterOrders,
  formatDecimal,
  type OrderRow,
  type SampleQuery,
} from './model.js';

/**
 * R-101 第二版的 AI 查询演示数据。全部内置，不发任何网络请求、不调真实模型：
 * 四个示例问题各对应一组真实的筛选条件，回答里的条数与合计由同一份样例数据算出来，
 * 所以「应用为筛选」之后列表里看到的条数和回答一致。
 */

export type DemoQuestionId =
  | 'partialThisWeek'
  | 'largestAmounts'
  | 'supplierNotArrived'
  | 'buyerThisMonth';

export interface DemoQuestion {
  readonly id: DemoQuestionId;
  readonly patch: Partial<SampleQuery>;
}

/**
 * 「本周」在样例数据里指 2026-11-08 至 2026-11-12（48 张订单覆盖 11-01 至 11-12 的最后五天），
 * 写进设计稿与示例问题的说明里，避免把演示当成真实日历。
 */
export const DEMO_QUESTIONS: readonly DemoQuestion[] = [
  {
    id: 'partialThisWeek',
    patch: {
      status: ['partial'],
      dateFrom: '2026-11-08',
      dateTo: '2026-11-12',
    },
  },
  {
    id: 'largestAmounts',
    patch: { amountMin: '7000' },
  },
  {
    id: 'supplierNotArrived',
    patch: {
      supplierIds: ['sup-1', 'sup-2'],
      status: ['ordered', 'partial'],
    },
  },
  {
    id: 'buyerThisMonth',
    patch: {
      handlerUserIds: ['usr-2'],
      status: ['ordered'],
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
    },
  },
];

/** 回答用的聚合：在「当前列表条件 + 示例问题条件」上算，保证应用后的结果条数一致。 */
export interface DemoAnswer {
  readonly count: number;
  readonly sum: string;
  readonly topOrders: readonly {
    readonly orderNo: string;
    readonly amount: string;
  }[];
}

export function demoAnswer(
  query: SampleQuery,
  question: DemoQuestion,
): DemoAnswer {
  const rows = filterOrders(SAMPLE_ORDERS, {
    ...query,
    ...question.patch,
    view: 'orders',
    page: 1,
  });
  const sum = rows.reduce((total, row) => total + Number(row.amount), 0);
  return {
    count: rows.length,
    sum: formatDecimal(sum.toFixed(2), 2),
    topOrders: [...rows]
      .sort((left: OrderRow, right: OrderRow) => {
        return Number(right.amount) - Number(left.amount);
      })
      .slice(0, 3)
      .map((row) => ({ orderNo: row.orderNo, amount: row.amount })),
  };
}

/**
 * 页面交给对话的界面上下文（与框架 `PageUIItem` 同形：`{ kind, id, ...JSON }`）。
 *
 * **它不是授权来源**：浏览器传来的 id 与 JSON 不授予任何记录或工具的权限；真实面板
 * 由服务端按登录用户的授权重新解析，界面上下文只帮助模型理解「用户在看什么」。
 */
export interface PageUIItemLike {
  readonly kind: string;
  readonly id: string;
  readonly page: string;
  readonly mode: string;
  readonly filters: Readonly<Record<string, string>>;
  readonly resultCount: number;
  readonly pageNumber: number;
  readonly pageSize: number;
  readonly sort: string;
  readonly order: string;
}

export function pageUIItem(query: SampleQuery, total: number): PageUIItemLike {
  const filters: Record<string, string> = {};
  if (query.q) filters.q = query.q;
  if (query.status.length > 0) filters.status = query.status.join(',');
  if (query.supplierIds.length > 0) {
    filters.supplierIds = query.supplierIds.join(',');
  }
  if (query.itemIds.length > 0) filters.itemIds = query.itemIds.join(',');
  if (query.warehouseIds.length > 0) {
    filters.warehouseIds = query.warehouseIds.join(',');
  }
  if (query.handlerUserIds.length > 0) {
    filters.handlerUserIds = query.handlerUserIds.join(',');
  }
  if (query.dateFrom) filters.dateFrom = query.dateFrom;
  if (query.dateTo) filters.dateTo = query.dateTo;
  if (query.amountMin) filters.amountMin = query.amountMin;
  if (query.amountMax) filters.amountMax = query.amountMax;
  if (query.qtyMin) filters.qtyMin = query.qtyMin;
  if (query.qtyMax) filters.qtyMax = query.qtyMax;
  if (query.hasBatch) filters.hasBatch = 'true';
  return {
    kind: 'design-sample-list',
    id: query.view === 'orders' ? 'purchase-orders' : 'stock-on-hand',
    page: query.view,
    mode: query.mode,
    filters,
    resultCount: total,
    pageNumber: query.page,
    pageSize: query.pageSize,
    sort: query.sort,
    order: query.order,
  };
}
