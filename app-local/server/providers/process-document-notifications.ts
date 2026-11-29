import type { AppPluginApplication } from '@nocobase/app-server/plugins';
import { i18nToken } from '@nocobase/app-server/i18n';
import type { I18nRuntime, Translator } from '@nocobase/i18n';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import {
  describeNotificationTemplateChannel,
  notificationServiceToken,
  notificationTemplateRegistryToken,
  type NotificationConfigInput,
  type NotificationService,
  type NotificationTemplateDefinition,
} from '@nocobase/app-plugin-notification/server';
import { databaseManagerToken } from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';

import { activeIdsOf } from '../active-users.js';
import { peopleQueryServiceToken, type PeopleQueryService } from './departments.js';

/**
 * R-067 第一片「工艺文件」的站内通知：只做显式用户 id 收件。
 *
 * 收件人从四个权限集的指派动态解析（planning / quality_manager /
 * quality_inspector / production），去重、过滤停用与删除账号，姓名只经
 * people.byIds 取，不查整份人员名单、不带邮箱与手机（R-028）。
 * 与种子 202611280039 的 RECIPIENT_ROLES 是同一组角色键，改动要两处一起改。
 *
 * 模板按 app-local/.agents/rules/notification-templates.md 注册真实场景
 * processDocument.changed，render 用发送器同一个纯函数；只做 inbox 渠道，
 * 邮件是预案。幂等键跟变更记录 id 走，同一变更重放不重发。
 */
export const PROCESS_DOC_NOTIFICATION_CHANNEL = 'inbox';
export const PROCESS_DOC_NOTIFICATION_SOURCE = 'process-document-change';
export const PROCESS_DOC_NOTIFICATION_NAMESPACE = 'app-local';
export const PROCESS_DOC_NOTIFICATION_ROLES = [
  'planning',
  'quality_manager',
  'quality_inspector',
  'production',
] as const;

export interface ProcessDocumentRecipient {
  readonly userId: string;
  readonly name: string;
}

export interface ProcessDocumentNotificationEvent {
  readonly changeId: string;
  readonly documentName: string;
  readonly fromVersion: number | null;
  readonly toVersion: number;
  readonly reason: string;
}

export interface ProcessDocumentNotifier {
  /** 通知时刻的收件人快照：只有标识与姓名。 */
  resolveRecipients(): Promise<readonly ProcessDocumentRecipient[]>;
  /** 真发出站内信；没有在用收件人时不发，返回 0。 */
  send(
    event: ProcessDocumentNotificationEvent,
    recipients: readonly ProcessDocumentRecipient[],
  ): Promise<number>;
}

export function renderProcessDocumentNotification(
  t: Translator,
  event: ProcessDocumentNotificationEvent,
): { title: string; body: string } {
  return {
    title: t('processDocumentNotifications.changed.title', {
      documentName: event.documentName,
      toVersion: event.toVersion,
    }),
    body: t('processDocumentNotifications.changed.body', {
      documentName: event.documentName,
      fromVersion: event.fromVersion === null ? '—' : String(event.fromVersion),
      toVersion: event.toVersion,
      reason: event.reason,
    }),
  };
}

function adminText(key: string, defaultValue: string) {
  return {
    ns: PROCESS_DOC_NOTIFICATION_NAMESPACE,
    key: `processDocumentNotifications.${key}`,
    defaultValue,
  };
}

/** 只读模板目录；预览用合成值，不查业务库、不发真实通知。 */
export function processDocumentNotificationTemplates(
  i18n: I18nRuntime,
  config: NotificationConfigInput | undefined,
): readonly NotificationTemplateDefinition[] {
  const example: ProcessDocumentNotificationEvent = {
    changeId: 'CHANGE-0001',
    documentName: '装配图纸.pdf',
    fromVersion: 1,
    toVersion: 2,
    reason: '尺寸修订',
  };
  return [{
    id: 'processDocument.changed',
    contributor: 'app-local',
    contributorLabel: adminText('contributor', '工艺文件'),
    category: adminText('category', '工艺文件'),
    name: adminText('changed.name', '工艺文件变更'),
    trigger: adminText('changed.trigger', '上传工艺文件新版本之后。'),
    recipients: adminText(
      'changed.recipients',
      '计划、质量与生产权限集的在用指派人（去重）。',
    ),
    businessRule: adminText(
      'businessRule',
      '同一变更记录以幂等键去重，重放不重发；没有在用收件人时变更照写、不发通知。',
    ),
    locales: ['zh-CN', 'en-US'],
    languagePolicy: adminText('languagePolicy', '按应用默认语言发送一条。'),
    variables: [
      { name: 'documentName', description: adminText('variables.documentName', '文件名') },
      { name: 'fromVersion', description: adminText('variables.fromVersion', '原版本号') },
      { name: 'toVersion', description: adminText('variables.toVersion', '新版本号') },
      { name: 'reason', description: adminText('variables.reason', '变更原因') },
    ],
    channels: () => [
      describeNotificationTemplateChannel(config, PROCESS_DOC_NOTIFICATION_CHANNEL, {
        label: adminText('channel', '站内收件箱'),
      }),
    ],
    render: async (locale, kind) => {
      await i18n.ensureLocaleLoaded(locale);
      const t = i18n.getFixedT(PROCESS_DOC_NOTIFICATION_NAMESPACE, locale);
      const sample = kind === 'definition'
        ? {
            ...example,
            documentName: '{{documentName}}',
            fromVersion: null,
            toVersion: Number.NaN,
            reason: '{{reason}}',
          }
        : example;
      return renderProcessDocumentNotification(t, sample);
    },
  }];
}

