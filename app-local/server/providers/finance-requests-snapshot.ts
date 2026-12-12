/**
 * 请款 / 报销审批提交快照的唯一一份键清单与构造逻辑。
 *
 * 服务端 `finance-requests.ts` 的 snapshot() 与开发态演示数据注入脚本
 * `scripts/dev/demo-data/inject.mjs` 都调用这里，杜绝演示数据自己拼一份残缺快照
 * （旧数据只有 approvers / docNo / demoKey，审批详情的业务页签整屏是「—」）。
 *
 * 这份是共享的源码：服务端按本项目的 ESM 惯例引 `./finance-requests-snapshot.js`，
 * vite/tsc 把它编译进产物；演示脚本用 Node 24 的类型擦除直接引 `.ts`。
 * `demoKey` 这类注入标记由调用方在结果上追加，不属于业务快照。
 */

/** view 是 FinanceRequestView（服务端 viewOf 的输出，或演示数据建单接口的回包）。 */
export interface FinanceRequestSnapshotView {
  readonly id: string;
  readonly docType: string;
  readonly docNo: string;
  readonly requestDate: string;
  readonly expenseTypeCode?: string | null;
  readonly expenseTypeLabel?: string | null;
  readonly amount: number;
  readonly reason: string;
  readonly handler?: unknown;
  readonly projectCode?: string | null;
  readonly projectLabel?: string | null;
  readonly files?: readonly unknown[];
}

export const FINANCE_REQUEST_SNAPSHOT_KEYS: readonly string[] = Object.freeze([
  'id',
  'docType',
  'docNo',
  'requestDate',
  'expenseTypeCode',
  'expenseTypeLabel',
  'amount',
  'reason',
  'handler',
  'projectCode',
  'projectLabel',
  'files',
  'approvers',
]);

/**
 * 从请款 / 报销的窄视图构造提交快照。
 */
export function financeRequestSnapshot(
  view: FinanceRequestSnapshotView,
  approvers: readonly string[],
): Record<string, unknown> {
  const source: Record<string, unknown> = {
    ...view,
    approvers: [...approvers],
    files: view.files ?? [],
  };
  return Object.fromEntries(
    FINANCE_REQUEST_SNAPSHOT_KEYS.map((key) => [key, source[key]]),
  );
}
