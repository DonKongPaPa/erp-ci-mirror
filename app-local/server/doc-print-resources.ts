import { defineCompositeResource, type CompositeResource } from '@nocobase/authorization/core';
import { defineDatabasePermission } from '@nocobase/app-plugin-authorization/server';

/**
 * R-076 的业务资源声明（只声明，不查库、不赋权）。三类单据 × 两个动作，取最窄粒度：
 * `print` 只读单据与明细的非价格列，`printPrice` 才叠加价格列。注册在
 * providers/authorization-resources.ts；默认授权由新种子与 upgrade-r076 写。
 *
 * stockDocs / stockDocLines 两张表已由 inventory 资源登记，这里只声明读列，不重复登记表；
 * 六个动作清单写全，不登记任何写或删除动作。本片有打印页面，但页面不登记页面授权，
 * 进入时按 docType 检查这些动作，所以这里也不做 ui.place。
 *
 * R-132：给客户看的报价单 / 销售订单打印，各自只有一个带价格的 print 动作；
 * 读列只列客户单据要用的，不取成本、库存或内部字段。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const docTitle = title('authorization.inventory.tables.stockDocs');
const lineTitle = title('authorization.inventory.tables.stockDocLines');

/** createdById 只用于 preparedBy 的账号标识；不回邮箱、手机号、部门。 */
const DOC_PRINT_READ = [
  'id', 'docNo', 'docType', 'reason', 'status', 'remark', 'docDate',
  'partnerId', 'contactName', 'contactPhone', 'deliveryAddress',
  'customerOrderNo', 'projectCode', 'handlerUserId', 'takerDepartmentId',
  'takerUserId', 'totalQty', 'createdById', 'printCount', 'lastPrintedAt',
  'lastPrintedBy',
] as const;
const DOC_PRICE_READ = [
  'discountAmount', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'payableTotal',
] as const;
const LINE_PRINT_READ = [
  'id', 'docId', 'itemId', 'warehouseId', 'batchNo', 'qty',
  'productionDate', 'expiryDate', 'note',
] as const;
const LINE_PRICE_READ = [
  'taxIncludedPrice', 'taxExcludedPrice', 'taxRate',
  'taxExcludedAmount', 'taxAmount', 'taxIncludedAmount',
] as const;

const readDoc = defineDatabasePermission((permission) =>
  permission.collection('stockDocs').title(docTitle).read(DOC_PRINT_READ),
);
const readDocWithPrice = defineDatabasePermission((permission) =>
  permission.collection('stockDocs').title(docTitle).read([...DOC_PRINT_READ, ...DOC_PRICE_READ]),
);
const readLine = defineDatabasePermission((permission) =>
  permission.collection('stockDocLines').title(lineTitle).read(LINE_PRINT_READ),
);
const readLineWithPrice = defineDatabasePermission((permission) =>
  permission.collection('stockDocLines').title(lineTitle).read([...LINE_PRINT_READ, ...LINE_PRICE_READ]),
);

function definePrintResource(
  name: 'docPrintInternalIssue' | 'docPrintSalesIssue' | 'docPrintPurchaseReceipt',
) {
  return defineCompositeResource(name, (resource) =>
    resource
      .title(title(`authorization.${name}.title`))
      .action('print', (action) =>
        action
          .title(title(`authorization.${name}.actions.print`))
          .grant('stockDocs', readDoc)
          .grant('stockDocLines', readLine),
      )
      .action('printPrice', (action) =>
        action
          .title(title(`authorization.${name}.actions.printPrice`))
          .grant('stockDocs', readDocWithPrice)
          .grant('stockDocLines', readLineWithPrice),
      ),
  );
}

const QUOTATION_PRINT_READ = [
  'id', 'docNo', 'quoteDate', 'validUntil', 'status', 'customerId',
  'contactName', 'contactPhone', 'deliveryAddress', 'remark', 'handlerUserId',
  'discountAmount', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal',
  'payableTotal', 'printCount', 'lastPrintedAt', 'lastPrintedBy',
] as const;
const QUOTATION_LINE_PRINT_READ = [
  'id', 'quotationId', 'itemId', 'pendingItemName', 'qty', 'price', 'deliveryDate',
] as const;
const SALES_ORDER_PRINT_READ = [
  'id', 'orderNo', 'orderDate', 'status', 'customerId', 'contactName',
  'contactPhone', 'deliveryAddress', 'remark', 'handlerUserId',
  'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal',
  'printCount', 'lastPrintedAt', 'lastPrintedBy',
] as const;
const SALES_ORDER_LINE_PRINT_READ = [
  'id', 'orderId', 'itemId', 'qty', 'price', 'deliveryDate',
] as const;

