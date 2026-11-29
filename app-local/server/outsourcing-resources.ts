import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-094 第一片：整单委外的业务资源声明（只声明，不查库、不赋权）。
 *
 * 单头与两区明细各有动作；加工费是窄读，单独成 feeView，不塞进 view。
 * 不登记删除（没有 DELETE 端点）；不做 ui.place（页面另片）。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const orderTitle = title('authorization.outsourcingOrders.tables.orders');
const productTitle = title('authorization.outsourcingOrders.tables.products');
const materialTitle = title('authorization.outsourcingOrders.tables.materials');

const ORDER_READ = [
  'id', 'docNo', 'recordDate', 'sourceWarehouseId', 'targetWarehouseId',
  'partnerId', 'status', 'remark', 'createdAt', 'updatedAt',
] as const;
/** 加工费只放在 feeView 的窄读里；普通 view 连一列都不给。 */
const ORDER_FEE_READ = ['processingFee'] as const;
const ORDER_WRITE = [
  'recordDate', 'sourceWarehouseId', 'targetWarehouseId', 'partnerId',
  'processingFee', 'remark', 'status',
] as const;
const LINE_READ = [
  'id', 'orderId', 'itemId', 'batchNo', 'productionDate', 'expiryDate', 'qty', 'note',
] as const;
const LINE_WRITE = [
  'itemId', 'batchNo', 'productionDate', 'expiryDate', 'qty', 'note',
] as const;

const readOrders = defineDatabasePermission((permission) =>
  permission.collection('outsourcingOrders').title(orderTitle).read(ORDER_READ));
const readOrdersFee = defineDatabasePermission((permission) =>
  permission.collection('outsourcingOrders').title(orderTitle).read(ORDER_FEE_READ));
const writeOrders = defineDatabasePermission((permission) =>
  permission
    .collection('outsourcingOrders')
    .title(orderTitle)
    .read(ORDER_READ)
    .create(ORDER_WRITE)
    .update(ORDER_WRITE));
const readProducts = defineDatabasePermission((permission) =>
  permission.collection('outsourcingProductLines').title(productTitle).read(LINE_READ));
const writeProducts = defineDatabasePermission((permission) =>
  permission
    .collection('outsourcingProductLines')
    .title(productTitle)
    .read(LINE_READ)
    .create(LINE_WRITE)
    .update(LINE_WRITE)
    .delete());
const readMaterials = defineDatabasePermission((permission) =>
  permission.collection('outsourcingMaterialLines').title(materialTitle).read(LINE_READ));
const writeMaterials = defineDatabasePermission((permission) =>
  permission
    .collection('outsourcingMaterialLines')
    .title(materialTitle)
    .read(LINE_READ)
    .create(LINE_WRITE)
    .update(LINE_WRITE)
    .delete());

/** 动作清单写全，否则框架默认把删除也登记上。 */
export const OUTSOURCING_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  { name: 'outsourcingOrders', title: orderTitle, actions: ['read', 'create', 'update'] },
  { name: 'outsourcingProductLines', title: productTitle, actions: ['read', 'create', 'update', 'delete'] },
  { name: 'outsourcingMaterialLines', title: materialTitle, actions: ['read', 'create', 'update', 'delete'] },
];

export const outsourcingOrders = defineCompositeResource('outsourcingOrders', (resource) =>
  resource
    .title(title('authorization.outsourcingOrders.title'))
    .action('view', (action) =>
      action.title(title('authorization.outsourcingOrders.actions.view'))
        .grant('outsourcingOrders', readOrders)
        .grant('outsourcingProductLines', readProducts)
        .grant('outsourcingMaterialLines', readMaterials))
    .action('create', (action) =>
      action.title(title('authorization.outsourcingOrders.actions.create'))
        .grant('outsourcingOrders', writeOrders)
        .grant('outsourcingProductLines', writeProducts)
        .grant('outsourcingMaterialLines', writeMaterials))
    .action('update', (action) =>
      action.title(title('authorization.outsourcingOrders.actions.update'))
        .grant('outsourcingOrders', writeOrders)
        .grant('outsourcingProductLines', writeProducts)
        .grant('outsourcingMaterialLines', writeMaterials))
    .action('complete', (action) =>
      action.title(title('authorization.outsourcingOrders.actions.complete'))
        .grant('outsourcingOrders', writeOrders))
    .action('void', (action) =>
      action.title(title('authorization.outsourcingOrders.actions.void'))
        .grant('outsourcingOrders', writeOrders))
    .action('feeView', (action) =>
      action.title(title('authorization.outsourcingOrders.actions.feeView'))
        .grant('outsourcingOrders', readOrdersFee)),
);
