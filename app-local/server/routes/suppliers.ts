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
  authorizeParty,
  missingParty,
  objectResponse,
  operationOf,
  partyApiError,
  type PartyAction,
} from './party-api.js';
import {
  CreateContactBody,
  CreateSupplierBody,
  PartyContactSchema,
  SupplierDetailSchema,
  SupplierListQuery,
  SupplierListSchema,
  SupplierOptionsQuery,
  SupplierOptionsSchema,
  UpdateContactBody,
  UpdateSupplierBody,
} from './party-schemas.js';
import { supplierServiceToken } from '../providers/party-profiles.js';

/**
 * R-096 第二片：供应商管理组的服务端（第四片的页面用）。
 *
 * 与客户组同形不同列：多 status、buyer 与收款三列，关联订单数是采购订单数；
 * 没有交货地址。停用是 PATCH 的一个字段，不另开端点，也不要求原因。
 * 授权在参数校验与读内容之前；实体信息经档案读出，不单独开放 businessEntities。
 */
const domain = 'suppliers' as const;

type PartyContext = Parameters<typeof authorizeParty>[0];

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const service = app.container.resolve(supplierServiceToken);

    for (const base of ['/suppliers', '/suppliers/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    const authorizeFirst = (action: PartyAction, fallback?: PartyAction) =>
      async (context: PartyContext, next: () => Promise<void>): Promise<void> => {
        await authorizeParty(context, domain, action, fallback);
        await next();
      };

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
      '/suppliers',
      describeRoute({
        tags: ['Suppliers'],
        summary: 'List suppliers',
        description:
          'Requires suppliers.view. q matches entity name and supplier code (multiple words all match, case-insensitive); group, buyer, status or its alias displayStatus, and the customFieldName + customFieldValue pair (both required, exact match) filter the archive; sorted by code; paginated 20 per page, at most 100.',
        operationId: 'listSuppliers',
        responses: {
          '200': objectResponse(SupplierListSchema, 'One page of suppliers'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('view'),
      apiValidator('query', SupplierListQuery),
      async (context) => {
        const query = context.req.valid('query');
        // 页面隐藏按钮不是服务端防线：订单数按 purchaseOrders.view 再判一次，
        // 没有这个动作时服务层既不查采购订单，也不回 relatedOrderCount。
        const result = await service.list(query, {
          canViewOrders: async () => {
            const decision = await context.get('authz').authorize({
              resource: { type: 'composite', id: 'purchaseOrders' },
              action: 'view',
            });
            return decision.effect !== 'deny';
          },
        });
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/suppliers/options',
      describeRoute({
        tags: ['Suppliers'],
        summary: 'Narrow supplier picker for searchable selects',
        description:
          'Requires suppliers.view or suppliers.options. Returns only active suppliers as id, code and name; q matches name and code; no contacts, phone, email or bank details are ever read. suppliers.options is the picker-only action for roles that choose a supplier on a stock document without reading the archive.',
        operationId: 'listSupplierOptions',
        responses: {
          '200': objectResponse(SupplierOptionsSchema, 'One page of narrow suppliers'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('view', 'options'),
      apiValidator('query', SupplierOptionsQuery),
      async (context) => {
        const query = context.req.valid('query');
        const result = await service.options(query);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/suppliers/:id',
      describeRoute({
        tags: ['Suppliers'],
        summary: 'Read one supplier with its contacts',
        description:
          'Requires suppliers.view. Entity fields are read through the supplier profile; there are no delivery addresses. The detail also carries legalPerson, customFields and the narrow attachment list (id, name, contentType, size only). A person that is only a customer returns 404.',
        operationId: 'readSupplier',
        responses: {
          '200': objectResponse(SupplierDetailSchema, 'The supplier with contacts'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('view'),
      async (context) => {
        const row = await service.detail(context.req.param('id'));
        if (row === undefined) throw missingParty(domain);
        return context.json(row);
      },
    );

    router.post(
      '/suppliers',
      describeRoute({
        tags: ['Suppliers'],
        summary: 'Create a supplier',
        description:
          'Requires suppliers.create. Send entity fields (name and optional taxId, address, phone, email) or an existing entityId, not both. A matching name + tax number links to the same business entity and reports linkedExistingEntity; the code is issued by the code service as SU-… and cannot be set by the client. New suppliers are active. Optional legalPerson, customFields ({name,value} pairs, at most 10) and fileIds (at most 10, bound as a whole group) are replica fields on the supplier profile.',
        operationId: 'createSupplier',
        responses: {
          '201': objectResponse(SupplierDetailSchema, 'The created supplier'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '409': apiErrorResponse(409),
          '422': objectResponse(SupplierDetailSchema, 'A supplier rule was violated'),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('create'),
      apiValidator('json', CreateSupplierBody),
      async (context) => {
        const session = context.get('auth');
        const row = await withMappedErrors(context, async () =>
          service.create(context.req.valid('json'), session?.user?.id, operationOf(context)),
        );
        return context.json(row, 201);
      },
    );

    router.patch(
      '/suppliers/:id',
      describeRoute({
        tags: ['Suppliers'],
        summary: 'Edit a supplier, its shared business entity or its status',
        description:
          'Requires suppliers.update. Changing name, tax number, address, phone or email changes the shared business entity, so a linked customer profile changes too; the response reports sharedWithCustomer. Deactivating is a status field on this endpoint, not a separate route, and needs no reason. Optional legalPerson, customFields ({name,value} pairs, at most 10) and fileIds (at most 10, re-bound as a whole group) are replica fields on the supplier profile.',
        operationId: 'updateSupplier',
        responses: {
          '200': objectResponse(SupplierDetailSchema, 'The updated supplier'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '409': apiErrorResponse(409),
          '422': objectResponse(SupplierDetailSchema, 'A supplier rule was violated'),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst('update'),
      apiValidator('json', UpdateSupplierBody),
      async (context) => {
        const row = await withMappedErrors(context, async () =>
          service.update(context.req.param('id'), context.req.valid('json'), operationOf(context)),
        );
        return context.json(row);
      },
    );

    router.post(
      '/suppliers/:id/contacts',
      describeRoute({
        tags: ['Suppliers'],
        summary: 'Add a contact to a supplier',
        description:
          'Requires suppliers.update. Contacts belong to this supplier profile only; at most one contact is primary.',
        operationId: 'createSupplierContact',
        responses: {
          '201': objectResponse(PartyContactSchema, 'The created contact'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': objectResponse(PartyContactSchema, 'A supplier rule was violated'),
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
      '/suppliers/:id/contacts/:contactId',
      describeRoute({
        tags: ['Suppliers'],
        summary: 'Edit a contact of a supplier',
        operationId: 'updateSupplierContact',
        responses: {
          '200': objectResponse(PartyContactSchema, 'The updated contact'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': objectResponse(PartyContactSchema, 'A supplier rule was violated'),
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

    // P0：删联系人。沿用父档案的 update 动作；按 ownerId 限定，别的档案或另一侧的联系人回 404。
    router.delete(
      '/suppliers/:id/contacts/:contactId',
      describeRoute({
        tags: ['Suppliers'],
        summary: 'Remove a contact from a supplier',
        description:
          'Requires suppliers.update. The contact must belong to this supplier profile; an id of another profile or of the customer side returns 404. Removing the primary contact clears primaryContactId and leaves no contact marked primary.',
        operationId: 'removeSupplierContact',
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

    return new Hono().route('/', router);
  },
);
