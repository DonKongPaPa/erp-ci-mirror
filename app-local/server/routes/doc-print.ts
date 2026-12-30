import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  ApiError,
  apiErrorResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  resolver,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { Hono, type Context } from 'hono';

import {
  CUSTOMER_DOC_PRINT_TYPES,
  PRINT_DOC_TYPES,
  type CustomerDocPrintPath,
  type PrintDocTypePath,
  type StockPrintDocTypePath,
} from '../doc-print-resources.js';
import {
  DOC_PRINT_TEMPLATES,
  maxLinesOf,
  templateByCode,
} from '../doc-print-templates.js';
import {
  DocPrintRuleError,
  docPrintToken,
  type DocPrintService,
  type PrintDocReason,
} from '../providers/doc-print.js';
import {
  appSettingsToken,
  type AppSettingsService,
} from '../providers/app-settings.js';
import { operationLogCallOf } from '../helpers/operation-log-call.js';
import {
  CustomerDocParam,
  DefaultTemplatesResultSchema,
  DocPrintTemplatesSchema,
  PrintDataSchema,
  PrintDocParam,
  PrintMarkSchema,
  PrintWorkOrderDataSchema,
  QuotationPrintDataSchema,
  SalesIssueDocLookupParam,
  SalesIssueDocLookupSchema,
  SalesOrderPrintDataSchema,
  SetDefaultTemplateBody,
} from './doc-print-schemas.js';

type PrintContext = Context<AuthEnv & AuthorizationEnv>;

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

/** 403 不带任何单据内容，也不回显 docNo：错误体只有规则码与文案。 */
function denied(): ApiError {
  return new ApiError({
    status: 'PERMISSION_DENIED',
    reason: 'NO_PERMISSION',
    domain: 'docPrint',
    message: 'You do not have permission to print this document.',
  });
}

function ruleError(error: unknown): ApiError {
  if (!(error instanceof DocPrintRuleError)) throw error;
  if (error.code === 'doc-type-invalid') {
    return new ApiError({
      status: 'NOT_FOUND', reason: 'PRINT_DOC_TYPE_INVALID', domain: 'docPrint',
      message: 'Unknown document type for printing.',
      ...(error.detail === undefined ? {} : { metadata: { reason: error.detail } }),
    });
  }
  if (error.code === 'doc-not-found') {
    return new ApiError({
      status: 'NOT_FOUND', reason: 'PRINT_DOC_NOT_FOUND', domain: 'docPrint',
      message: 'That document does not exist for this print type.',
    });
  }
  return new ApiError({
    status: 'ABORTED', reason: 'PRINT_MARK_CONFLICT', domain: 'docPrint',
    httpStatus: 409,
    message: 'The print mark could not be recorded; retry.',
  });
}

/** 先授权、后读内容：两个动作分别判定，缺 print 一律 403，不发任何查询。 */
async function authorizePrint(
  context: PrintContext,
  resource: string,
  action: 'print' | 'printPrice' | 'view',
): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
  // print 与工单打印的 view 都必须先放行；printPrice 只作为「出不出价格键」的布尔。
  if (action !== 'printPrice' && decision.effect === 'deny') throw denied();
  return decision.effect !== 'deny';
}

/** 设置页沿用 R-072 的权限口径：读 bizDict.view，写 bizDict.manage（root）。 */
async function authorizeSettings(context: PrintContext, action: 'view' | 'manage'): Promise<void> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'bizDict' },
    action,
  });
  if (decision.effect === 'deny') throw denied();
}

function templateError(reason: string, message: string): ApiError {
  return new ApiError({
    status: 'INVALID_ARGUMENT',
    reason,
    domain: 'docPrint',
    message,
  });
}

function actorOf(context: PrintContext): string {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED', reason: 'AUTHENTICATION_REQUIRED',
      domain: 'docPrint', message: 'An authenticated user is required.',
    });
  }
  return session.user.id;
}

type PrintMarkTarget =
  | { readonly kind: 'stock'; readonly resource: string; readonly reason: PrintDocReason; readonly docNo: string }
  | { readonly kind: 'customer'; readonly resource: string; readonly customerKind: 'quotation' | 'sales_order'; readonly id: string };

function configOf(context: PrintContext): PrintMarkTarget {
  const docType = context.req.param('docType') ?? '';
  const target = context.req.param('docNo') ?? '';
  const config = PRINT_DOC_TYPES[docType as PrintDocTypePath];
  if (config !== undefined && config.action === 'print') {
    return { kind: 'stock', resource: config.resource, reason: config.reason, docNo: target };
  }
  // R-132：客户单据的 print-mark 沿用同一个路径段，只是目标是单据 id 而不是单号。
  const customer = CUSTOMER_DOC_PRINT_TYPES[docType as CustomerDocPrintPath];
  if (customer !== undefined) {
    return { kind: 'customer', resource: customer.resource, customerKind: customer.kind, id: target };
  }
  // 工单打印没有痕迹列：mark 只认三种库存单据与两张客户单据。
  throw ruleError(new DocPrintRuleError('doc-type-invalid', docType));
}

