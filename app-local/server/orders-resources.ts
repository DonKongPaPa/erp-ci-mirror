import { defineCompositeResource } from '@nocobase/authorization/core';
import { financeViewOrdersPermission } from './finance-resources.js';
import {
  financeViewSalesCustomerEntityPermission,
  financeViewSalesCustomerPermission,
  financeViewSalesOrdersPermission,
} from './reconciliation-resources.js';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-021/R-022 的业务资源声明（只声明，不查库、不赋权）。
 * 采购与销售各一份 composite，动作清单写全，不登记删除 —— 没有删除端点。
 * 生成单据的动作同时声明读仓库/物料与建库存单据；进度回写在库存过账的动作里完成。
 * 本片没有页面，所以不做 ui.place。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const purchaseHeaderTitle = title('authorization.purchaseOrders.tables.orders');
const purchaseLineTitle = title('authorization.purchaseOrders.tables.lines');
const salesHeaderTitle = title('authorization.salesOrders.tables.orders');
const salesLineTitle = title('authorization.salesOrders.tables.lines');
const warehouseTitle = title('authorization.inventory.tables.warehouses');
const itemTitle = title('authorization.items.tables.items');
const docTitle = title('authorization.inventory.tables.stockDocs');
const docLineTitle = title('authorization.inventory.tables.stockDocLines');

const headerRead = (kind: 'purchase' | 'sales') => [
  'id', 'orderNo', kind === 'purchase' ? 'supplierId' : 'customerId',
  'orderDate', 'status', 'remark', 'submittedAt', 'createdAt', 'updatedAt',
  'warehouseId', 'contactName', 'contactPhone', 'deliveryAddress',
  'settlementCode', 'projectCode', 'handlerUserId', 'totalQty', 'latestDeliveryDate',
  // R-021 波 1 加片：请购单回链只在采购订单详情多这一列，可空。
  ...(kind === 'purchase' ? ['purchaseRequestId'] : []),
  // R-022 复刻波 1：报价转出的订单多一个来源列；只是追加，老客户端行为不变。
  ...(kind === 'sales' ? ['customerOrderNo', 'quotationId'] : []),
] as const;
/** 价格管控动作单独隔出来的列：没有它这些键在响应里不出现。 */
const headerPriceRead = [
  'discountAmount', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'payableTotal',
] as const;
const headerWrite = (kind: 'purchase' | 'sales') => [
  ...headerRead(kind), 'createdById',
] as const;
const headerUpdate = (kind: 'purchase' | 'sales') => [
  kind === 'purchase' ? 'supplierId' : 'customerId',
  'orderDate', 'remark', 'status', 'submittedAt', 'updatedAt',
  'warehouseId', 'contactName', 'contactPhone', 'deliveryAddress',
  'settlementCode', 'projectCode', 'handlerUserId', 'discountAmount',
  ...(kind === 'sales' ? ['customerOrderNo', 'quotationId'] : []),
] as const;
const headerPriceWrite = [
  'discountAmount', 'totalQty', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'payableTotal',
  'latestDeliveryDate',
] as const;
const lineRead = (kind: 'purchase' | 'sales') => [
  'id', 'orderId', 'itemId', 'qty', 'price',
  kind === 'purchase' ? 'receivedQty' : 'shippedQty',
  'deliveryDate', 'taxRate', 'note',
] as const;
const linePriceRead = [
  'price', 'taxExcludedPrice', 'taxExcludedAmount', 'taxAmount', 'taxIncludedAmount',
] as const;
const lineWrite = [
  'id', 'orderId', 'itemId', 'qty', 'price', 'taxExcludedPrice', 'taxRate',
  'taxExcludedAmount', 'taxAmount', 'taxIncludedAmount', 'deliveryDate', 'note',
] as const;

const readHeader = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders')
      .title(kind === 'purchase' ? purchaseHeaderTitle : salesHeaderTitle)
      .read(headerRead(kind)),
  );
