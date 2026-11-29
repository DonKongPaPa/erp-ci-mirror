import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-020 复刻波 3 加片三：领料单与退料单各四张业务动作，不做 ui.place（本片没有页面）。
 *
 * 只声明能做什么，不赋权：默认授权在新种子 202611280037 与
 * `authz upgrade-r020-work-order-materials` 里。人员字段不进这些表，
 * 明细的 item 摘要由服务用已授权的物料读权限收窄成五列。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const ISSUE_HEADER_READ = [
  'id', 'docNo', 'workOrderId', 'issueDate', 'warehouseId', 'status',
  'remark', 'createdById', 'createdAt', 'updatedAt',
] as const;
const ISSUE_HEADER_WRITE = [
  'workOrderId', 'issueDate', 'warehouseId', 'status', 'remark',
] as const;
const ISSUE_LINE_READ = [
  'id', 'issueId', 'itemId', 'plannedQty', 'qty', 'bomNodeId', 'warehouseId',
  'batchNo', 'overIssued', 'note',
] as const;
const ISSUE_LINE_WRITE = [
  'itemId', 'plannedQty', 'qty', 'bomNodeId', 'warehouseId', 'batchNo', 'note',
] as const;
const RETURN_HEADER_READ = [
  'id', 'docNo', 'workOrderId', 'returnDate', 'warehouseId', 'status',
  'remark', 'createdById', 'createdAt', 'updatedAt',
] as const;
const RETURN_HEADER_WRITE = [
  'workOrderId', 'returnDate', 'warehouseId', 'status', 'remark',
] as const;
const RETURN_LINE_READ = [
  'id', 'returnId', 'issueLineId', 'itemId', 'qty', 'note',
] as const;
const RETURN_LINE_WRITE = ['issueLineId', 'itemId', 'qty', 'note'] as const;

const read = (collection: string, fields: readonly string[]) =>
  defineDatabasePermission((permission) => permission.collection(collection).read(fields));
const write = (
  collection: string,
  readFields: readonly string[],
  writeFields: readonly string[],
) =>
  defineDatabasePermission((permission) =>
    permission.collection(collection).read(readFields).create(writeFields).update(writeFields),
  );

export const PRODUCTION_MATERIAL_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  { name: 'productionIssueDocs', title: title('authorization.productionMaterials.tables.issueDocs'), actions: ['read', 'create', 'update'] },
  { name: 'productionIssueLines', title: title('authorization.productionMaterials.tables.issueLines'), actions: ['read', 'create', 'update', 'delete'] },
  { name: 'materialReturnDocs', title: title('authorization.productionMaterials.tables.returnDocs'), actions: ['read', 'create', 'update'] },
  { name: 'materialReturnLines', title: title('authorization.productionMaterials.tables.returnLines'), actions: ['read', 'create', 'update', 'delete'] },
];

export const productionIssues = defineCompositeResource(
  'productionIssues',
  (resource) =>
    resource
      .title(title('authorization.productionMaterials.resources.issues'))
      .action('view', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.view'))
          .grant('productionIssueDocs', read('productionIssueDocs', ISSUE_HEADER_READ))
          .grant('productionIssueLines', read('productionIssueLines', ISSUE_LINE_READ)),
      )
      .action('create', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.create'))
          .grant('productionIssueDocs', write('productionIssueDocs', ISSUE_HEADER_READ, ISSUE_HEADER_WRITE))
          .grant('productionIssueLines', write('productionIssueLines', ISSUE_LINE_READ, ISSUE_LINE_WRITE)),
      )
      .action('update', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.update'))
          .grant('productionIssueDocs', write('productionIssueDocs', ISSUE_HEADER_READ, ISSUE_HEADER_WRITE))
          .grant('productionIssueLines', write('productionIssueLines', ISSUE_LINE_READ, ISSUE_LINE_WRITE)),
      )
      .action('post', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.post'))
          .grant('productionIssueDocs', write('productionIssueDocs', ISSUE_HEADER_READ, ISSUE_HEADER_WRITE))
          .grant('stockDocs', write('stockDocs', [], ['docType', 'reason', 'remark', 'sourceType', 'sourceId', 'workOrderId', 'productionIssueId', 'takerDepartmentId', 'takerUserId']))
          .grant('stockDocLines', write('stockDocLines', [], ['docId', 'itemId', 'warehouseId', 'batchNo', 'qty'])),
      )
      .action('void', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.void'))
          .grant('productionIssueDocs', write('productionIssueDocs', ISSUE_HEADER_READ, ISSUE_HEADER_WRITE)),
      ),
);

export const materialReturns = defineCompositeResource(
  'materialReturns',
  (resource) =>
    resource
      .title(title('authorization.productionMaterials.resources.returns'))
      .action('view', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.view'))
          .grant('materialReturnDocs', read('materialReturnDocs', RETURN_HEADER_READ))
          .grant('materialReturnLines', read('materialReturnLines', RETURN_LINE_READ)),
      )
      .action('create', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.create'))
          .grant('materialReturnDocs', write('materialReturnDocs', RETURN_HEADER_READ, RETURN_HEADER_WRITE))
          .grant('materialReturnLines', write('materialReturnLines', RETURN_LINE_READ, RETURN_LINE_WRITE)),
      )
      .action('update', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.update'))
          .grant('materialReturnDocs', write('materialReturnDocs', RETURN_HEADER_READ, RETURN_HEADER_WRITE))
          .grant('materialReturnLines', write('materialReturnLines', RETURN_LINE_READ, RETURN_LINE_WRITE)),
      )
      .action('post', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.post'))
          .grant('materialReturnDocs', write('materialReturnDocs', RETURN_HEADER_READ, RETURN_HEADER_WRITE))
          .grant('stockDocs', write('stockDocs', [], ['docType', 'reason', 'remark', 'sourceType', 'sourceId', 'workOrderId', 'materialReturnId']))
          .grant('stockDocLines', write('stockDocLines', [], ['docId', 'itemId', 'warehouseId', 'batchNo', 'qty', 'issueLineId'])),
      )
      .action('void', (action) =>
        action
          .title(title('authorization.productionMaterials.actions.void'))
          .grant('materialReturnDocs', write('materialReturnDocs', RETURN_HEADER_READ, RETURN_HEADER_WRITE)),
      ),
);

export const PRODUCTION_MATERIAL_RESOURCES = [
  productionIssues.build(),
  materialReturns.build(),
] as const;