/**
 * R-076 的四个端点：三条只读打印数据 + 一条追加痕迹。先授权、后读内容；
 * 不提供删除，也没有改痕迹的反向端点。
 */
export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const service: DocPrintService = app.container.resolve(docPrintToken);
    const settings: AppSettingsService = app.container.resolve(appSettingsToken);

    for (const base of ['/doc-print', '/doc-print/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    router.get(
      '/doc-print/templates',
      describeRoute({
        tags: ['Document print'],
        summary: 'List the three built-in print templates',
        description: 'Metadata only (code, name, docType, maxLines); no template content or file path. Requires bizDict.view.',
        operationId: 'listDocPrintTemplates',
        responses: {
          '200': objectResponse(DocPrintTemplatesSchema, 'The built-in templates and current defaults'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeSettings(context, 'view');
        await next();
      },
      async (context) => context.json({
        items: DOC_PRINT_TEMPLATES,
        defaults: await settings.defaultTemplates(),
      }),
    );

    router.patch(
      '/doc-print/templates/default',
      describeRoute({
        tags: ['Document print'],
        summary: 'Set the default print template of one document type',
        description: 'Requires bizDict.manage (root). Writes only the docType→templateCode mapping in appSettings.',
        operationId: 'setDocPrintTemplateDefault',
        responses: {
          '200': objectResponse(DefaultTemplatesResultSchema, 'The updated default mapping'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeSettings(context, 'manage');
        await next();
      },
      apiValidator('json', SetDefaultTemplateBody),
      async (context) => {
        const { docType, templateCode } = context.req.valid('json');
        const template = templateByCode(templateCode);
        if (template === undefined)
          throw templateError('PRINT_TEMPLATE_INVALID', 'Unknown print template code.');
        if (template.docType !== docType)
          throw templateError('PRINT_TEMPLATE_DOC_TYPE_MISMATCH', 'The template does not match the document type.');
        return context.json({
          defaultTemplates: await settings.setDefaultTemplate(docType, templateCode, actorOf(context)),
        });
      },
    );

    const readRoute = (
      path: '/doc-print/internal-use/:docNo' | '/doc-print/sales-issue/:docNo' | '/doc-print/purchase-receipt/:docNo',
      docType: StockPrintDocTypePath,
      operationId: string,
      summary: string,
    ) => {
      router.get(
        path,
        describeRoute({
          tags: ['Document print'],
          summary,
          description: 'Requires the matching print action; price keys require printPrice too. The response never carries document data without print.',
          operationId,
          responses: {
            '200': objectResponse(PrintDataSchema, 'The print-ready document'),
            '401': apiErrorResponse(401),
            '403': apiErrorResponse(403),
            '404': apiErrorResponse(404),
            '500': apiErrorResponse(500),
          },
        }),
        apiValidator('param', PrintDocParam),
        async (context) => {
          const config = PRINT_DOC_TYPES[docType];
          await authorizePrint(context, config.resource, 'print');
          const withPrice = await authorizePrint(context, config.resource, 'printPrice');
          try {
            const data = await service.read(context.req.param('docNo') ?? '', config.reason, withPrice);
            // 按默认模板的 maxLines 截断明细；默认不存在时用第一张内置模板。
            const maxLines = maxLinesOf(docType, await settings.defaultTemplates());
            // R-132：销售出库单落款改用公司信息 + 发货人；内部领用与采购入库模板不动。
            const company = docType === 'sales-issue' ? { company: await settings.companyInfo() } : {};
            return context.json({ ...data, lines: data.lines.slice(0, maxLines), ...company });
          } catch (error) {
            throw ruleError(error);
          }
        },
      );
    };

    readRoute('/doc-print/internal-use/:docNo', 'internal-use', 'getInternalUsePrintData', 'Print data of one internal issue');
    readRoute('/doc-print/sales-issue/:docNo', 'sales-issue', 'getSalesIssuePrintData', 'Print data of one sales issue');
    readRoute('/doc-print/purchase-receipt/:docNo', 'purchase-receipt', 'getPurchaseReceiptPrintData', 'Print data of one purchase receipt');

    // 小修片 A 第 5 条：销售没有库存单据读授权，订单详情要一个只回出库单号的窄读出口。
    router.get(
      '/doc-print/sales-issue-doc/:orderId',
      describeRoute({
        tags: ['Document print'],
        summary: 'Find the latest posted sales issue document number of a sales order',
        description:
          'Requires docPrintSalesIssue.print. Returns only the document number of the latest posted sales issue of that sales order, or null when none exists; no lines, prices or other document data.',
        operationId: 'getSalesIssueDoc',
        responses: {
          '200': objectResponse(SalesIssueDocLookupSchema, 'The posted sales issue document number, or null'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('param', SalesIssueDocLookupParam),
      async (context) => {
        await authorizePrint(
          context,
          PRINT_DOC_TYPES['sales-issue'].resource,
          'print',
        );
        const docNo = await service.salesIssueDocNo(context.req.param('orderId') ?? '');
        return context.json({ docNo });
      },
    );

    // R-132：给客户看的报价单与销售订单打印数据；只回白名单字段，先授权后读内容。
    router.get(
      '/doc-print/quotation/:id',
      describeRoute({
        tags: ['Document print'],
        summary: 'Customer print data of one quotation',
        description:
          'Requires docPrintQuotation.print. Returns only customer-facing fields: company information, document number and dates, customer name and document contact fields when present, lines, totals, remark, handler name and the voided flag. Never returns costs, stock, internal status codes, creator accounts or other documents.',
        operationId: 'getQuotationPrintData',
        responses: {
          '200': objectResponse(QuotationPrintDataSchema, 'The customer-ready quotation'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('param', CustomerDocParam),
      async (context) => {
        await authorizePrint(context, 'docPrintQuotation', 'print');
        try {
          const company = await settings.companyInfo();
          return context.json(await service.readQuotation(context.req.param('id') ?? '', company));
        } catch (error) {
          throw ruleError(error);
        }
      },
    );

    router.get(
      '/doc-print/sales-order/:id',
      describeRoute({
        tags: ['Document print'],
        summary: 'Customer print data of one sales order',
        description:
          'Requires docPrintSalesOrder.print. Returns only customer-facing fields: company information, order number and date, customer name and order contact fields when present, lines joined with item name / specification / unit, three totals, remark, handler name and the voided flag. Never returns costs, stock satisfaction, internal status codes, creator accounts or other documents.',
        operationId: 'getSalesOrderPrintData',
        responses: {
          '200': objectResponse(SalesOrderPrintDataSchema, 'The customer-ready sales order'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('param', CustomerDocParam),
      async (context) => {
        await authorizePrint(context, 'docPrintSalesOrder', 'print');
        try {
          const company = await settings.companyInfo();
          return context.json(await service.readSalesOrder(context.req.param('id') ?? '', company));
        } catch (error) {
          throw ruleError(error);
        }
      },
    );

    // RS-MFG-012：工单打印沿用 workOrders.view，只读版式，没有价格与打印痕迹。
    router.get(
      '/doc-print/work-order/:docNo',
      describeRoute({
        tags: ['Document print'],
        summary: 'Print data of one work order',
        description:
          'Requires workOrders.view. Returns the work-order header, product summary, locked BOM, owner name and operation rows; no prices, no contact details, and no print trace.',
        operationId: 'getWorkOrderPrintData',
        responses: {
          '200': objectResponse(PrintWorkOrderDataSchema, 'The print-ready work order'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('param', PrintDocParam),
      async (context) => {
        await authorizePrint(context, PRINT_DOC_TYPES['work-order'].resource, 'view');
        try {
          return context.json(await service.readWorkOrder(context.req.param('docNo') ?? ''));
        } catch (error) {
          throw ruleError(error);
        }
      },
    );

    router.post(
      '/doc-print/:docType/:docNo/print-mark',
      describeRoute({
        tags: ['Document print'],
        summary: 'Append one print mark to a document',
        description: 'Requires the matching print action. Increments printCount and writes the time and actor in one transaction; no delete endpoint exists.',
        operationId: 'markDocPrint',
        responses: {
          '201': objectResponse(PrintMarkSchema, 'The updated print trace'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '409': apiErrorResponse(409),
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('param', PrintDocParam),
      async (context) => {
        // docType 非法先回 404，不给内容；合法时再按对应资源授权。
        const target = configOf(context);
        await authorizePrint(context, target.resource, 'print');
        try {
          const actor = actorOf(context);
          const log = operationLogCallOf(context);
          const marked = target.kind === 'stock'
            ? await service.mark(target.docNo, target.reason, actor, log, target.resource)
            : target.customerKind === 'quotation'
              ? await service.markQuotation(target.id, actor, log)
              : await service.markSalesOrder(target.id, actor, log);
          return context.json(marked, 201);
        } catch (error) {
          throw ruleError(error);
        }
      },
    );

    return new Hono().route('/', router);
  },
);
