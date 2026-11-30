import { defineRecordAccess } from '@nocobase/authorization/core';
import { condition } from '@nocobase/app-plugin-authorization/server';

/**
 * R-080 一期第二片：`view`（仅本人提交的更正申请）用的记录范围键。
 *
 * 只盖申请表，比较申请人标识 requestedByUserId；审批人走 review（无范围，看全部）。
 * 键名与种子 202611280042 逐字一致。
 */
export const DOCUMENT_CORRECTION_CREATOR_OWN = 'documentCorrections.creatorOwn';

const creatorOwn = defineRecordAccess(DOCUMENT_CORRECTION_CREATOR_OWN, (access) =>
  access
    .title({
      key: 'authorization.recordAccess.documentCorrectionCreator',
      ns: 'app-local',
    })
    .collections('documentCorrections')
    .resolver(({ principal, collection }) =>
      collection === 'documentCorrections' && principal.type === 'user'
        ? condition('requestedByUserId', '$eq', principal.id)
        : false,
    ),
).build();

export const DOCUMENT_CORRECTION_RECORD_ACCESS = [creatorOwn] as const;

export const DOCUMENT_CORRECTION_SCOPE_REFERENCES = {
  documentCorrections: {
    key: DOCUMENT_CORRECTION_CREATOR_OWN,
    collections: ['documentCorrections'],
  },
} as const;
