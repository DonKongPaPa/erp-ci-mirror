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
  apiErrorResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  emptyResponse,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import {
  getRequestLocale,
  getRequestTranslator,
} from '@nocobase/i18n/server';
import { Hono } from 'hono';

import {
  authorizeCustomerRead,
  authorizeParty,
  missingParty,
  type CustomerReadMode,
  type PartyAction,
  objectResponse,
  operationOf,
  partyApiError,
} from './party-api.js';
import {
  AddressSchema,
  CreateAddressBody,
  CreateContactBody,
  CreateCustomerBody,
  CustomerDetailResponseSchema,
  CustomerDetailSchema,
  CustomerLedgerQuery,
  CustomerLedgerSchema,
  CustomerListQuery,
  CustomerListResponseSchema,
  CustomerOptionsQuery,
  CustomerOptionsSchema,
  PartyContactSchema,
  UpdateAddressBody,
  UpdateContactBody,
  UpdateCustomerBody,
} from './party-schemas.js';
import { customerServiceToken } from '../providers/party-profiles.js';
import { reconciliationReaderToken } from '../providers/reconciliation.js';

/**
 * R-096 第二片：CRM 组的客户端点（第三片的页面用）。
 *
 * 读 customers.view，建 customers.create，改 / 联系人 / 地址写 customers.update；
 * R-028 售后加片：只持 customers.viewContacts 时列表与详情改走裁剪后的窄形状。
 * 实体信息经档案读出，不单独开放 businessEntities。授权在每条的参数校验与读内容
 * 之前（带请求体与查询串的端点尤其如此）。没有删除：客户没有停用概念。
 */
const domain = 'customers' as const;

