import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  recordAccess,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

import { DOCUMENT_CORRECTION_SCOPE_REFERENCES } from './document-correction-record-access.js';

/**
 * R-080 一期第二片：更正申请的资源声明（只声明、不查库、不赋权）。
 *
 * 三个动作：`request` 发起与撤回、`view` 只看本人（记录范围键）、`review` 看全部。
 * 不登记删除：撤回是状态而不是 DELETE；`details` 里的价格由读详情端点按原单据的
 * 价格动作裁，列本身不回邮箱、手机、部门或姓名以外的信息。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;
const tableTitle = title('authorization.documentCorrections.tables.requests');

/** 与接口契约的窄列一致；没有邮箱、手机、部门。 */
const REQUEST_READ = [
  'id', 'docType', 'docId', 'docNo', 'reason', 'details', 'status',
  'approvalId', 'requestedByUserId', 'requestId', 'createdAt', 'decidedAt',
] as const;
const REQUEST_WRITE = ['docType', 'docId', 'reason', 'details', 'status', 'approvalId'] as const;

export const DOCUMENT_CORRECTION_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'documentCorrections',
    title: tableTitle,
    actions: ['read', 'create', 'update'],
  },
];

const readOwn = defineDatabasePermission((permission) =>
  permission
    .collection('documentCorrections')
    .title(tableTitle)
    .read(REQUEST_READ)
    .options(
      DOCUMENT_CORRECTION_SCOPE_REFERENCES.documentCorrections,
      recordAccess.allRecords,
    )
    .default(recordAccess.allRecords),
);
const writeOwn = defineDatabasePermission((permission) =>
  permission
    .collection('documentCorrections')
    .title(tableTitle)
    .read(REQUEST_READ)
    .create(REQUEST_WRITE)
    .update(REQUEST_WRITE)
    .options(
      DOCUMENT_CORRECTION_SCOPE_REFERENCES.documentCorrections,
      recordAccess.allRecords,
    )
    .default(recordAccess.allRecords),
);
const reviewAll = defineDatabasePermission((permission) =>
  permission.collection('documentCorrections').title(tableTitle).read(REQUEST_READ),
);

export const documentCorrections = defineCompositeResource(
  'documentCorrections',
  (resource) =>
    resource
      .title(title('authorization.documentCorrections.title'))
      .action('request', (action) =>
        action
          .title(title('authorization.documentCorrections.actions.request'))
          .grant('documentCorrections', writeOwn),
      )
      .action('view', (action) =>
        action
          .title(title('authorization.documentCorrections.actions.view'))
          .grant('documentCorrections', readOwn),
      )
      .action('review', (action) =>
        action
          .title(title('authorization.documentCorrections.actions.review'))
          .grant('documentCorrections', reviewAll),
      ),
);
