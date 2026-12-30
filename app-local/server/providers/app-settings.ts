import { randomUUID } from 'node:crypto';

import type { AppPluginApplication } from '@nocobase/app-server/plugins';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import { createServiceToken, ServiceProvider, type ServiceToken } from '@nocobase/service-provider';

/**
 * RS-SET-025 / RS-SET-026 的全局设置读写。
 *
 * 一张键值表装两类设置：提醒天数（五个旧系统组，默认值是旧系统事实）与业务通知规则。
 * 没有预置行：读不到时提醒天数回代码常量，通知规则回空数组。规则只停用不删除，
 * 没有 DELETE 端点。通知对象只存口径（审批人 / 角色键 / 人员标识），不存姓名与联系方式。
 */

export const REMINDER_DAYS_CODE = 'reminder.days';
export const NOTIFICATION_RULES_CODE = 'notification.rules';
/** RS-SET-019 / 027：同一张表再放三个键；只建键，不预置行。 */
export const PRECISION_QTY_CODE = 'precision.qty';
export const PRECISION_PRICE_CODE = 'precision.price';
export const DOC_PRINT_DEFAULTS_CODE = 'docPrint.defaultTemplates';
/** R-132：给客户看的单据上的公司抬头与落款（名称 / 地址 / 电话 / 开户行 / 账号，五项都可空）。 */
export const COMPANY_INFO_CODE = 'company.info';

export const REMINDER_DAY_KEYS = [
  'salesDelivery',
  'purchaseDelivery',
  'productionDelivery',
  'workOrder',
  'operation',
] as const;
export type ReminderDayKey = (typeof REMINDER_DAY_KEYS)[number];
export type ReminderDays = Record<ReminderDayKey, number>;

/** 旧系统事实：销售/采购/生产交付 2 天，工单/工序 0 天（差距盘点 §8）。 */
export const DEFAULT_REMINDER_DAYS: ReminderDays = {
  salesDelivery: 2,
  purchaseDelivery: 2,
  productionDelivery: 2,
  workOrder: 0,
  operation: 0,
};

/** 现有审批覆盖的三类单据；与 lifecycle 事件上的 collectionName 对应。 */
export const NOTIFICATION_DOC_TYPES = [
  'financeRequestDocs',
  'purchaseRequests',
  'documentCorrections',
] as const;
export type NotificationDocType = (typeof NOTIFICATION_DOC_TYPES)[number];

/** 最小触发集合：提交、审批通过、驳回。 */
export const NOTIFICATION_TRIGGERS = ['submit', 'approve', 'reject'] as const;
export type NotificationTrigger = (typeof NOTIFICATION_TRIGGERS)[number];

/**
 * RS-SET-025：通知对象三选一。approver 是旧系统的默认口径（不选就是审批人），
 * role 按权限集指派动态解析收件人，user 指定一位账号；只在触发时取账号，规则里不存姓名。
 */
export type NotificationRecipient =
  | { readonly type: 'approver' }
  | { readonly type: 'role'; readonly key: string }
  | { readonly type: 'user'; readonly userId: string };

export interface NotificationRule {
  readonly id: string;
  readonly docType: NotificationDocType;
  readonly trigger: NotificationTrigger;
  readonly recipient: NotificationRecipient;
  readonly active: boolean;
}

export const DEFAULT_NOTIFICATION_RECIPIENT: NotificationRecipient = {
  type: 'approver',
};

export function isNotificationRecipient(
  value: unknown,
): value is NotificationRecipient {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.type === 'approver') return true;
  if (candidate.type === 'role') {
    return typeof candidate.key === 'string' && candidate.key.trim() !== '';
  }
  if (candidate.type === 'user') {
    return typeof candidate.userId === 'string' && candidate.userId.trim() !== '';
  }
  return false;
}

export type RuleErrorCode =
  | 'doc-type-invalid'
  | 'trigger-invalid'
  | 'recipient-invalid'
  | 'rule-not-found'
  | 'empty-patch';

