/**
 * 待验收事项页的视图模型：从端点响应里切组、按域分组、整理草稿。
 * 只读响应 + 提交结论，不改入库清单；状态由端点写进本机 `.local/acceptance/state.json`。
 * 形状与 `server/dev-tools/acceptance.ts` 一一对应。
 */

export type AcceptanceVerdict = 'pass' | 'fail';
export type AcceptanceGroup = 'pending' | 'answered';

export interface AcceptanceLink {
  readonly title: string;
  readonly url: string;
}

/** 编译脚本产出并入库的一行。 */
export interface AcceptanceChecklistRow {
  readonly id: string;
  readonly domain: string;
  readonly name: string;
  readonly lane: string;
  readonly status: string;
  readonly criteria: string;
  readonly verdict: string;
  readonly links: readonly AcceptanceLink[];
}

/** 本机状态里的一条：过/不过、可选备注、时刻。 */
export interface AcceptanceVerdictRecord {
  readonly id: string;
  readonly verdict: AcceptanceVerdict;
  readonly note?: string;
  readonly at: string;
}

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

export interface DomainGroup {
  readonly domain: string;
  readonly items: readonly AcceptanceItem[];
}

export interface DomainCount {
  readonly domain: string;
  readonly total: number;
  readonly answered: number;
}

/** 一张卡的草稿只归卡自己持有；页面在提交时从命令式句柄读。 */
export interface Draft {
  readonly verdict: AcceptanceVerdict | '';
  readonly note: string;
}

export const emptyDraft: Draft = { verdict: '', note: '' };

export function isMarked(draft: Draft): boolean {
  return draft.verdict === 'pass' || draft.verdict === 'fail';
}

/** 端点已按清单次序排好；这里只切组，保持它的次序。 */
export function inGroup(
  snapshot: AcceptanceSnapshot | null,
  group: AcceptanceGroup,
): readonly AcceptanceItem[] {
  return (snapshot?.items ?? []).filter((item) => item.group === group);
}

/** 按域分组，域内保持清单次序。 */
export function byDomain(
  items: readonly AcceptanceItem[],
): readonly DomainGroup[] {
  const groups = new Map<string, AcceptanceItem[]>();
  for (const item of items) {
    const list = groups.get(item.domain) ?? [];
    list.push(item);
    groups.set(item.domain, list);
  }
  return [...groups].map(([domain, list]) => ({ domain, items: list }));
}

/** 每域的总数与本次已验收数，按总数从多到少。 */
export function domainCounts(
  snapshot: AcceptanceSnapshot | null,
): readonly DomainCount[] {
  const map = new Map<string, DomainCount>();
  for (const item of snapshot?.items ?? []) {
    const entry = map.get(item.domain) ?? {
      domain: item.domain,
      total: 0,
      answered: 0,
    };
    map.set(item.domain, {
      domain: item.domain,
      total: entry.total + 1,
      answered: entry.answered + (item.group === 'answered' ? 1 : 0),
    });
  }
  return [...map.values()].sort(
    (left, right) => right.total - left.total || left.domain.localeCompare(right.domain),
  );
}

export function percent(answered: number, total: number): number {
  return total === 0 ? 0 : Math.round((answered / total) * 100);
}
