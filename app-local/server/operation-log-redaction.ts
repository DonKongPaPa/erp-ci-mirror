/**
 * R-079 读取时的服务端裁剪：价格 / 金额字段按调用方是否持有该单据的价格动作决定
 * 回不回改前改后值。备注跟着单据读权限走，这里不另裁；口令 / 令牌 / 密钥、完整
 * 联系方式、证件号、人员详细在写入时就没存值，读取时自然没有值可裁。
 *
 * 判定写成纯函数，单据详情与全局查询两个端点共用；将来别的角色拿到价格动作也立即生效。
 */
export interface OperationLogLike {
  readonly docType: string;
  readonly changeSummary: unknown;
}

/** 价格 / 金额字段：命中就按价格动作裁，不命中原样回。 */
const PRICE_FIELD_MATCHERS: readonly RegExp[] = [
  /price/u, /amount/u, /total/u, /discount/u, /tax/u,
];

export function isPriceField(field: string): boolean {
  const lower = field.toLowerCase();
  return PRICE_FIELD_MATCHERS.some((matcher) => matcher.test(lower));
}

interface ChangedEntry {
  field: string;
  before?: unknown;
  after?: unknown;
  changed?: true;
}
interface Summary {
  changed: ChangedEntry[];
}

function asSummary(value: unknown): Summary | undefined {
  if (value === null || typeof value !== 'object' || !('changed' in value)) return undefined;
  const changed = (value as { changed?: unknown }).changed;
  return Array.isArray(changed) ? { changed: changed as ChangedEntry[] } : undefined;
}

/** allowPrices=false 时，只把价格 / 金额字段压成 `{ field, changed: true }`，其余不动。 */
export function redactChangeSummary(value: unknown, allowPrices: boolean): unknown {
  if (allowPrices) return value;
  const summary = asSummary(value);
  if (summary === undefined) return value;
  return {
    changed: summary.changed.map((entry) =>
      isPriceField(entry.field) ? { field: entry.field, changed: true as const } : entry,
    ),
  };
}

/**
 * 按每条记录自己的 docType 决定能否看价格。`priceAllowed` 由端点在授权之后给出，
 * 管理员天然持有价格动作，因此回包不裁；只持 operationLogs.query 的角色一律裁。
 */
export function redactOperationLogs<T extends OperationLogLike>(
  items: readonly T[],
  priceAllowed: (docType: string) => boolean,
): T[] {
  return items.map((item) => ({
    ...item,
    changeSummary: redactChangeSummary(
      item.changeSummary,
      priceAllowed(item.docType),
    ),
  }));
}