const readQuotationPrint = defineDatabasePermission((permission) =>
  permission.collection('quotations').title(title('authorization.docPrintQuotation.tables.orders'))
    .read(QUOTATION_PRINT_READ),
);
const readQuotationLinesPrint = defineDatabasePermission((permission) =>
  permission.collection('quotationLines').title(title('authorization.docPrintQuotation.tables.lines'))
    .read(QUOTATION_LINE_PRINT_READ),
);
const readSalesOrderPrint = defineDatabasePermission((permission) =>
  permission.collection('salesOrders').title(title('authorization.docPrintSalesOrder.tables.orders'))
    .read(SALES_ORDER_PRINT_READ),
);
const readSalesOrderLinesPrint = defineDatabasePermission((permission) =>
  permission.collection('salesOrderLines').title(title('authorization.docPrintSalesOrder.tables.lines'))
    .read(SALES_ORDER_LINE_PRINT_READ),
);

export const docPrintInternalIssue = definePrintResource('docPrintInternalIssue');
export const docPrintSalesIssue = definePrintResource('docPrintSalesIssue');
export const docPrintPurchaseReceipt = definePrintResource('docPrintPurchaseReceipt');
export const docPrintQuotation = defineCompositeResource('docPrintQuotation', (resource) =>
  resource
    .title(title('authorization.docPrintQuotation.title'))
    .action('print', (action) =>
      action
        .title(title('authorization.docPrintQuotation.actions.print'))
        .grant('quotations', readQuotationPrint)
        .grant('quotationLines', readQuotationLinesPrint),
    ),
);
export const docPrintSalesOrder = defineCompositeResource('docPrintSalesOrder', (resource) =>
  resource
    .title(title('authorization.docPrintSalesOrder.title'))
    .action('print', (action) =>
      action
        .title(title('authorization.docPrintSalesOrder.actions.print'))
        .grant('salesOrders', readSalesOrderPrint)
        .grant('salesOrderLines', readSalesOrderLinesPrint),
    ),
);

export const DOC_PRINT_RESOURCES: readonly CompositeResource[] = [
  docPrintInternalIssue.build(),
  docPrintSalesIssue.build(),
  docPrintPurchaseReceipt.build(),
  docPrintQuotation.build(),
  docPrintSalesOrder.build(),
];

/**
 * 端点路径段 → 资源 id / 动作 / reason，一处定义，路由与种子各自引用。
 * RS-MFG-012：工单打印沿用 workOrders.view（打印只是只读版式，不另开授权）；
 * reason 只对三种库存单据有意义，工单为空串。
 */
export const PRINT_DOC_TYPES = {
  'internal-use': { resource: 'docPrintInternalIssue', reason: 'internal_use', action: 'print' },
  'sales-issue': { resource: 'docPrintSalesIssue', reason: 'sales_issue', action: 'print' },
  'purchase-receipt': { resource: 'docPrintPurchaseReceipt', reason: 'purchase_receipt', action: 'print' },
  'work-order': { resource: 'workOrders', reason: '', action: 'view' },
} as const;
export type PrintDocTypePath = keyof typeof PRINT_DOC_TYPES;
export type StockPrintDocTypePath = Exclude<PrintDocTypePath, 'work-order'>;

/**
 * R-132：客户单据打印路径段 → 资源 id / 单据种类。与三种库存单据分开登记，
 * 不进入模板列表的 docType 枚举（三张内置模板只属于三联库存单）。
 */
export const CUSTOMER_DOC_PRINT_TYPES = {
  quotation: { resource: 'docPrintQuotation', kind: 'quotation' },
  'sales-order': { resource: 'docPrintSalesOrder', kind: 'sales_order' },
} as const;
export type CustomerDocPrintPath = keyof typeof CUSTOMER_DOC_PRINT_TYPES;
export type CustomerDocPrintKind =
  (typeof CUSTOMER_DOC_PRINT_TYPES)[CustomerDocPrintPath]['kind'];