export function registerProcessDocumentNotificationTemplates(
  registry: import('@nocobase/app-plugin-notification/server').NotificationTemplateRegistry,
  i18n: I18nRuntime,
  config: NotificationConfigInput | undefined,
): () => void {
  const undos = processDocumentNotificationTemplates(i18n, config).map((definition) =>
    registry.register(definition),
  );
  return () => {
    for (const undo of undos) undo();
  };
}

export interface ProcessDocumentNotifierServices {
  readonly authorization: Pick<
    import('@nocobase/app-plugin-authorization').AppAuthorization,
    'permissionSets'
  >;
  readonly notifications: NotificationService;
  readonly i18n: I18nRuntime;
  readonly people: PeopleQueryService;
  readonly connection: import('@nocobase/db').DatabaseConnection;
}

export function createProcessDocumentNotifier({
  authorization,
  notifications,
  i18n,
  people,
  connection,
}: ProcessDocumentNotifierServices): ProcessDocumentNotifier {
  return {
    async resolveRecipients() {
      const ids = new Set<string>();
      for (const key of PROCESS_DOC_NOTIFICATION_ROLES) {
        for (const assignment of await authorization.permissionSets.listAssignments(key)) {
          if (assignment.subject.type === 'user') ids.add(assignment.subject.id);
        }
      }
      if (ids.size === 0) return [];
      // 过滤停用与删除账号，复用工单通知同一套判定（列名由框架的查询适配器处理）。
      const active = await activeIdsOf(connection, [...ids]);
      const named = await people.byIds([...active]);
      return named.map((person) => ({
        userId: person.id,
        name: person.name ?? '',
      }));
    },
    async send(event, recipients) {
      if (recipients.length === 0) return 0;
      const locale = i18n.getDefaultLocale();
      await i18n.ensureLocaleLoaded(locale);
      const t = i18n.getFixedT(PROCESS_DOC_NOTIFICATION_NAMESPACE, locale);
      const content = renderProcessDocumentNotification(t, event);
      const result = await notifications.send({
        idempotencyKey: `${PROCESS_DOC_NOTIFICATION_SOURCE}:${event.changeId}`,
        source: {
          type: PROCESS_DOC_NOTIFICATION_SOURCE,
          referenceId: event.changeId,
        },
        messages: {
          [PROCESS_DOC_NOTIFICATION_CHANNEL]: {
            to: recipients.map((recipient) => recipient.userId) as [string, ...string[]],
            title: content.title,
            body: content.body,
            target: { type: 'route', path: '/main/items' },
          },
        },
      });
      return result.deduplicated === false ? recipients.length : 0;
    },
  };
}

export const processDocumentNotifierToken: ServiceToken<ProcessDocumentNotifier> =
  createServiceToken<ProcessDocumentNotifier>('app/process-document-notifier');

export default class ProcessDocumentNotificationsProvider extends ServiceProvider<AppPluginApplication> {
  public readonly name: string = 'app.process-document-notifications';
  private unregister?: () => void;

  public override register(): void {
    this.app.container.singleton(processDocumentNotifierToken, (container) => {
      const authorization = container.resolve(authorizationToken);
      const notifications = container.resolve(notificationServiceToken);
      const i18n = container.resolve(i18nToken);
      const people = container.resolve(peopleQueryServiceToken);
      const database = container.resolve(databaseManagerToken);
      return createProcessDocumentNotifier({
        authorization,
        notifications,
        i18n,
        people,
        connection: database.connection(),
      });
    });
  }

  public override async boot(): Promise<void> {
    const container = this.app.container;
    if (
      !container.has(notificationTemplateRegistryToken) ||
      !container.has(i18nToken)
    ) {
      return;
    }
    const registry = container.resolve(notificationTemplateRegistryToken);
    const i18n = container.resolve(i18nToken);
    this.unregister = registerProcessDocumentNotificationTemplates(
      registry,
      i18n,
      this.app.config.get<NotificationConfigInput | undefined>('notification'),
    );
  }

  public override async shutdown(): Promise<void> {
    this.unregister?.();
  }
}