export class AppSettingsRuleError extends Error {
  public constructor(
    public readonly code: RuleErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AppSettingsRuleError';
  }
}

/** 数量与单价的小数位；旧系统默认 3，调高后不许降低（R-072 第三批）。 */
export interface Precision {
  readonly qty: number;
  readonly price: number;
}
export type PrecisionKey = keyof Precision;
export const DEFAULT_PRECISION: Precision = { qty: 3, price: 3 };
const PRECISION_KEYS = ['qty', 'price'] as const;
const PRECISION_CODES: Record<PrecisionKey, string> = {
  qty: PRECISION_QTY_CODE,
  price: PRECISION_PRICE_CODE,
};

export type PrecisionErrorCode = 'precision-invalid' | 'precision-cannot-decrease';

export class PrecisionError extends Error {
  public constructor(
    public readonly code: PrecisionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PrecisionError';
  }
}

/** docType 路径段 → 内置模板编码；只存映射，不存模板内容。 */
export type DefaultTemplates = Readonly<Record<string, string>>;

/** R-132：公司信息五项都是字符串，未填就是空串；没有预置行。 */
export const COMPANY_INFO_KEYS = ['name', 'address', 'phone', 'bankName', 'accountNo'] as const;
export type CompanyInfoKey = (typeof COMPANY_INFO_KEYS)[number];
export type CompanyInfo = Readonly<Record<CompanyInfoKey, string>>;
export const EMPTY_COMPANY_INFO: CompanyInfo = {
  name: '', address: '', phone: '', bankName: '', accountNo: '',
};

export interface AppSettingsService {
  reminderDays(): Promise<ReminderDays>;
  setReminderDays(value: ReminderDays, updatedById?: string): Promise<ReminderDays>;
  precision(): Promise<Precision>;
  setPrecision(patch: Partial<Precision>, updatedById?: string): Promise<Precision>;
  defaultTemplates(): Promise<DefaultTemplates>;
  setDefaultTemplate(docType: string, templateCode: string, updatedById?: string): Promise<DefaultTemplates>;
  companyInfo(): Promise<CompanyInfo>;
  setCompanyInfo(patch: Partial<CompanyInfo>, updatedById?: string): Promise<CompanyInfo>;
  rules(): Promise<readonly NotificationRule[]>;
  createRule(input: {
    readonly docType: NotificationDocType;
    readonly trigger: NotificationTrigger;
    readonly recipient?: NotificationRecipient;
  }, actorId: string): Promise<NotificationRule>;
  updateRule(
    id: string,
    patch: {
      readonly active?: boolean;
      readonly recipient?: NotificationRecipient;
    },
  ): Promise<NotificationRule>;
  /** 通知效果用：规则 table 读失败时返回空，不影响原有审批通知。 */
  matchingRules(docType: string, trigger: string): Promise<readonly NotificationRule[]>;
}

type SettingValue = Record<string, unknown> | readonly unknown[] | number;

interface StoredSetting {
  readonly code: string;
  readonly value: SettingValue;
}

const isReminderDays = (value: unknown): value is ReminderDays => {
  if (typeof value !== 'object' || value === null) return false;
  return REMINDER_DAY_KEYS.every((key) => {
    const one = (value as Record<string, unknown>)[key];
    return Number.isInteger(one) && Number(one) >= 0 && Number(one) <= 99;
  });
};

const isPrecisionValue = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 6;

function companyInfoOf(value: unknown): CompanyInfo {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ...EMPTY_COMPANY_INFO };
  }
  const raw = value as Record<string, unknown>;
  const result = { ...EMPTY_COMPANY_INFO };
  for (const key of COMPANY_INFO_KEYS) {
    const one = raw[key];
    if (typeof one === 'string') result[key] = one;
  }
  return result;
}

const isDocType = (value: string): value is NotificationDocType =>
  (NOTIFICATION_DOC_TYPES as readonly string[]).includes(value);
