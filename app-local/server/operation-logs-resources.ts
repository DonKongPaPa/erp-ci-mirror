import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-079 的授权声明（只声明，不查库、不赋权）。
 *
 * 全局查询只有新窄动作 `operationLogs.query`；默认只给管理员，业务角色一律不给，
 * 由此不提供任何改、删记录的入口。`operationLogs` 表只登记 `read` 一个动作，
 * 没有 create / update / delete —— 角色编辑器里选不出「改操作记录」。
 *
 * service 内部作业自己追加记录，不经过这些授权（见 recordOperation）。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

/** 只回 OperationLog 里列出的键；没有邮箱、手机、部门、工号、IP、设备。 */
const operationLogRead = defineDatabasePermission((permission) =>
  permission.collection('operationLogs').title(title('authorization.operationLogs.tables.logs')).read([
    'id', 'at', 'actorId', 'actorName', 'docType', 'docId', 'docNo',
    'action', 'changeSummary', 'reason', 'requestId',
  ]),
);

export const OPERATION_LOG_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'operationLogs',
    title: title('authorization.operationLogs.tables.logs'),
    // 只有 read：不给业务角色任何改、删记录的授权入口。
    actions: ['read'],
  },
];

export const operationLogs = defineCompositeResource('operationLogs', (resource) =>
  resource
    .title(title('authorization.operationLogs.title'))
    .action('query', (action) =>
      action
        .title(title('authorization.operationLogs.actions.query'))
        .grant('operationLogs', operationLogRead),
    ),
);

/**
 * 单据详情「操作记录」页签的 docType → 判定依据。
 *
 * 每个 docType 用它自己的读动作先授权，再用同一个决策里的数据库范围
 * （`decision.conditions.database[collection]`）判这张单在不在范围内；范围外的单与
 * 不存在的单一律回同一个 404，形状与该单据自己的详情端点一致。
 *
 * 底座只登记需要验证的几种单据；接入批次给更多单据补行，不改判定机制。
 */
export interface OperationLogDocType {
  readonly docType: string;
  readonly resource: string;
  readonly action: string;
  readonly collection: string;
  /** 详情端点用的物理表名；无记录范围的单据直接按 id 查这一张表。 */
  readonly table: string;
  /** 该单据详情是否绑授权决策里的记录范围（有「仅本人」等范围键时为 true）。 */
  readonly useRecordAccess: boolean;
  readonly notFoundReason: string;
  /**
   * 价格 / 金额字段的裁剪动作：持有这里全部动作的会话才回改前改后值；
   * 缺任意一个只回 `{ field, changed: true }`。空数组表示这类单据没有价格动作，一律裁。
   */
  readonly priceResource?: string;
  readonly priceActions: readonly string[];
}

export const OPERATION_LOG_DOC_TYPES: Readonly<Record<string, OperationLogDocType>> = {
  purchaseOrders: {
    docType: 'purchaseOrders',
    resource: 'purchaseOrders',
    action: 'view',
    collection: 'purchaseOrders',
    table: 'purchase_orders',
    useRecordAccess: false,
    notFoundReason: 'ORDER_NOT_FOUND',
    priceResource: 'purchaseOrders',
    priceActions: ['viewPrice'],
  },
  salesOrders: {
    docType: 'salesOrders',
    resource: 'salesOrders',
    action: 'view',
    collection: 'salesOrders',
    table: 'sales_orders',
    useRecordAccess: false,
    notFoundReason: 'ORDER_NOT_FOUND',
    priceResource: 'salesOrders',
    priceActions: ['viewPrice'],
  },
  purchaseRequests: {
    docType: 'purchaseRequests',
    resource: 'purchaseRequests',
    action: 'view',
    collection: 'purchaseRequests',
    table: 'purchase_requests',
    useRecordAccess: true,
    notFoundReason: 'PURCHASE_REQUEST_NOT_FOUND',
    // 请购单没有单独的价格动作，价格 / 金额一律只回「改过」。
    priceActions: [],
  },
  items: {
    docType: 'items',
    resource: 'items',
    action: 'view',
    collection: 'items',
    table: 'items',
    useRecordAccess: false,
    notFoundReason: 'ITEM_NOT_FOUND',
    priceResource: 'items',
    priceActions: ['viewPurchasePrice', 'viewSalesPrice'],
  },
};
