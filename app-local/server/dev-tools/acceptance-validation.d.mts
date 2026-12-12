import type {
  AcceptanceChecklistRow,
  AcceptanceVerdictRecord,
} from './acceptance.js';

/** 与 acceptance.ts 共用的校验入口；实现只有 acceptance-validation.mjs 一份。 */
export declare const ACCEPTANCE_VERDICTS: readonly string[];
export declare const USER_VERDICTS: readonly ('pass' | 'fail')[];
export declare const DOMAIN_LINKS: Readonly<
  Record<string, Readonly<{ readonly title: string; readonly url: string }>>
>;

export declare class InvalidAcceptanceChecklist extends Error {
  constructor(detail: string);
}

export declare function linkFor(
  id: string,
  landing: string,
): Readonly<{ readonly title: string; readonly url: string }>;
export declare function parseChecklistMarkdown(raw: string): readonly AcceptanceChecklistRow[];
export declare function parseChecklist(raw: unknown): readonly AcceptanceChecklistRow[];
export declare function emptyAcceptanceState(): readonly AcceptanceVerdictRecord[];
export declare function normalizeAcceptanceState(
  value: unknown,
): readonly AcceptanceVerdictRecord[];
export declare function verdictError(value: unknown): string | null;
export declare function appendVerdict(
  state: readonly AcceptanceVerdictRecord[],
  id: string,
  verdict: 'pass' | 'fail',
  note: string,
  at: string,
): readonly AcceptanceVerdictRecord[];
export declare function latestVerdict(
  state: readonly AcceptanceVerdictRecord[],
  id: string,
): AcceptanceVerdictRecord | null;
