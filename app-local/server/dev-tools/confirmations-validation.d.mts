import type {
  ConfirmationQuestion,
  ConfirmationState,
  ConfirmationStatus,
} from './confirmations.js';

/** 与 confirmations.ts 共用的校验入口；实现只有 confirmations-validation.mjs 一份。 */
export declare const CONFIRMATION_STATUSES: readonly ConfirmationStatus[];
export declare const MAX_ANSWER_LENGTH: number;

export declare class InvalidConfirmationList extends Error {
  constructor(detail: string);
}

export declare function parseQuestionList(
  raw: string,
): readonly ConfirmationQuestion[];
export declare function emptyConfirmationState(): ConfirmationState;
export declare function normalizeConfirmationState(value: unknown): ConfirmationState;
export declare function parseStateFile(raw: string): ConfirmationState;