const isTrigger = (value: string): value is NotificationTrigger =>
  (NOTIFICATION_TRIGGERS as readonly string[]).includes(value);

export class DatabaseAppSettingsService implements AppSettingsService {
  public constructor(private readonly database: DatabaseManager) {}

  private async read(code: string): Promise<SettingValue | undefined> {
    const rows = await this.database
      .repository<StoredSetting>('appSettings')
      .findMany({ filter: { code } });
    return rows[0]?.value;
  }

  private async write(code: string, value: SettingValue, updatedById?: string): Promise<void> {
    const repo = this.database.repository<StoredSetting>('appSettings');
    const now = new Date().toISOString();
    const values = {
      value,
      updatedById: updatedById ?? null,
      updatedAt: now,
    };
    const existing = await repo.findOne({ filter: { code } });
    if (existing === undefined) {
      await repo.createOne({ values: { code, ...values } });
    } else {
      await repo.updateOne({ filter: { code }, values });
    }
  }

  public async reminderDays(): Promise<ReminderDays> {
    const value = await this.read(REMINDER_DAYS_CODE);
    return isReminderDays(value) ? value : { ...DEFAULT_REMINDER_DAYS };
  }

  public async setReminderDays(
    value: ReminderDays,
    updatedById?: string,
  ): Promise<ReminderDays> {
    const next = { ...value };
    await this.write(REMINDER_DAYS_CODE, next, updatedById);
    return next;
  }

  public async precision(): Promise<Precision> {
    const [qty, price] = await Promise.all([
      this.read(PRECISION_QTY_CODE),
      this.read(PRECISION_PRICE_CODE),
    ]);
    return {
      qty: isPrecisionValue(qty) ? qty : DEFAULT_PRECISION.qty,
      price: isPrecisionValue(price) ? price : DEFAULT_PRECISION.price,
    };
  }

  public async setPrecision(
    patch: Partial<Precision>,
    updatedById?: string,
  ): Promise<Precision> {
    const current = await this.precision();
    const next = { ...current };
    for (const key of PRECISION_KEYS) {
      const value = patch[key];
      if (value === undefined) continue;
      if (!isPrecisionValue(value))
        throw new PrecisionError('precision-invalid', `Precision ${key} must be an integer from 0 to 6.`);
      // 「调高后不可降低」：R-072 选甲，已有单据不改；降低会让高位数录入的单据显示时丢精度。
      if (value < current[key])
        throw new PrecisionError(
          'precision-cannot-decrease',
          `Precision ${key} cannot be decreased from ${current[key]} to ${value}.`,
        );
      next[key] = value;
    }
    for (const key of PRECISION_KEYS) {
      if (patch[key] !== undefined)
        await this.write(PRECISION_CODES[key], next[key], updatedById);
    }
    return next;
  }

  public async defaultTemplates(): Promise<DefaultTemplates> {
    const value = await this.read(DOC_PRINT_DEFAULTS_CODE);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const result: Record<string, string> = {};
    for (const [docType, code] of Object.entries(value as Record<string, unknown>)) {
      if (typeof code === 'string' && code !== '') result[docType] = code;
    }
    return result;
  }

  public async setDefaultTemplate(
    docType: string,
    templateCode: string,
    updatedById?: string,
  ): Promise<DefaultTemplates> {
    const next = { ...(await this.defaultTemplates()), [docType]: templateCode };
    await this.write(DOC_PRINT_DEFAULTS_CODE, next, updatedById);
    return next;
  }

  public async companyInfo(): Promise<CompanyInfo> {
    return companyInfoOf(await this.read(COMPANY_INFO_CODE));
  }

  public async setCompanyInfo(
    patch: Partial<CompanyInfo>,
    updatedById?: string,
  ): Promise<CompanyInfo> {
    const current = await this.companyInfo();
    const next = { ...current };
    for (const key of COMPANY_INFO_KEYS) {
      const value = patch[key];
      if (value !== undefined) next[key] = value;
    }
    await this.write(COMPANY_INFO_CODE, next, updatedById);
    return next;
  }

