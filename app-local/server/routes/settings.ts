import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import { AuthorizationDeniedError } from '@nocobase/authorization/core';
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
import { z } from 'zod';

import {
  AppSettingsRuleError,
  appSettingsToken,
  NOTIFICATION_DOC_TYPES,
  NOTIFICATION_TRIGGERS,
  PrecisionError,
  REMINDER_DAY_KEYS,
  type AppSettingsService,
  type CompanyInfo,
} from '../providers/app-settings.js';
import { peopleQueryServiceToken } from '../providers/departments.js';

/**
 * RS-SET-025 / RS-SET-026 的设置端点。沿用 R-072 RS-SET-019 的权限口径：
 * 提醒天数与数据精度的读要 bizDict.view（开单页与首页要用默认值），写要 bizDict.manage（只有 root）。
 * 通知规则不同：列清单会补收件人姓名，读取与维护同一类权限，只有 root 能读。
 * 先授权、后读内容；没有 DELETE，规则停用走 PATCH active=false。
 */
type SettingsContext = Context<AuthEnv & AuthorizationEnv>;

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});
const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a settings rule (422).',
);

const day = z.number().int().min(0).max(99);
const ReminderDaysSchema = z.object({
  salesDelivery: day, purchaseDelivery: day, productionDelivery: day,
  workOrder: day, operation: day,
});
export const UpdateReminderDaysBody = z.object({
  salesDelivery: day.optional(), purchaseDelivery: day.optional(),
  productionDelivery: day.optional(), workOrder: day.optional(),
  operation: day.optional(),
});
const RuleRecipientSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('approver') }),
  z.object({ type: z.literal('role'), key: z.string().trim().min(1).max(64) }),
  z.object({ type: z.literal('user'), userId: z.string().trim().min(1).max(64) }),
]);
export const CreateRuleBody = z.object({
  docType: z.enum(NOTIFICATION_DOC_TYPES),
  trigger: z.enum(NOTIFICATION_TRIGGERS),
  // 不传就是旧口径「审批人」；显式传 approver 等价。
  recipient: RuleRecipientSchema.optional(),
});
export const UpdateRuleBody = z
  .object({
    active: z.boolean().optional(),
    recipient: RuleRecipientSchema.optional(),
  })
  .refine(
    (value) => value.active !== undefined || value.recipient !== undefined,
    { message: 'Give at least one field to change.' },
  );
const RuleSchema = z.object({
  id: z.string(), docType: z.string(), trigger: z.string(),
  recipient: RuleRecipientSchema,
  // 指定人的当前姓名；角色名称由客户端按权限集清单翻译，审批人无需名称。
  recipientName: z.string().nullable().optional(),
  active: z.boolean(),
});
const RuleListSchema = z.object({ items: z.array(RuleSchema) });

/** RS-SET-019：0–6 整数；空 patch 没有意义，先挡掉。 */
const precisionValue = z.number().int().min(0).max(6);
export const UpdatePrecisionBody = z.object({
  qty: precisionValue.optional(),
  price: precisionValue.optional(),
}).refine((value) => value.qty !== undefined || value.price !== undefined);
const PrecisionSchema = z.object({ qty: precisionValue, price: precisionValue });

/** R-132：公司信息五项都可空；长度上限挡住任意长文本，空串合法。 */
const companyText = (max: number) => z.string().max(max);
const companyFields = {
  name: companyText(128), address: companyText(512), phone: companyText(64),
  bankName: companyText(128), accountNo: companyText(64),
} as const;
const CompanyInfoSchema = z.object(companyFields);
export const UpdateCompanyInfoBody = z.object({
  name: companyFields.name.optional(), address: companyFields.address.optional(),
  phone: companyFields.phone.optional(), bankName: companyFields.bankName.optional(),
  accountNo: companyFields.accountNo.optional(),
}).refine((value) => Object.values(value).some((one) => one !== undefined), {
  message: 'Give at least one field to change.',
});

