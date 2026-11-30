import type {
  ConfirmationQuestion,
  ConfirmationState,
  ConfirmationStatus,
} from './confirmations.js';

/** 与 confirmations.ts 共用的校验入口；实现只有 confirmations-validation.mjs 一份。 */
export declare const CONFIRMATION_STATUSES: readonly ConfirmationStatus[];
export declare const MAX_ANSWER_LENGTH: number;
export declare const CONFIRMATION_ATTACHMENT_MAX_BYTES: number;
export declare const CONFIRMATION_LINK_TITLE_MAX: number;
export declare const CONFIRMATION_LINK_URL_MAX: number;

export declare class InvalidConfirmationList extends Error {
  constructor(detail: string);
}

export declare function parseQuestionList(
  raw: string,
  options?: { readonly strictExtras?: boolean },
): readonly ConfirmationQuestion[];
export declare function emptyConfirmationState(): ConfirmationState;
export declare function normalizeConfirmationState(value: unknown): ConfirmationState;
export declare function parseStateFile(raw: string): ConfirmationState;

export interface QuestionAttachmentShape {
  readonly file: string;
  readonly name: string;
}
export interface AnswerAttachmentShape extends QuestionAttachmentShape {
  readonly size: number;
  readonly at: string;
}
export interface ConfirmationLinkShape {
  readonly title: string;
  readonly url: string;
}

export declare function sanitizeAttachmentName(value: unknown): string;
export declare function imageUploadError(upload: {
  readonly name: unknown;
  readonly type: unknown;
  readonly size: unknown;
  readonly bytes: Uint8Array;
}): string | null;
export declare function asQuestionAttachment(
  value: unknown,
  id: string,
): QuestionAttachmentShape | undefined;
export declare function asAnswerAttachment(
  value: unknown,
  id: string,
): AnswerAttachmentShape | undefined;
export declare function asConfirmationLink(
  value: unknown,
): ConfirmationLinkShape | undefined;
export declare function isInternalConfirmationLink(url: unknown): boolean;