const readLines = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines')
      .title(kind === 'purchase' ? purchaseLineTitle : salesLineTitle)
      .read(lineRead(kind)),
  );

const readHeaderWithPrice = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders')
      .title(kind === 'purchase' ? purchaseHeaderTitle : salesHeaderTitle)
      .read([...headerRead(kind), ...headerPriceRead]),
  );
const readLinesWithPrice = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines')
      .title(kind === 'purchase' ? purchaseLineTitle : salesLineTitle)
      .read([...lineRead(kind), ...linePriceRead]),
  );

const createHeader = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders')
      .title(kind === 'purchase' ? purchaseHeaderTitle : salesHeaderTitle)
      .read(headerRead(kind))
      .create([...headerWrite(kind), ...headerPriceWrite]),
  );
const createLines = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines')
      .title(kind === 'purchase' ? purchaseLineTitle : salesLineTitle)
      .read(lineRead(kind))
      .create(lineWrite)
      .delete(),
  );
const updateHeader = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders')
      .title(kind === 'purchase' ? purchaseHeaderTitle : salesHeaderTitle)
      .read(headerRead(kind))
      .update([...headerUpdate(kind), ...headerPriceWrite]),
  );

const readWarehouses = defineDatabasePermission((permission) =>
  permission.collection('warehouses').title(warehouseTitle).read([
    'id', 'code', 'name', 'status', 'note', 'createdAt', 'updatedAt',
  ]),
);
const readItems = defineDatabasePermission((permission) =>
  permission.collection('items').title(itemTitle).read([
    'id', 'code', 'name', 'spec', 'itemType', 'categoryCode', 'unitCode',
    'status', 'legacyCode', 'note', 'createdById', 'createdAt', 'updatedAt',
  ]),
);
const createDoc = defineDatabasePermission((permission) =>
  permission
    .collection('stockDocs')
    .title(docTitle)
    .read(['id', 'docNo', 'docType', 'reason', 'status', 'sourceType', 'sourceId'])
    .create([
      'docType', 'reason', 'status', 'sourceType', 'sourceId', 'createdById',
      'docDate', 'partnerId', 'contactName', 'contactPhone', 'deliveryAddress',
      'customerOrderNo', 'projectCode', 'handlerUserId',
    ]),
);
const createDocLines = defineDatabasePermission((permission) =>
  permission.collection('stockDocLines').title(docLineTitle).create([
    'id', 'docId', 'itemId', 'warehouseId', 'batchNo', 'qty',
    'taxIncludedPrice', 'taxRate', 'taxExcludedPrice',
  ]),
);
const receiveHeaderRead = [
  'id', 'orderNo', 'orderDate', 'status', 'warehouseId', 'latestDeliveryDate',
  'contactName', 'contactPhone', 'supplierId', 'customerId', 'customerOrderNo',
] as const;
const receiveLineRead = [
  'id', 'orderId', 'itemId', 'qty', 'receivedQty', 'shippedQty', 'deliveryDate',
] as const;
const readHeaderForReceive = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders')
      .title(kind === 'purchase' ? purchaseHeaderTitle : salesHeaderTitle)
      .read(receiveHeaderRead),
  );
const readLinesForReceive = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines')
      .title(kind === 'purchase' ? purchaseLineTitle : salesLineTitle)
      .read(receiveLineRead),
  );
/**
 * R-096：往来单位拆表后，收货/发货窄读跨三张表 —— 档案（编码、状态、主联系人）、
 * 实体（名称、电话，名称在这里）与联系人（主联系人的姓名）。名称不在档案上。
 */
const readPartnerForReceive = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'suppliers' : 'customers')
      .title(title(
        kind === 'purchase'
          ? 'authorization.partners.tables.suppliers'
          : 'authorization.partners.tables.customers',
      ))
      .read(['id', 'code', 'status', 'primaryContactId']),
  );