function precisionError(error: unknown): ApiError {
  if (!(error instanceof PrecisionError)) throw error;
  const cannotDecrease = error.code === 'precision-cannot-decrease';
  return new ApiError({
    status: cannotDecrease ? 'FAILED_PRECONDITION' : 'INVALID_ARGUMENT',
    reason: cannotDecrease ? 'PRECISION_CANNOT_DECREASE' : 'PRECISION_INVALID',
    domain: 'appSettings',
    message: error.message,
    ...(cannotDecrease ? { httpStatus: 422 } : {}),
    cause: error,
  });
}

async function authorize(context: SettingsContext, action: 'view' | 'manage'): Promise<void> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'bizDict' },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
}

function actorOf(context: SettingsContext): string {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED', reason: 'AUTHENTICATION_REQUIRED',
      domain: 'appSettings', message: 'An authenticated user is required.',
    });
  }
  return session.user.id;
}

function ruleError(error: unknown): ApiError {
  if (!(error instanceof AppSettingsRuleError)) throw error;
  const reasons: Record<AppSettingsRuleError['code'], string> = {
    'doc-type-invalid': 'RULE_DOC_TYPE_INVALID',
    'trigger-invalid': 'RULE_TRIGGER_INVALID',
    'recipient-invalid': 'RULE_RECIPIENT_INVALID',
    'rule-not-found': 'RULE_NOT_FOUND',
    'empty-patch': 'RULE_EMPTY_PATCH',
  };
  return new ApiError({
    status: error.code === 'rule-not-found' ? 'NOT_FOUND' : 'FAILED_PRECONDITION',
    reason: reasons[error.code],
    domain: 'appSettings',
    message: error.message,
    ...(error.code === 'empty-patch' || error.code === 'recipient-invalid'
      ? { httpStatus: 422 }
      : {}),
    cause: error,
  });
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const settings: AppSettingsService = app.container.resolve(appSettingsToken);
  // RS-SET-025：规则里只存指定人的标识；列清单时补当前姓名，不回邮箱或手机号。
  const people = app.container.resolve(peopleQueryServiceToken);

  for (const base of [
    '/settings/reminder-days',
    '/settings/precision',
    '/settings/notification-rules',
    '/settings/notification-rules/*',
    '/settings/company-info',
  ]) {
    router.use(base, auth.required(), authz.middleware());
  }

  router.get(
    '/settings/reminder-days',
    describeRoute({
      tags: ['Settings'], summary: 'Get global reminder days', operationId: 'getReminderDays',
      responses: {
        '200': objectResponse(ReminderDaysSchema, 'The five reminder day groups'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'view');
      await next();
    },
    async (context) => context.json(await settings.reminderDays()),
  );

  router.patch(
    '/settings/reminder-days',
    describeRoute({
      tags: ['Settings'], summary: 'Update global reminder days', operationId: 'updateReminderDays',
      responses: {
        '200': objectResponse(ReminderDaysSchema, 'The saved reminder days'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401), '403': apiErrorResponse(403),
      },
    }),
    async (context, next) => {
      await authorize(context, 'manage');
      await next();
    },
    apiValidator('json', UpdateReminderDaysBody),
    async (context) => {
      const current = await settings.reminderDays();
      const patch = context.req.valid('json');
      const next = { ...current };
      for (const key of REMINDER_DAY_KEYS) {
        if (patch[key] !== undefined) next[key] = patch[key];
      }
      return context.json(await settings.setReminderDays(next, actorOf(context)));
    },
  );

  router.get(
    '/settings/precision',
    describeRoute({
      tags: ['Settings'], summary: 'Get global number precision', operationId: 'getPrecision',
      responses: {
        '200': objectResponse(PrecisionSchema, 'Quantity and price decimal places (default 3)'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'view');
      await next();
    },
    async (context) => context.json(await settings.precision()),
  );

  router.patch(
    '/settings/precision',
    describeRoute({
      tags: ['Settings'], summary: 'Raise global number precision', operationId: 'updatePrecision',
      description: 'Values may only increase; lowering returns 422 PRECISION_CANNOT_DECREASE.',
      responses: {
        '200': objectResponse(PrecisionSchema, 'The saved precision'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '422': unprocessable,
      },
    }),
    async (context, next) => {
      await authorize(context, 'manage');
      await next();
    },
    apiValidator('json', UpdatePrecisionBody),
    async (context) => {
      try {
        return context.json(
          await settings.setPrecision(context.req.valid('json'), actorOf(context)),
        );
      } catch (error) {
        throw precisionError(error);
      }
    },
  );

  router.get(
    '/settings/company-info',
    describeRoute({
      tags: ['Settings'], summary: 'Get company information printed on customer documents',
      operationId: 'getCompanyInfo',
      description: 'Requires bizDict.manage (root). Five text fields, all optional; an unsaved setting reads back as empty strings.',
      responses: {
        '200': objectResponse(CompanyInfoSchema, 'The company header and bank details'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      // 只有维护系统设置的 root 需要读这一页；客户打印端点在服务端直接读同一个服务，不经过这里。
      await authorize(context, 'manage');
      await next();
    },
    async (context) => context.json(await settings.companyInfo()),
  );

  router.patch(
    '/settings/company-info',
    describeRoute({
      tags: ['Settings'], summary: 'Save company information printed on customer documents',
      operationId: 'updateCompanyInfo',
      description: 'Requires bizDict.manage (root). Every field is optional and may be cleared to an empty string.',
      responses: {
        '200': objectResponse(CompanyInfoSchema, 'The saved company information'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'manage');
      await next();
    },
    apiValidator('json', UpdateCompanyInfoBody),
    async (context) => {
      const patch = context.req.valid('json') as Partial<CompanyInfo>;
      return context.json(await settings.setCompanyInfo(patch, actorOf(context)));
    },
  );

  router.get(
    '/settings/notification-rules',
    describeRoute({
      tags: ['Settings'], summary: 'List business notification rules', operationId: 'listNotificationRules',
      responses: {
        '200': objectResponse(RuleListSchema, 'The notification rules'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      // RS-SET-025：规则里可能带指定人姓名，读取面收窄到能维护设置的人。
      await authorize(context, 'manage');
      await next();
    },
    async (context) => {
      const items = await settings.rules();
      const userIds = items.flatMap((one): readonly string[] =>
        one.recipient.type === 'user' ? [one.recipient.userId] : [],
      );
      const named = userIds.length === 0 ? [] : await people.byIds(userIds);
      const names = new Map(named.map((person) => [person.id, person.name ?? '']));
      return context.json({
        items: items.map((one) =>
          one.recipient.type === 'user'
            ? { ...one, recipientName: names.get(one.recipient.userId) ?? null }
            : one,
        ),
      });
    },
  );

  router.post(
    '/settings/notification-rules',
    describeRoute({
      tags: ['Settings'], summary: 'Create a business notification rule', operationId: 'createNotificationRule',
      responses: {
        '201': objectResponse(RuleSchema, 'The created rule'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '422': unprocessable,
      },
    }),
    async (context, next) => {
      await authorize(context, 'manage');
      await next();
    },
    apiValidator('json', CreateRuleBody),
    async (context) => {
      try {
        const rule = await settings.createRule(
          context.req.valid('json'),
          actorOf(context),
        );
        return context.json(rule, 201);
      } catch (error) {
        throw ruleError(error);
      }
    },
  );

  router.patch(
    '/settings/notification-rules/:id',
    describeRoute({
      tags: ['Settings'], summary: 'Update a business notification rule', operationId: 'updateNotificationRule',
      responses: {
        '200': objectResponse(RuleSchema, 'The updated rule'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable,
      },
    }),
    async (context, next) => {
      await authorize(context, 'manage');
      await next();
    },
    apiValidator('json', UpdateRuleBody),
    async (context) => {
      try {
        return context.json(
          await settings.updateRule(context.req.param('id'), context.req.valid('json')),
        );
      } catch (error) {
        throw ruleError(error);
      }
    },
  );

  return new Hono().route('/', router);
});