type PartyContext = Parameters<typeof authorizeParty>[0];

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const service = app.container.resolve(customerServiceToken);
    const ledger = app.container.resolve(reconciliationReaderToken);

    for (const base of ['/customers', '/customers/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    /** 先授权后校验：放在 apiValidator 之前的中间件，校验解出来的只会是已授权的请求。 */
    const authorizeFirst = (action: PartyAction, fallback?: PartyAction) =>
      async (context: PartyContext, next: () => Promise<void>): Promise<void> => {
        await authorizeParty(context, domain, action, fallback);
        await next();
      };

    // R-028 售后加片：列表与详情按 customers.view / viewContacts 决定全份还是裁剪形状。
    const readModes = new WeakMap<PartyContext, CustomerReadMode>();
    const authorizeReadFirst = () =>
      async (
        context: PartyContext,
        next: () => Promise<void>,
      ): Promise<void> => {
        readModes.set(context, await authorizeCustomerRead(context));
        await next();
      };
    const readModeOf = (context: PartyContext): CustomerReadMode =>
      readModes.get(context) ?? 'full';

    const withMappedErrors = async <T>(
      context: PartyContext,
      work: () => Promise<T>,
    ): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        throw partyApiError(
          domain,
          error,
          getRequestTranslator(context),
          getRequestLocale(context) ?? 'zh-CN',
        );
      }
    };

    router.get(
      '/customers',
      describeRoute({
        tags: ['Customers'],
        summary: 'List customers',
        description:
          'Requires customers.view or customers.viewContacts. With customers.view the full shape is returned; with only customers.viewContacts the narrow shape id, code, name, contacts (name/title/phone/email) and addresses (address) is returned, and filters other than q are ignored. q matches entity name and customer code (multiple words all match, case-insensitive); group and salesperson filter the archive columns; sourceCode, levelCode and followUpStatusCode match dictionary codes; contactFrom/contactTo filter lastContactAt and nextContactFrom/nextContactTo filter nextContactDate inclusively by date; sorted by code; paginated 20 per page, at most 100. Customers have no status column.',
        operationId: 'listCustomers',
        responses: {
          '200': objectResponse(CustomerListResponseSchema, 'One page of customers'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeReadFirst(),
      apiValidator('query', CustomerListQuery),
      async (context) => {
        const query = context.req.valid('query');
        if (readModeOf(context) === 'contacts') {
          const result = await service.listContacts(query);
          return context.json({ ...result, page: query.page, pageSize: query.pageSize });
        }
        // 页面隐藏按钮不是服务端防线：订单数按 salesOrders.view 再判一次，
        // 没有这个动作时服务层既不查销售订单，也不回 relatedOrderCount。
        const result = await service.list(query, {
          canViewOrders: async () => {
            const decision = await context.get('authz').authorize({
              resource: { type: 'composite', id: 'salesOrders' },
              action: 'view',
            });
            return decision.effect !== 'deny';
          },
        });
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/customers/options',
      describeRoute({
        tags: ['Customers'],
        summary: 'Narrow customer picker for searchable selects',
        description:
          'Requires customers.view or customers.options. Returns only id, code and name; q matches name and code; never reads contacts, phone, email or address. customers.options is the picker-only action for roles that choose a customer on a stock document without reading the archive.',
        operationId: 'listCustomerOptions',
        responses: {
          '200': objectResponse(CustomerOptionsSchema, 'One page of narrow customers'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('view', 'options'),
      apiValidator('query', CustomerOptionsQuery),
      async (context) => {
        const query = context.req.valid('query');
        const result = await service.options(query);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/customers/:id',
      describeRoute({
        tags: ['Customers'],
        summary: 'Read one customer with its contacts and delivery addresses',
        description:
          'Requires customers.view or customers.viewContacts. With customers.view the full shape is returned; with only customers.viewContacts the narrow shape id, code, name, contacts (name/title/phone/email) and addresses (address) is returned. Entity fields are read through the customer profile. A person that is only a supplier returns 404; there is no status column for customers.',
        operationId: 'readCustomer',
        responses: {
          '200': objectResponse(CustomerDetailResponseSchema, 'The customer with contacts and addresses'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeReadFirst(),
      async (context) => {
        const id = context.req.param('id');
        if (readModeOf(context) === 'contacts') {
          const row = await service.detailContacts(id);
          if (row === undefined) throw missingParty(domain);
          return context.json(row);
        }
        const row = await service.detail(id);
        if (row === undefined) throw missingParty(domain);
        return context.json(row);
      },
    );

    // R-096 第二批：销售在客户详情里看本客户的开票、收款与出库。窄读动作与 view 分开，
    // 仍要求客户档案的读授权（customers.view）；不授财务单据与库存的字段；先授权、后校验、后读内容。
    router.get(
      '/customers/:id/finance-ledger',
      describeRoute({
        tags: ['Customers'],
        summary: 'List the invoice, income or outbound records of one customer, four columns only',
        description:
          'Requires customers.financeLedgerView and customers.view. Each income or invoice row has docNo, date, amount, isRefund and remark (refund amounts are negative; outbound rows keep docNo, date, amount and remark plus the warehouses the document touches): no record id, handler, customer summary or lines. A person that is only a supplier returns 404.',
        operationId: 'listCustomerFinanceLedger',
        responses: {
          '200': objectResponse(CustomerLedgerSchema, 'One page of four-column rows'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        // 只有窄读动作还不够：还要客户档案的读授权（客户没有行级范围）。
        await authorizeParty(context, domain, 'financeLedgerView');
        await authorizeParty(context, domain, 'view');
        await next();
      },
      apiValidator('query', CustomerLedgerQuery),
      async (context) => {
        const target = await service.detail(context.req.param('id'));
        if (target === undefined) throw missingParty(domain);
        const query = context.req.valid('query');
        const result = query.kind === 'out'
          ? await ledger.listCustomerOutbound(target.id, query)
          : await ledger.listCustomerLedger(
            query.kind === 'invoice' ? 'saleInvoice' : 'income', target.id, query,
          );
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.post(
      '/customers',
      describeRoute({
        tags: ['Customers'],
        summary: 'Create a customer',
        description:
          'Requires customers.create. Send entity fields (name and optional taxId, address, phone, email) or an existing entityId, not both. A matching name + tax number links to the same business entity and reports linkedExistingEntity; the code is issued by the code service as CU-… and cannot be set by the client.',
        operationId: 'createCustomer',
        responses: {
          '201': objectResponse(CustomerDetailSchema, 'The created customer'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '409': apiErrorResponse(409),
          '422': objectResponse(CustomerDetailSchema, 'A customer rule was violated'),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('create'),
      apiValidator('json', CreateCustomerBody),
      async (context) => {
        const session = context.get('auth');
        const row = await withMappedErrors(context, async () =>
          service.create(context.req.valid('json'), session?.user?.id, operationOf(context)),
        );
        return context.json(row, 201);
      },
    );

    router.patch(
      '/customers/:id',
      describeRoute({
        tags: ['Customers'],
        summary: 'Edit a customer or its shared business entity',
        description:
          'Requires customers.update. Changing name, tax number, address, phone or email changes the shared business entity, so a linked supplier profile changes too; the response reports sharedWithSupplier. The code cannot change.',
        operationId: 'updateCustomer',
        responses: {
          '200': objectResponse(CustomerDetailSchema, 'The updated customer'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '409': apiErrorResponse(409),
          '422': objectResponse(CustomerDetailSchema, 'A customer rule was violated'),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('update'),
      apiValidator('json', UpdateCustomerBody),
      async (context) => {
        const row = await withMappedErrors(context, async () =>
          service.update(context.req.param('id'), context.req.valid('json'), operationOf(context)),
        );
        return context.json(row);
      },
    );

    router.post(
      '/customers/:id/contacts',
      describeRoute({
        tags: ['Customers'],
        summary: 'Add a contact to a customer',
        description:
          'Requires customers.update. Contacts belong to this customer profile only; at most one contact is primary.',
        operationId: 'createCustomerContact',
        responses: {
          '201': objectResponse(PartyContactSchema, 'The created contact'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': objectResponse(PartyContactSchema, 'A customer rule was violated'),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('update'),
      apiValidator('json', CreateContactBody),
      async (context) => {
        const contact = await withMappedErrors(context, async () =>
          service.createContact(
            context.req.param('id'),
            context.req.valid('json'),
            operationOf(context),
          ),
        );
        return context.json(contact, 201);
      },
    );

    router.patch(
      '/customers/:id/contacts/:contactId',
      describeRoute({
        tags: ['Customers'],
        summary: 'Edit a contact of a customer',
        operationId: 'updateCustomerContact',
        responses: {
          '200': objectResponse(PartyContactSchema, 'The updated contact'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': objectResponse(PartyContactSchema, 'A customer rule was violated'),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('update'),
      apiValidator('json', UpdateContactBody),
      async (context) => {
        const contact = await withMappedErrors(context, async () =>
          service.updateContact(
            context.req.param('id'),
            context.req.param('contactId'),
            context.req.valid('json'),
            operationOf(context),
          ),
        );
        return context.json(contact);
      },
    );

    // P0：删联系人。沿用父档案的 update 动作；按 ownerId 限定，别的档案的 id 回 404。
    router.delete(
      '/customers/:id/contacts/:contactId',
      describeRoute({
        tags: ['Customers'],
        summary: 'Remove a contact from a customer',
        description:
          'Requires customers.update. The contact must belong to this customer profile; an id of another profile returns 404. Removing the primary contact clears primaryContactId and leaves no contact marked primary.',
        operationId: 'removeCustomerContact',
        responses: {
          '204': emptyResponse('The contact was removed.'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('update'),
      async (context) => {
        await withMappedErrors(context, async () =>
          service.deleteContact(
            context.req.param('id'),
            context.req.param('contactId'),
            operationOf(context),
          ),
        );
        return context.body(null, 204);
      },
    );

    router.post(
      '/customers/:id/addresses',
      describeRoute({
        tags: ['Customers'],
        summary: 'Add a delivery address to a customer',
        description: 'Requires customers.update. At most one address is the default.',
        operationId: 'createCustomerAddress',
        responses: {
          '201': objectResponse(AddressSchema, 'The created address'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': objectResponse(AddressSchema, 'A customer rule was violated'),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('update'),
      apiValidator('json', CreateAddressBody),
      async (context) => {
        const address = await withMappedErrors(context, async () =>
          service.createAddress(
            context.req.param('id'),
            context.req.valid('json'),
            operationOf(context),
          ),
        );
        return context.json(address, 201);
      },
    );

    router.patch(
      '/customers/:id/addresses/:addressId',
      describeRoute({
        tags: ['Customers'],
        summary: 'Edit, default or deactivate a delivery address of a customer',
        operationId: 'updateCustomerAddress',
        responses: {
          '200': objectResponse(AddressSchema, 'The updated address'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': objectResponse(AddressSchema, 'A customer rule was violated'),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('update'),
      apiValidator('json', UpdateAddressBody),
      async (context) => {
        const address = await withMappedErrors(context, async () =>
          service.updateAddress(
            context.req.param('id'),
            context.req.param('addressId'),
            context.req.valid('json'),
            operationOf(context),
          ),
        );
        return context.json(address);
      },
    );

    // P0：删交货地址。沿用父档案的 update 动作；按 customerId 限定，别的档案的 id 回 404。
    router.delete(
      '/customers/:id/addresses/:addressId',
      describeRoute({
        tags: ['Customers'],
        summary: 'Remove a delivery address from a customer',
        description:
          'Requires customers.update. The address must belong to this customer profile; an id of another profile returns 404. Removing the default address leaves no address of this customer marked default.',
        operationId: 'removeCustomerAddress',
        responses: {
          '204': emptyResponse('The address was removed.'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('update'),
      async (context) => {
        await withMappedErrors(context, async () =>
          service.deleteAddress(
            context.req.param('id'),
            context.req.param('addressId'),
            operationOf(context),
          ),
        );
        return context.body(null, 204);
      },
    );

    return new Hono().route('/', router);
  },
);
