import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { AuthorizationDeniedError } from '@nocobase/authorization/core';
import {
  apiErrorResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  resolver,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { Hono, type Context } from 'hono';

import { stockReportsToken } from '../providers/stock-reports.js';
import {
  BatchListQuery,
  BatchListSchema,
  SlowMovingListQuery,
  SlowMovingListSchema,
} from './stock-reports-schemas.js';

type ReportsContext = Context<AuthEnv & AuthorizationEnv>;

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

/** 沿用库存查询的 inventory.stockView：两个页面都没有新增业务资源或动作。 */
async function authorizeStockView(context: ReportsContext): Promise<void> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const reports = app.container.resolve(stockReportsToken);

    for (const base of ['/stock/batches', '/stock/slow-moving']) {
      router.use(base, auth.required(), authz.middleware());
    }

    router.get(
      '/stock/batches',
      describeRoute({
        tags: ['Inventory'],
        summary: 'List stock by batch',
        description: 'Read only. Requires inventory.stockView. One row per (item, warehouse, batch); the date range keeps batches with an outbound transaction in it.',
        operationId: 'listStockBatches',
        responses: {
          '200': objectResponse(BatchListSchema, 'One page of batch rows'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeStockView(context);
        await next();
      },
      apiValidator('query', BatchListQuery),
      async (context) => {
        await authorizeStockView(context);
        const query = context.req.valid('query');
        const result = await reports.listBatches(query);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/stock/slow-moving',
      describeRoute({
        tags: ['Inventory'],
        summary: 'List slow-moving stock',
        description: 'Read only. Requires inventory.stockView. Last outbound is the greatest stock_transactions.at with qtyDelta < 0; idle days are computed at read time. The tier filter uses disjoint 30/60/90/180 day buckets, with never-outbound rows in 180.',
        operationId: 'listSlowMovingStock',
        responses: {
          '200': objectResponse(SlowMovingListSchema, 'One page of slow-moving rows'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeStockView(context);
        await next();
      },
      apiValidator('query', SlowMovingListQuery),
      async (context) => {
        await authorizeStockView(context);
        const query = context.req.valid('query');
        const result = await reports.listSlowMoving(query);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    return new Hono().route('/', router);
  },
);
