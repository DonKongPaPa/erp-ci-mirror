/** 与 finance-requests-snapshot.mjs 共用的快照入口；实现只有 .mjs 一份。 */
export declare const FINANCE_REQUEST_SNAPSHOT_KEYS: readonly string[];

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

export declare function financeRequestSnapshot(
  view: FinanceRequestSnapshotView,
  approvers: readonly string[],
): Record<string, unknown>;
