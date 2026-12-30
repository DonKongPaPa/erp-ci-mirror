import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-023 W3-3/W3-4：三份业务资源、五张表的数据库动作。
 *
 * 只声明所能做的事，不赋权、也不做 ui.place（本片没有页面）。
 * 资源动作清单写全：没有删除、没有撤销、没有改已过账报工；工价不在本片资源里。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const INTERNAL_HEADER_READ = [
  'id', 'docNo', 'demandDate', 'productionDepartmentId', 'productionUserId',
  'salesOrderId', 'status', 'remark', 'createdAt', 'updatedAt',
] as const;
const INTERNAL_HEADER_WRITE = [
  'demandDate', 'productionDepartmentId', 'productionUserId',
  'salesOrderId', 'status', 'remark',
] as const;
const INTERNAL_LINE_READ = [
  'id', 'orderId', 'section', 'itemId', 'bomId', 'plannedQty', 'note',
] as const;
const INTERNAL_LINE_WRITE = ['section', 'itemId', 'bomId', 'plannedQty', 'note'] as const;

const ORDER_READ = [
  'id', 'docNo', 'salesOrderId', 'internalProductionOrderId', 'productId',
  'demandDate', 'planQty', 'lockedBomId', 'lockedBomVersion', 'priority',
  'status', 'remark', 'createdAt', 'updatedAt',
] as const;
const ORDER_WRITE = [
  'salesOrderId', 'internalProductionOrderId', 'productId', 'demandDate',
  'planQty', 'lockedBomId', 'lockedBomVersion', 'priority', 'status', 'remark',
] as const;
const ORDER_OP_READ = [
  'id', 'workOrderId', 'operationId', 'stepNo', 'planQty', 'goodQty', 'badQty',
  'reopenCount', 'status',
] as const;
const ORDER_OP_WRITE = [
  'operationId', 'stepNo', 'planQty', 'goodQty', 'badQty', 'reopenCount', 'status',
] as const;

const REPORT_READ = [
  'id', 'docNo', 'workOrderId', 'workOrderOperationId', 'shiftId', 'employeeUserId',
  'goodQty', 'badQty', 'defectItemId', 'simultaneousComplete', 'status',
  'reportedAt', 'createdAt', 'updatedAt',
] as const;
const REPORT_WRITE = [
  'workOrderId', 'workOrderOperationId', 'shiftId', 'employeeUserId',
  'goodQty', 'badQty', 'defectItemId', 'simultaneousComplete', 'status', 'reportedAt',
] as const;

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

export const PRODUCTION_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  { name: 'internalProductionOrders', title: title('authorization.production.tables.internalProductionOrders'), actions: ['read', 'create', 'update'] },
  { name: 'internalProductionOrderLines', title: title('authorization.production.tables.internalProductionOrderLines'), actions: ['read', 'create', 'update'] },
  { name: 'workOrders', title: title('authorization.production.tables.workOrders'), actions: ['read', 'create', 'update'] },
  { name: 'workOrderOperations', title: title('authorization.production.tables.workOrderOperations'), actions: ['read', 'create', 'update'] },
  { name: 'workReports', title: title('authorization.production.tables.workReports'), actions: ['read', 'create', 'update'] },
];