const readPartnerEntityForReceive = defineDatabasePermission((permission) =>
  permission
    .collection('businessEntities')
    .title(title('authorization.partners.tables.entities'))
    .read(['id', 'name', 'phone']),
);
const readPartnerContactForReceive = defineDatabasePermission((permission) =>
  permission
    .collection('contacts')
    .title(title('authorization.partners.tables.contacts'))
    .read(['id', 'ownerId', 'name']),
);
const readItemForReceive = defineDatabasePermission((permission) =>
  permission.collection('items').title(itemTitle).read(['id', 'code', 'name', 'spec', 'unitCode']),
);

/**
 * R-064：总台账与首页提醒的窄读动作。逐列列出恰好用到的列 —— 不回价格、金额、
 * 客户联系人与电话；`planning` 拿它而不拿订单 `view`，所以连价格入口都没有。
 */
const ledgerHeaderRead = defineDatabasePermission((permission) =>
  permission.collection('salesOrders').title(salesHeaderTitle).read([
    'id', 'orderNo', 'orderDate', 'status', 'latestDeliveryDate',
    'customerId', 'projectCode', 'handlerUserId',
  ]),
);
const ledgerLineRead = defineDatabasePermission((permission) =>
  permission.collection('salesOrderLines').title(salesLineTitle).read([
    'id', 'qty', 'shippedQty',
  ]),
);
/** 台账摘要：编码在档案上、名称在实体上，两张表各一条窄读。 */
const ledgerPartnerRead = (kind: 'purchase' | 'sales') =>
  defineDatabasePermission((permission) =>
    permission
      .collection(kind === 'purchase' ? 'suppliers' : 'customers')
      .title(title(
        kind === 'purchase'
          ? 'authorization.partners.tables.suppliers'
          : 'authorization.partners.tables.customers',
      ))
      .read(['id', 'code']),
  );
const ledgerEntityRead = defineDatabasePermission((permission) =>
  permission
    .collection('businessEntities')
    .title(title('authorization.partners.tables.entities'))
    .read(['id', 'name']),
);
const ledgerReviewRead = defineDatabasePermission((permission) =>
  permission
    .collection('orderReviews')
    .title(title('authorization.orderReviews.tables.reviews'))
    .read([
      'id', 'salesOrderId', 'status', 'reviewerUserId',
      'confirmedDeliveryDate', 'reviewedAt',
    ]),
);
const ledgerProjectRead = defineDatabasePermission((permission) =>
  permission
    .collection('bizDictEntries')
    .title(title('authorization.bizDict.tables.entries'))
    .read(['dictType', 'code', 'name']),
);

/**
 * R-077 P-3：采购订单的窄台账读，列口径与 salesOrders.ledgerView 一致 ——
 * 不回价格、金额、供应商或客户联系人与电话。planning 拿它而不拿订单 view。
 */
const purchaseLedgerHeaderRead = defineDatabasePermission((permission) =>
  permission.collection('purchaseOrders').title(purchaseHeaderTitle).read([
    'id', 'orderNo', 'orderDate', 'status', 'latestDeliveryDate',
    'supplierId', 'projectCode', 'handlerUserId',
  ]),
);
const purchaseLedgerLineRead = defineDatabasePermission((permission) =>
  permission.collection('purchaseOrderLines').title(purchaseLineTitle).read([
    'id', 'qty', 'receivedQty',
  ]),
);

/** R-021 条目 8：采购从销售订单选料的窄读，只给单号、日期、物品与数量。 */
const purchaseOptionsHeaderRead = defineDatabasePermission((permission) =>
  permission.collection('salesOrders').title(salesHeaderTitle).read([
    'id', 'orderNo', 'orderDate', 'status',
  ]),
);
const purchaseOptionsLineRead = defineDatabasePermission((permission) =>
  permission.collection('salesOrderLines').title(salesLineTitle).read([
    'id', 'itemId', 'qty',
  ]),
);

