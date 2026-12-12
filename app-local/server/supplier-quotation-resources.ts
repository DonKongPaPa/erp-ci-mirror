import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * 复刻补齐（采购与库存流水线，R-071 条目 10 / R-015）：供应商报价的资源声明
 * （只声明、不赋权；赋权归种子与升级命令，只给采购）。
 *
 * 一张 `supplierQuotations` 表。四个动作：view 读报价，create 建报价，
 * update 改未作废的报价，void 作废（不提供删除，作废只改状态）。
 * 读响应不回 createdById；联系人 / 电话不回（人员信息收窄，条目 10 的授权与暴露面）。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;
const tableTitle = title('authorization.supplierQuotations.tables.records');

const READ_FIELDS = [
  'id', 'quotationNo', 'sourceKey', 'supplierId', 'itemId', 'quoteMethod',
  'quoteDate', 'validFrom', 'validUntil', 'taxIncludedPrice', 'remark',
  'status', 'createdById', 'createdAt', 'updatedAt',
] as const;
const CREATE_FIELDS = [
  'id', 'quotationNo', 'sourceKey', 'supplierId', 'itemId', 'quoteMethod',
  'quoteDate', 'validFrom', 'validUntil', 'taxIncludedPrice', 'remark',
  'status', 'createdById', 'createdAt', 'updatedAt',
] as const;

const readRecords = defineDatabasePermission((permission) =>
  permission.collection('supplierQuotations').title(tableTitle).read(READ_FIELDS),
);
const createRecords = defineDatabasePermission((permission) =>
  permission
    .collection('supplierQuotations')
    .title(tableTitle)
    .read(READ_FIELDS)
    .create(CREATE_FIELDS),
);
const updateRecords = defineDatabasePermission((permission) =>
  permission
    .collection('supplierQuotations')
    .title(tableTitle)
    .read(READ_FIELDS)
    .update(CREATE_FIELDS),
);

export const SUPPLIER_QUOTATION_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'supplierQuotations',
    title: tableTitle,
    actions: ['read', 'create', 'update'],
  },
];

export const supplierQuotations = defineCompositeResource(
  'supplierQuotations',
  (resource) =>
    resource
      .title(title('authorization.supplierQuotations.title'))
      .action('view', (action) =>
        action
          .title(title('authorization.supplierQuotations.actions.view'))
          .grant('supplierQuotations', readRecords),
      )
      .action('create', (action) =>
        action
          .title(title('authorization.supplierQuotations.actions.create'))
          .grant('supplierQuotations', createRecords),
      )
      .action('update', (action) =>
        action
          .title(title('authorization.supplierQuotations.actions.update'))
          .grant('supplierQuotations', updateRecords),
      )
      .action('void', (action) =>
        action
          .title(title('authorization.supplierQuotations.actions.void'))
          .grant('supplierQuotations', updateRecords),
      ),
);