  public async rules(): Promise<readonly NotificationRule[]> {
    const value = await this.read(NOTIFICATION_RULES_CODE);
    if (!Array.isArray(value)) return [];
    return value.flatMap((one): readonly NotificationRule[] => {
      if (typeof one !== 'object' || one === null) return [];
      const raw = one as Record<string, unknown>;
      if (
        typeof raw.id !== 'string' ||
        !isDocType(String(raw.docType)) ||
        !isTrigger(String(raw.trigger))
      ) {
        return [];
      }
      // 存量规则只有 notifier:'approver'（旧口径）；读的时候补成 recipient，不要求先迁移。
      const recipient = isNotificationRecipient(raw.recipient)
        ? raw.recipient
        : DEFAULT_NOTIFICATION_RECIPIENT;
      return [{
        id: raw.id,
        docType: raw.docType as NotificationDocType,
        trigger: raw.trigger as NotificationTrigger,
        recipient,
        active: raw.active === true,
      }];
    });
  }

  public async createRule(
    input: {
      readonly docType: NotificationDocType;
      readonly trigger: NotificationTrigger;
      readonly recipient?: NotificationRecipient;
    },
    actorId: string,
  ): Promise<NotificationRule> {
    if (!isDocType(input.docType)) throw new AppSettingsRuleError('doc-type-invalid', 'Unknown document type.');
    if (!isTrigger(input.trigger)) throw new AppSettingsRuleError('trigger-invalid', 'Unknown trigger.');
    const recipient = input.recipient ?? DEFAULT_NOTIFICATION_RECIPIENT;
    if (!isNotificationRecipient(recipient))
      throw new AppSettingsRuleError('recipient-invalid', 'Unknown notification recipient.');
    const rule: NotificationRule = {
      id: randomUUID(),
      docType: input.docType,
      trigger: input.trigger,
      recipient,
      active: true,
    };
    await this.write(NOTIFICATION_RULES_CODE, [...(await this.rules()), rule], actorId);
    return rule;
  }

  public async updateRule(
    id: string,
    patch: {
      readonly active?: boolean;
      readonly recipient?: NotificationRecipient;
    },
  ): Promise<NotificationRule> {
    if (patch.active === undefined && patch.recipient === undefined)
      throw new AppSettingsRuleError('empty-patch', 'Nothing to update.');
    if (patch.recipient !== undefined && !isNotificationRecipient(patch.recipient))
      throw new AppSettingsRuleError('recipient-invalid', 'Unknown notification recipient.');
    const rules = await this.rules();
    const index = rules.findIndex((one) => one.id === id);
    if (index < 0) throw new AppSettingsRuleError('rule-not-found', id);
    const next = rules.map((one, at) =>
      at === index
        ? {
            ...one,
            ...(patch.active === undefined ? {} : { active: patch.active }),
            ...(patch.recipient === undefined ? {} : { recipient: patch.recipient }),
          }
        : one,
    );
    await this.write(NOTIFICATION_RULES_CODE, next);
    return next[index];
  }

  public async matchingRules(
    docType: string,
    trigger: string,
  ): Promise<readonly NotificationRule[]> {
    return (await this.rules()).filter(
      (one) => one.active && one.docType === docType && one.trigger === trigger,
    );
  }
}

export const appSettingsToken: ServiceToken<AppSettingsService> =
  createServiceToken<AppSettingsService>('app/app-settings');

export default class AppSettingsProvider extends ServiceProvider<AppPluginApplication> {
  public readonly name = 'app.app-settings';

  public override register(): void {
    this.app.container.singleton(appSettingsToken, (container) => {
      const database = container.resolve(databaseManagerToken);
      return new DatabaseAppSettingsService(database);
    });
  }
}