/**
 * R-003：质量工单只读来源单据的窄读。只够「单号、日期、状态、客户名称、行（物料编码 /
 * 名称 / 数量 / 已发 / 退货）」—— 不读价格、金额、备注、联系人、电话、地址与经办人。
 * 行与物料的内部标识只用于连接，端点不回。
 */
const qualitySourceOrderRead = defineDatabasePermission((permission) =>
  permission.collection('salesOrders').title(salesHeaderTitle).read([
    'id', 'orderNo', 'orderDate', 'status', 'customerId',
  ]),
);
const qualitySourceOrderLineRead = defineDatabasePermission((permission) =>
  permission.collection('salesOrderLines').title(salesLineTitle).read([
    'orderId', 'itemId', 'qty', 'shippedQty', 'returnedQty',
  ]),
);
const qualitySourceItemRead = defineDatabasePermission((permission) =>
  permission.collection('items').title(itemTitle).read(['id', 'code', 'name']),
);
const qualitySourceCustomerRead = defineDatabasePermission((permission) =>
  permission.collection('customers')
    .title(title('authorization.partners.tables.customers'))
    .read(['id', 'entityId']),
);
const qualitySourceEntityRead = defineDatabasePermission((permission) =>
  permission.collection('businessEntities')
    .title(title('authorization.partners.tables.entities'))
    .read(['id', 'name']),
);

export const ORDER_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'purchaseOrders',
    title: purchaseHeaderTitle,
    actions: ['read', 'create', 'update'],
  },
  {
    name: 'purchaseOrderLines',
    title: purchaseLineTitle,
    actions: ['read', 'create', 'delete'],
  },
  {
    name: 'salesOrders',
    title: salesHeaderTitle,
    actions: ['read', 'create', 'update'],
  },
  {
    name: 'salesOrderLines',
    title: salesLineTitle,
    actions: ['read', 'create', 'delete'],
  },
];

