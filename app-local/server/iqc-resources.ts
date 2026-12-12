import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-070 IQC 与复刻波 3 加片二：只声明资源与动作，不查库、不赋权；没有页面，不进角色编辑器目录。
 * 动作按设计拆开：仓管拿两个窄读（采购 receiveView / 完工入库 fqcReceiveView），
 * 作废只给质量主管；加片只是在原六个动作上追加 FQC 窄读，不另起资源。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const orderTitle = title('authorization.inspectionOrders.tables.orders');
const lineTitle = title('authorization.inspectionOrders.tables.lines');

const ORDER_READ = [
  'id', 'docNo', 'inspectionDate', 'inspectorUserId', 'purchaseOrderId',
  'supplierId', 'status', 'remark', 'createdById', 'completedAt', 'voidedAt',
  'createdAt', 'updatedAt', 'scene', 'sourceId', 'verdict',
] as const;
const ORDER_WRITE = [
  'inspectionDate', 'inspectorUserId', 'purchaseOrderId', 'supplierId',
  'status', 'remark', 'completedAt', 'voidedAt', 'createdAt', 'updatedAt',
  'scene', 'sourceId', 'verdict',
] as const;
const LINE_READ = [
  'id', 'orderId', 'itemId', 'purchaseQty', 'inspectionTypeCode', 'receivedQty',
  'inspectionQty', 'qualifiedQty', 'unqualifiedQty', 'releasableQty', 'returnQty',
  'samplingQty', 'samplingQualifiedQty', 'lossQty', 'retainedQty', 'note',
  'workOrderOperationId', 'sourceLineId',
] as const;
/** FQC 可入库窄读：只回建完工入库单需要的列，没有备注、检验人、单价。 */
const FQC_RECEIVE_ORDER_READ = [
  'id', 'docNo', 'inspectionDate', 'status', 'sourceId', 'scene',
] as const;
const FQC_RECEIVE_LINE_READ = [
  'id', 'orderId', 'itemId', 'releasableQty', 'sourceLineId',
] as const;

const readOrders = defineDatabasePermission((permission) =>
  permission.collection('inspectionOrders').title(orderTitle).read(ORDER_READ),
);
const writeOrders = defineDatabasePermission((permission) =>
  permission
    .collection('inspectionOrders')
    .title(orderTitle)
    .read(ORDER_READ)
    .create(ORDER_WRITE)
    .update(ORDER_WRITE),
);
const readLines = defineDatabasePermission((permission) =>
  permission.collection('inspectionLines').title(lineTitle).read(LINE_READ),
);
const writeLines = defineDatabasePermission((permission) =>
  permission
    .collection('inspectionLines')
    .title(lineTitle)
    .read(LINE_READ)
    .create(LINE_READ)
    .update(LINE_READ),
);
const fqcReceiveOrders = defineDatabasePermission((permission) =>
  permission.collection('inspectionOrders').title(orderTitle).read(FQC_RECEIVE_ORDER_READ),
);
const fqcReceiveLines = defineDatabasePermission((permission) =>
  permission.collection('inspectionLines').title(lineTitle).read(FQC_RECEIVE_LINE_READ),
);

/** 动作清单写全，否则框架会把删除也登记上；检验单与明细只作废、不删除。 */
export const IQC_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  { name: 'inspectionOrders', title: orderTitle, actions: ['read', 'create', 'update'] },
  { name: 'inspectionLines', title: lineTitle, actions: ['read', 'create', 'update'] },
];

export const inspectionOrders = defineCompositeResource('inspectionOrders', (resource) =>
  resource
    .title(title('authorization.inspectionOrders.title'))
    .action('view', (action) =>
      action
        .title(title('authorization.inspectionOrders.actions.view'))
        .grant('inspectionOrders', readOrders)
        .grant('inspectionLines', readLines),
    )
    .action('create', (action) =>
      action
        .title(title('authorization.inspectionOrders.actions.create'))
        .grant('inspectionOrders', writeOrders)
        .grant('inspectionLines', writeLines),
    )
    .action('update', (action) =>
      action
        .title(title('authorization.inspectionOrders.actions.update'))
        .grant('inspectionOrders', writeOrders)
        .grant('inspectionLines', writeLines),
    )
    .action('complete', (action) =>
      action
        .title(title('authorization.inspectionOrders.actions.complete'))
        .grant('inspectionOrders', writeOrders)
        .grant('inspectionLines', writeLines),
    )
    .action('void', (action) =>
      action
        .title(title('authorization.inspectionOrders.actions.void'))
        .grant('inspectionOrders', writeOrders),
    )
    // 仓管建采购入库单用的窄读：只回可入库列，不回备注、单价、检验人与联系方式。
    .action('receiveView', (action) =>
      action
        .title(title('authorization.inspectionOrders.actions.receiveView'))
        .grant('inspectionOrders', readOrders)
        .grant('inspectionLines', readLines),
    )
    // 仓管建完工入库单的窄读：只回 FQC 可入库列，不给整张检验单读授权。
    .action('fqcReceiveView', (action) =>
      action
        .title(title('authorization.inspectionOrders.actions.fqcReceiveView'))
        .grant('inspectionOrders', fqcReceiveOrders)
        .grant('inspectionLines', fqcReceiveLines),
    )
    // R-117：OQC 未通过时的特批放行。root 直通、不写进任何权限集；这里只提供窄动作，
    // 留痕由服务端的 recordOperation 在同一事务里守，业务角色一律不授。
    .action('oqcWaive', (action) =>
      action
        .title(title('authorization.inspectionOrders.actions.oqcWaive'))
        .grant('inspectionOrders', readOrders),
    ),
);
