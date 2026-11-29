import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-092 的业务资源声明（只声明，不查库、不赋权）。
 *
 * 四个动作写全，没有删除、没有从 received/void 回退的动作。`lookup` 只挂窄读列，
 * 不给整张表；`view` 才挂打印列表所需的列。追溯不在这里声明整项读动作，
 * 走 workOrders / workReports / inventory 的既有单据读权限逐段裁。
 * 默认授权由 036 种子与 upgrade-r092-product-units 写；本片没有页面，不做 ui.place。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const LOOKUP_READ = [
  'id', 'unitCode', 'workOrderId', 'status',
] as const;
const LIST_READ = [
  'id', 'unitCode', 'itemId', 'workOrderId', 'workOrderOperationId', 'batchNo',
  'reportId', 'reportedAt', 'employeeUserId', 'status', 'receiptStockDocId',
  'receiptLineId', 'receivedAt', 'createdById', 'createdAt', 'updatedAt',
] as const;
const GENERATE_WRITE = [
  'unitCode', 'itemId', 'workOrderId', 'status', 'createdById', 'createdAt', 'updatedAt',
] as const;
const VOID_WRITE = ['status', 'updatedAt'] as const;

const read = (fields: readonly string[]) =>
  defineDatabasePermission((permission) =>
    permission.collection('productUnits').read([...fields]));
const write = (readFields: readonly string[], writeFields: readonly string[]) =>
  defineDatabasePermission((permission) =>
    permission.collection('productUnits').read([...readFields]).create([...writeFields]).update([...writeFields]));

export const PRODUCT_UNIT_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'productUnits',
    title: title('authorization.productUnits.tables.productUnits'),
    actions: ['read', 'create', 'update'],
  },
];

export const productUnits = defineCompositeResource('productUnits', (resource) =>
  resource
    .title(title('authorization.productUnits.title'))
    .action('generate', (action) =>
      action
        .title(title('authorization.productUnits.actions.generate'))
        .grant('productUnits', write(LIST_READ, GENERATE_WRITE)))
    .action('view', (action) =>
      action
        .title(title('authorization.productUnits.actions.view'))
        .grant('productUnits', read(LIST_READ)))
    .action('void', (action) =>
      action
        .title(title('authorization.productUnits.actions.void'))
        .grant('productUnits', write(LIST_READ, VOID_WRITE)))
    .action('lookup', (action) =>
      action
        .title(title('authorization.productUnits.actions.lookup'))
        .grant('productUnits', read(LOOKUP_READ))),
);

export const PRODUCT_UNIT_RESOURCES = [productUnits.build()] as const;
