import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  recordAccess,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

import { MATERIAL_SHORTAGE_SCOPE_REFERENCES } from './material-shortage-record-access.js';

/**
 * R-019 波 3 加片二：缺料查询三张表合成一个 `materialShortages` 业务资源。
 *
 * 只声明、不赋权 —— 默认 root；四个业务角色由新种子与升级命令补。
 * 三张表都不登记删除：作废进终态。createdById 是审计列，不在任何读授权里。
 * 上表的 lockedBomId / lockedBomVersion 是版本快照；下表的四个数量列与 selected
 * 都是读列。不回两个基准价，也不回人员联系方式。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const queryTitle = title('authorization.materialShortages.tables.queries');
const productTitle = title('authorization.materialShortages.tables.products');
const lineTitle = title('authorization.materialShortages.tables.lines');

const QUERY_READ = [
  'id', 'docNo', 'queryDate', 'status', 'createdAt', 'updatedAt',
] as const;
const QUERY_WRITE = ['queryDate', 'status'] as const;
const PRODUCT_READ = [
  'id', 'queryId', 'productId', 'sets', 'lockedBomId', 'lockedBomVersion',
] as const;
const PRODUCT_WRITE = [
  'queryId', 'productId', 'sets', 'lockedBomId', 'lockedBomVersion',
] as const;
const LINE_READ = [
  'id', 'queryId', 'productRowId', 'itemId', 'demandQty', 'onHandQty',
  'shortageQty', 'selected', 'purchaseRequestId',
] as const;
const LINE_WRITE = [
  'queryId', 'productRowId', 'itemId', 'demandQty', 'onHandQty',
  'shortageQty', 'selected', 'purchaseRequestId',
] as const;

export const MATERIAL_SHORTAGE_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  { name: 'materialShortageQueries', title: queryTitle, actions: ['read', 'create', 'update'] },
  { name: 'materialShortageProducts', title: productTitle, actions: ['read', 'create', 'update'] },
  { name: 'materialShortageLines', title: lineTitle, actions: ['read', 'create', 'update'] },
];

const readQueries = defineDatabasePermission((permission) =>
  permission
    .collection('materialShortageQueries')
    .title(queryTitle)
    .read(QUERY_READ)
    .options(
      MATERIAL_SHORTAGE_SCOPE_REFERENCES.materialShortageQueries,
      recordAccess.allRecords,
    )
    .default(recordAccess.allRecords),
);
const writeQueries = defineDatabasePermission((permission) =>
  permission
    .collection('materialShortageQueries')
    .title(queryTitle)
    .read(QUERY_READ)
    .create(QUERY_WRITE)
    .update(QUERY_WRITE)
    .options(
      MATERIAL_SHORTAGE_SCOPE_REFERENCES.materialShortageQueries,
      recordAccess.allRecords,
    )
    .default(recordAccess.allRecords),
);
const readProducts = defineDatabasePermission((permission) =>
  permission.collection('materialShortageProducts').title(productTitle).read(PRODUCT_READ),
);
const writeProducts = defineDatabasePermission((permission) =>
  permission
    .collection('materialShortageProducts')
    .title(productTitle)
    .read(PRODUCT_READ)
    .create(PRODUCT_WRITE)
    .update(PRODUCT_WRITE),
);
const readLines = defineDatabasePermission((permission) =>
  permission.collection('materialShortageLines').title(lineTitle).read(LINE_READ),
);
const writeLines = defineDatabasePermission((permission) =>
  permission
    .collection('materialShortageLines')
    .title(lineTitle)
    .read(LINE_READ)
    .create(LINE_WRITE)
    .update(LINE_WRITE),
);

export const materialShortages = defineCompositeResource(
  'materialShortages',
  (resource) =>
    resource
      .title(title('authorization.materialShortages.title'))
      .action('view', (action) =>
        action
          .title(title('authorization.materialShortages.actions.view'))
          .grant('materialShortageQueries', readQueries)
          .grant('materialShortageProducts', readProducts)
          .grant('materialShortageLines', readLines),
      )
      .action('create', (action) =>
        action
          .title(title('authorization.materialShortages.actions.create'))
          .grant('materialShortageQueries', writeQueries)
          .grant('materialShortageProducts', writeProducts)
          .grant('materialShortageLines', writeLines),
      )
      .action('update', (action) =>
        action
          .title(title('authorization.materialShortages.actions.update'))
          .grant('materialShortageQueries', writeQueries)
          .grant('materialShortageProducts', writeProducts)
          .grant('materialShortageLines', writeLines),
      )
      .action('convert', (action) =>
        action
          .title(title('authorization.materialShortages.actions.convert'))
          .grant('materialShortageQueries', writeQueries)
          .grant('materialShortageProducts', readProducts)
          .grant('materialShortageLines', writeLines),
      )
      .action('void', (action) =>
        action
          .title(title('authorization.materialShortages.actions.void'))
          .grant('materialShortageQueries', writeQueries),
      ),
);
