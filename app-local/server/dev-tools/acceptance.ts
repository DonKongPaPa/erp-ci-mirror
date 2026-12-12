/**
 * 待验收事项的读与算：纯函数，不读文件、不碰数据库，便于按验收标准逐条测。
 *
 * 入库的清单在 `HANDOFF/tasks/acceptance-checklist.json`；用户当场标的结论在不入库的
 * `.local/acceptance/state.json`。这里只进开发环境（见 `server/embedded.ts`），
 * 部署产物没有这个文件（R-073）。
 */

import {
  ACCEPTANCE_VERDICTS,
  DOMAIN_LINKS,
  USER_VERDICTS,
  appendVerdict,
  emptyAcceptanceState,
  latestVerdict,
  linkFor,
  normalizeAcceptanceState,
  parseChecklist,
  parseChecklistMarkdown,
  verdictError,
  InvalidAcceptanceChecklist,
} from './acceptance-validation.mjs';

export {
  ACCEPTANCE_VERDICTS,
  DOMAIN_LINKS,
  USER_VERDICTS,
  appendVerdict,
  emptyAcceptanceState,
  latestVerdict,
  linkFor,
  normalizeAcceptanceState,
  parseChecklist,
  parseChecklistMarkdown,
  verdictError,
  InvalidAcceptanceChecklist,
};

export type AcceptanceVerdict = 'pass' | 'fail';
export type AcceptanceGroup = 'pending' | 'answered';

export interface AcceptanceLink {
  readonly title: string;
  readonly url: string;
}

/** 编译脚本产出并入库的一行；列的含义见 `wiki/项目决策/需求/复刻功能语义清单.md`。 */
export interface AcceptanceChecklistRow {
  readonly id: string;
  readonly domain: string;
  readonly name: string;
  /** 清单的「本应用落点」原文；链接由它或域默认入口推出。 */
  readonly lane: string;
  /** 当前差距状态原文（已实现 / 部分 / 未做 / …）。 */
  readonly status: string;
  /** 语义验收口径原文。 */
  readonly criteria: string;
  /** 清单第 9 列：待验收 / 验收通过 / 验收不通过。 */
  readonly verdict: string;
  readonly links: readonly AcceptanceLink[];
}

/** 本机状态文件里的一条；note 可空，按 id 只取最后一条。 */
export interface AcceptanceVerdictRecord {
  readonly id: string;
  readonly verdict: AcceptanceVerdict;
  readonly note?: string;
  readonly at: string;
}

export type AcceptanceState = readonly AcceptanceVerdictRecord[];

export interface AcceptanceItem extends AcceptanceChecklistRow {
  readonly group: AcceptanceGroup;
  readonly latest: AcceptanceVerdictRecord | null;
}

export interface AcceptanceSnapshot {
  readonly generatedAt: string;
  readonly counts: {
    readonly pending: number;
    readonly answered: number;
  };
  readonly items: readonly AcceptanceItem[];
}

export function groupFor(
  row: AcceptanceChecklistRow,
  state: AcceptanceState,
): AcceptanceGroup {
  return latestVerdict(state, row.id) === null ? 'pending' : 'answered';
}

/** 按清单原次序切组；页面只管分页与筛选，不在这里排序。 */
export function buildSnapshot(
  rows: readonly AcceptanceChecklistRow[],
  state: AcceptanceState,
  generatedAt: string = new Date().toISOString(),
): AcceptanceSnapshot {
  const items: AcceptanceItem[] = rows.map((row) => ({
    ...row,
    group: groupFor(row, state),
    latest: latestVerdict(state, row.id),
  }));
  const count = (group: AcceptanceGroup): number =>
    items.filter((item) => item.group === group).length;
  return {
    generatedAt,
    counts: { pending: count('pending'), answered: count('answered') },
    items,
  };
}