/** 两个资源同形不同名，授权对象不同：销售即使直连采购订单也是 403。 */
const defineOrderResource = (kind: 'purchase' | 'sales') => {
  const id = kind === 'purchase' ? 'purchaseOrders' : 'salesOrders';
  const issueAction = kind === 'purchase' ? 'createReceipt' : 'createIssue';
  return defineCompositeResource(id, (resource) => {
    let result = resource
      .title(title(`authorization.${id}.title`))
      .action('view', (action) =>
        action
          .title(title(`authorization.${id}.actions.view`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', readHeader(kind))
          .grant(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines', readLines(kind)),
      )
      .action('create', (action) =>
        action
          .title(title(`authorization.${id}.actions.create`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', createHeader(kind))
          .grant(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines', createLines(kind)),
      )
      .action('update', (action) =>
        action
          .title(title(`authorization.${id}.actions.update`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', updateHeader(kind))
          .grant(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines', createLines(kind)),
      )
      // 2026-12-04 A 方案：更改已有单据的经办人是单独授权，不随 update 默认发放。
      // 动作本身只做门槛，写库仍由同一次 PATCH 的 update 授权覆盖；这里只留最小读授权。
      .action('proxyEntry', (action) =>
        action
          .title(title(`authorization.${id}.actions.proxyEntry`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', readHeader(kind)),
      )
      .action('viewPrice', (action) =>
        action
          .title(title(`authorization.${id}.actions.viewPrice`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', readHeaderWithPrice(kind))
          .grant(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines', readLinesWithPrice(kind)),
      );
    // R-065 只给采购订单声明财务读：销售订单不该多出一个借采购授权的入口。
    if (kind === 'purchase') {
      result = result.action('financeView', (action) =>
        action
          .title(title('authorization.purchaseOrders.actions.financeView'))
          .grant('purchaseOrders', financeViewOrdersPermission),
      );
      // R-077 P-3：窄台账读，与销售那一版逐列对齐；既有 view / viewPrice 一字不改。
      result = result.action('ledgerView', (action) =>
        action
          .title(title('authorization.purchaseOrders.actions.ledgerView'))
          .grant('purchaseOrders', purchaseLedgerHeaderRead)
          .grant('purchaseOrderLines', purchaseLedgerLineRead)
          .grant('partners', ledgerPartnerRead('purchase'))
          .grant('businessEntities', ledgerEntityRead)
          .grant('bizDictEntries', ledgerProjectRead),
      );
    }
    // R-064：总台账只读窄列；既有 view / viewPrice 一字不改。
    if (kind === 'sales') {
      result = result.action('ledgerView', (action) =>
        action
          .title(title('authorization.salesOrders.actions.ledgerView'))
          .grant('salesOrders', ledgerHeaderRead)
          .grant('salesOrderLines', ledgerLineRead)
          .grant('partners', ledgerPartnerRead('sales'))
          .grant('businessEntities', ledgerEntityRead)
          .grant('orderReviews', ledgerReviewRead)
          .grant('bizDictEntries', ledgerProjectRead),
      );
      // R-065 复刻波 2：恢复一个窄的 financeView —— 八列订单头与客户三列摘要，
      // 不给明细、单价、备注、经办人，也不复用第一片采购订单的授权。
      result = result.action('financeView', (action) =>
        action
          .title(title('authorization.salesOrders.actions.financeView'))
          .grant('salesOrders', financeViewSalesOrdersPermission)
          .grant('partners', financeViewSalesCustomerPermission)
          .grant('businessEntities', financeViewSalesCustomerEntityPermission),
      );
      // R-021 条目 8：采购从销售订单选料，只回单号、日期、物品与数量；只给采购与 root。
      result = result.action('purchaseOptions', (action) =>
        action
          .title(title('authorization.salesOrders.actions.purchaseOptions'))
          .grant('salesOrders', purchaseOptionsHeaderRead)
          .grant('salesOrderLines', purchaseOptionsLineRead)
          .grant('items', readItemForReceive),
      );
      // R-003：质量工单来源单据的只读窄摘要；只给处理质量工单的两个角色。
      result = result.action('qualitySourceView', (action) =>
        action
          .title(title('authorization.salesOrders.actions.qualitySourceView'))
          .grant('salesOrders', qualitySourceOrderRead)
          .grant('salesOrderLines', qualitySourceOrderLineRead)
          .grant('items', qualitySourceItemRead)
          .grant('customers', qualitySourceCustomerRead)
          .grant('businessEntities', qualitySourceEntityRead),
      );
    }
    return result.action('submit', (action) =>
        action
          .title(title(`authorization.${id}.actions.submit`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', updateHeader(kind)),
      )
      .action('cancel', (action) =>
        action
          .title(title(`authorization.${id}.actions.cancel`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', updateHeader(kind)),
      )
      .action(issueAction, (action) =>
        action
          .title(title(`authorization.${id}.actions.${issueAction}`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', readHeader(kind))
          .grant(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines', readLines(kind))
          .grant('warehouses', readWarehouses)
          .grant('items', readItems)
          .grant('stockDocs', createDoc)
          .grant('stockDocLines', createDocLines),
      )
      .action(kind === 'purchase' ? 'receive' : 'ship', (action) =>
        action
          .title(title(`authorization.${id}.actions.${kind === 'purchase' ? 'receive' : 'ship'}`))
          .grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', readHeaderForReceive(kind))
          .grant(kind === 'purchase' ? 'purchaseOrderLines' : 'salesOrderLines', readLinesForReceive(kind))
          .grant('partners', readPartnerForReceive(kind))
          .grant('businessEntities', readPartnerEntityForReceive)
          .grant('contacts', readPartnerContactForReceive)
          .grant('items', readItemForReceive)
          .grant('warehouses', readWarehouses)
          .grant('stockDocs', createDoc)
          .grant('stockDocLines', createDocLines),
      );
  });
};

export const purchaseOrders = defineOrderResource('purchase');
export const salesOrders = defineOrderResource('sales');