export const internalProductionOrders = defineCompositeResource(
  'internalProductionOrders',
  (resource) =>
    resource
      .title(title('authorization.production.resources.internalProductionOrders'))
      .action('view', (action) =>
        action
          .title(title('authorization.production.actions.view'))
          .grant('internalProductionOrders', read('internalProductionOrders', INTERNAL_HEADER_READ))
          .grant('internalProductionOrderLines', read('internalProductionOrderLines', INTERNAL_LINE_READ)),
      )
      .action('create', (action) =>
        action
          .title(title('authorization.production.actions.create'))
          .grant('internalProductionOrders', write('internalProductionOrders', INTERNAL_HEADER_READ, INTERNAL_HEADER_WRITE))
          .grant('internalProductionOrderLines', write('internalProductionOrderLines', INTERNAL_LINE_READ, INTERNAL_LINE_WRITE)),
      )
      .action('update', (action) =>
        action
          .title(title('authorization.production.actions.update'))
          .grant('internalProductionOrders', write('internalProductionOrders', INTERNAL_HEADER_READ, INTERNAL_HEADER_WRITE))
          .grant('internalProductionOrderLines', write('internalProductionOrderLines', INTERNAL_LINE_READ, INTERNAL_LINE_WRITE)),
      )
      .action('issue', (action) =>
        action
          .title(title('authorization.production.actions.issue'))
          .grant('internalProductionOrders', write('internalProductionOrders', INTERNAL_HEADER_READ, INTERNAL_HEADER_WRITE))
          .grant('workOrders', write('workOrders', ORDER_READ, ORDER_WRITE))
          .grant('workOrderOperations', write('workOrderOperations', ORDER_OP_READ, ORDER_OP_WRITE)),
      )
      // R-023 复刻补齐第三批：下达与完成是两个动作；完成只写内部生产单自己的状态，
      // 读工单只为核对其下是否全部 completed。
      .action('complete', (action) =>
        action
          .title(title('authorization.production.actions.complete'))
          .grant('internalProductionOrders', write('internalProductionOrders', INTERNAL_HEADER_READ, INTERNAL_HEADER_WRITE))
          .grant('workOrders', read('workOrders', ORDER_READ)),
      ),
);

export const workOrders = defineCompositeResource('workOrders', (resource) =>
  resource
    .title(title('authorization.production.resources.workOrders'))
    .action('view', (action) =>
      action
        .title(title('authorization.production.actions.view'))
        .grant('workOrders', read('workOrders', ORDER_READ))
        .grant('workOrderOperations', read('workOrderOperations', ORDER_OP_READ)),
    )
    .action('create', (action) =>
      action
        .title(title('authorization.production.actions.create'))
        .grant('workOrders', write('workOrders', ORDER_READ, ORDER_WRITE))
        .grant('workOrderOperations', write('workOrderOperations', ORDER_OP_READ, ORDER_OP_WRITE)),
    )
    .action('operate', (action) =>
      action
        .title(title('authorization.production.actions.operate'))
        .grant('workOrders', write('workOrders', ORDER_READ, ORDER_WRITE))
        .grant('workOrderOperations', write('workOrderOperations', ORDER_OP_READ, ORDER_OP_WRITE)),
    )
    // R-020 复刻波 3：仓管从工单取可入库良品数的窄读；比整张 workOrders.view 更窄。
    .action('receiptView', (action) =>
      action
        .title(title('authorization.productionMaterials.actions.receiptView'))
        .grant('workOrders', read('workOrders', [
          'id', 'docNo', 'productId', 'status',
        ]))
        .grant('workOrderOperations', read('workOrderOperations', [
          'id', 'workOrderId', 'stepNo', 'goodQty',
        ])),
    )
    // R-099：一步完工检验并入库的窄动作，只管 POST /api/work-orders/:id/fqc-and-receive。
    // 框架要求 composite action 至少挂一条数据库权限；这里只给工单 id 一列的最小读。
    .action('fqcAndReceive', (action) =>
      action
        .title(title('authorization.production.actions.fqcAndReceive'))
        .grant('workOrders', read('workOrders', ['id'])),
    ),
);

export const workReports = defineCompositeResource('workReports', (resource) =>
  resource
    .title(title('authorization.production.resources.workReports'))
    .action('view', (action) =>
      action
        .title(title('authorization.production.actions.view'))
        .grant('workReports', read('workReports', REPORT_READ)),
    )
    .action('create', (action) =>
      action
        .title(title('authorization.production.actions.create'))
        .grant('workReports', write('workReports', REPORT_READ, REPORT_WRITE)),
    )
    .action('post', (action) =>
      action
        .title(title('authorization.production.actions.post'))
        .grant('workReports', write('workReports', REPORT_READ, REPORT_WRITE))
        .grant('workOrderOperations', write('workOrderOperations', ORDER_OP_READ, ORDER_OP_WRITE)),
    ),
);

export const PRODUCTION_RESOURCES = [
  internalProductionOrders.build(),
  workOrders.build(),
  workReports.build(),
] as const;
