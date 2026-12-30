import type { DatabaseConnection, DatabaseManager } from '@nocobase/db';
import type { I18nRuntime, Translator } from '@nocobase/i18n';
import {
  describeNotificationTemplateChannel,
  type NotificationConfigInput,
  type NotificationService,
  type NotificationTemplateDefinition,
  type NotificationTemplateRegistry,
} from '@nocobase/app-plugin-notification/server';
import { createServiceToken, type ServiceToken } from '@nocobase/service-provider';

import type { AppAuthorization } from '@nocobase/app-plugin-authorization';

import { activeIdsOf } from './active-users.js';
import {
  encodeNotificationText,
  localizedApprovalParams,
  renderNotificationText,
} from '../shared/notification-i18n.js';
import type { PeopleQueryService } from './providers/departments.js';
import type { NotificationRecipient } from './providers/app-settings.js';

/**
 * R-017 M4：四个固定时点加超时提醒的通知。
 *
 * 模板在代码里注册（设计不建模板表），文案走 app-local 词条。内容只有单据标识、
 * 流程名与申请人姓名，不带邮箱、手机号、单据正文或金额。
 * 发送只在 lifecycle 转移提交之后的效果里，或定时扫描里；业务事务回滚不会留下通知。
 * 幂等键跟着「业务事实 + 版本」走，同一事实重放不重发；进程内投递失败不影响主流程。
 */
export const APPROVAL_NOTIFICATION_CHANNEL = 'inbox';
export const APPROVAL_NOTIFICATION_SOURCE = 'approval';
export const APPROVAL_NOTIFICATION_NAMESPACE = 'app-local';

export type ApprovalNotificationKind =
  | 'submit'
  | 'approve'
  | 'reject'
  | 'sendBack'
  | 'reminder';

export const APPROVAL_NOTIFICATION_KINDS: readonly ApprovalNotificationKind[] = [
  'submit',
  'approve',
  'reject',
  'sendBack',
  'reminder',
];

export interface ApprovalNotificationEvent {
  readonly kind: ApprovalNotificationKind;
  readonly approvalId: string;
  readonly workflowKey: string;
  readonly applicantId: string;
  /** 幂等键里的版本号：同一张单同一类事件同一版本只发一次。 */
  readonly version: number;
  /** 任务级提醒指定唯一任务；流程级与四个时点由服务端解析收件人。 */
  readonly taskId?: string;
  /** 业务单据定位：用来按 #524 的窄映射补单号（不认识的类型不读业务明细）。 */
  readonly collectionName?: string;
  readonly dataKey?: string;
}

/** 幂等键：任务级提醒按任务标识，其余按单据与版本。 */
export function idempotencyKeyOf(event: ApprovalNotificationEvent): string {
  const target = event.taskId ?? `${event.approvalId}:${event.version}`;
  return `${APPROVAL_NOTIFICATION_SOURCE}:${event.kind}:${target}`;
}

/** 渲染参数：只带收件箱需要的标量，不含邮箱、金额与单据正文。 */
export interface ApprovalNotificationParams {
  readonly approvalId: string;
  readonly workflowKey: string;
  readonly applicantName: string;
  readonly docNo?: string | null;
  readonly docType?: string | null;
  /** 没有单号时的短编号：来自审批单标识的前八位，按 #524 已有的回落口径。 */
  readonly shortId?: string;
}

/**
 * 发送端只落「模板键 + 参数」，渲染时由收件箱按界面语言翻译。
 * 同时留一份默认语言的渲染文本，供词条缺失时兜底；模板预览也经这里，保证同源。
 */
export function renderApprovalNotification(
  t: Translator,
  kind: ApprovalNotificationKind,
  params: ApprovalNotificationParams,
): { title: string; body: string } {
  const stored: Record<string, string> = {
    approvalId: params.approvalId,
    workflowKey: params.workflowKey,
    applicantName: params.applicantName,
  };
  if (params.docNo) stored.docNo = params.docNo;
  if (params.docType) stored.docType = params.docType;
  if (params.shortId) stored.shortId = params.shortId;
  const titleKey = `approvalNotifications.${kind}.title`;
  const bodyKey = `approvalNotifications.${kind}.body`;
  return {
    title: encodeNotificationText({
      key: titleKey,
      params: stored,
      text: t(titleKey, localizedApprovalParams(t, stored)),
    }),
    body: encodeNotificationText({
      key: bodyKey,
      params: stored,
      text: t(bodyKey, localizedApprovalParams(t, stored)),
    }),
  };
}

/** 模板预览只看渲染出来的字，不把信封暴露给管理员。 */
function previewApprovalNotification(
  t: Translator,
  kind: ApprovalNotificationKind,
  params: ApprovalNotificationParams,
): { title: string; body: string } {
  const content = renderApprovalNotification(t, kind, params);
  return {
    title: renderNotificationText(t, content.title),
    body: renderNotificationText(t, content.body),
  };
}

/** #524 窄映射的同款：按业务集合只取 docNo（请款/报销再取 docType），不碰其它字段。 */
async function docInfoOf(
  database: DatabaseManager,
  collectionName?: string,
  dataKey?: string,
): Promise<{ docNo?: string | null; docType?: string | null }> {
  if (!collectionName || !dataKey) return {};
  if (collectionName === 'financeRequestDocs') {
    const rows = await database
      .repository<{ id: string; docNo: string | null; docType: string | null }>(
        collectionName,
      )
      .findMany({ filter: (filter) => filter.string('id').eq(dataKey) });
    const row = rows[0];
    return { docNo: row?.docNo ?? null, docType: row?.docType ?? null };
  }
  if (
    collectionName === 'purchaseRequests' ||
    collectionName === 'documentCorrections' ||
    collectionName === 'stockDocs'
  ) {
    const rows = await database
      .repository<{ id: string; docNo: string | null }>(collectionName)
      .findMany({ filter: (filter) => filter.string('id').eq(dataKey) });
    return { docNo: rows[0]?.docNo ?? null };
  }
  return {};
}

function adminText(key: string, defaultValue: string) {
  return {
    ns: APPROVAL_NOTIFICATION_NAMESPACE,
    key: `approvalNotifications.${key}`,
    defaultValue,
  };
}

const NAMES: Record<ApprovalNotificationKind, string> = {
  submit: '提交待审',
  approve: '审批通过',
  reject: '审批拒绝',
  sendBack: '审批退回',
  reminder: '超时提醒',
};

const RECIPIENTS: Record<ApprovalNotificationKind, string> = {
  submit: '当前轮次待处理的审批人',
  approve: '申请人',
  reject: '申请人',
  sendBack: '申请人',
  reminder: '过期任务的审批人',
};

export function approvalNotificationTemplates(
  i18n: I18nRuntime,
  config: NotificationConfigInput | undefined,
): readonly NotificationTemplateDefinition[] {
  return APPROVAL_NOTIFICATION_KINDS.map((kind) => ({
    id: `approval.${kind}`,
    contributor: 'app-local',
    contributorLabel: adminText('contributor', '审批'),
    category: adminText('category', '审批'),
    name: adminText(`${kind}.name`, NAMES[kind]),
    trigger: adminText(`${kind}.trigger`, `${NAMES[kind]}之后。`),
    recipients: adminText(`${kind}.recipients`, RECIPIENTS[kind]),
    businessRule: adminText(
      'businessRule',
      '只在转移提交之后或定时扫描里发一次；同一幂等键重放不重发。',
    ),
    locales: ['zh-CN', 'en-US'],
    languagePolicy: adminText('languagePolicy', '按应用默认语言发送一条。'),
    variables: [
      { name: 'approvalId', description: adminText('variables.approvalId', '审批单标识') },
      { name: 'workflowKey', description: adminText('variables.workflowKey', '流程名') },
      { name: 'applicantName', description: adminText('variables.applicantName', '申请人姓名') },
    ],
    channels: () => [
      describeNotificationTemplateChannel(config, APPROVAL_NOTIFICATION_CHANNEL, {
        label: adminText('channel', '站内收件箱'),
      }),
    ],
    render: async (locale, example) => {
      await i18n.ensureLocaleLoaded(locale);
      const t = i18n.getFixedT(APPROVAL_NOTIFICATION_NAMESPACE, locale);
      return previewApprovalNotification(t, kind, {
        approvalId: example === 'definition' ? '{{approvalId}}' : 'APPROVAL-0001',
        workflowKey: example === 'definition' ? '{{workflowKey}}' : 'leave',
        applicantName: example === 'definition' ? '{{applicantName}}' : '申请人',
        docNo: example === 'definition' ? undefined : 'LEAVE-0001',
      });
    },
  }));
}

export function registerApprovalNotificationTemplates(
  registry: NotificationTemplateRegistry,
  i18n: I18nRuntime,
  config: NotificationConfigInput | undefined,
): () => void {
  const undos = approvalNotificationTemplates(i18n, config).map((definition) =>
    registry.register(definition),
  );
  return () => {
    for (const undo of undos) undo();
  };
}

export interface ApprovalNotifier {
  notify(event: ApprovalNotificationEvent): Promise<boolean>;
}

/** RS-SET-025：通知规则页配置的规则来源。实现在 appSettings 服务里，这里只依赖匹配结果。 */
export interface ApprovalRuleReader {
  matchingRules(
    docType: string,
    trigger: string,
  ): Promise<readonly {
    readonly id: string;
    readonly recipient: NotificationRecipient;
  }[]>;
}

export interface ApprovalNotifierOptions {
  readonly notifications: NotificationService;
  readonly i18n: I18nRuntime;
  readonly connection: DatabaseConnection;
  readonly database: DatabaseManager;
  readonly people: PeopleQueryService;
  /** 指定角色时按权限集指派解析收件人；没有它时角色规则不发，不影响审批人规则。 */
  readonly authorization?: Pick<AppAuthorization, 'permissionSets'>;
  readonly ruleReader?: ApprovalRuleReader;
}

/** 业务通知规则的最小触发集合，与设置页的选项一一对应。 */
const RULE_TRIGGERS: readonly string[] = ['submit', 'approve', 'reject'];

/** 审批人：该审批单所有轮次的指派人，不只待处理的那一批。 */
async function approverIdsOf(
  connection: DatabaseConnection,
  approvalId: string,
): Promise<readonly string[]> {
  const rounds = await connection
    .query.selectFrom('approvalRounds')
    .select(['id'])
    .where('approvalId', '=', approvalId)
    .execute();
  if (rounds.length === 0) return [];
  const records = await connection
    .query.selectFrom('approvalRecords')
    .select(['assigneeId'])
    .where('roundId', 'in', rounds.map((round) => String(round.id)))
    .execute();
  return [
    ...new Set(
      records
        .map((row) => row.assigneeId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
}

/**
 * RS-SET-025：按规则的收件人口径取账号。审批人沿用审批单的指派人；
 * 角色取权限集指派里的用户账号；指定人取那一个账号。后两者都过滤停用与删除账号。
 */
async function ruleRecipientIds(
  connection: DatabaseConnection,
  authorization: Pick<AppAuthorization, 'permissionSets'> | undefined,
  recipient: NotificationRecipient,
  approvalId: string,
): Promise<readonly string[]> {
  if (recipient.type === 'approver') {
    return await approverIdsOf(connection, approvalId);
  }
  const wanted =
    recipient.type === 'user'
      ? [recipient.userId]
      : authorization === undefined
        ? []
        : (await authorization.permissionSets.listAssignments(recipient.key))
            .filter((assignment) => assignment.subject.type === 'user')
            .map((assignment) => assignment.subject.id);
  if (wanted.length === 0) return [];
  const active = await activeIdsOf(connection, wanted);
  return [...new Set(wanted)].filter((id) => active.has(id));
}

/** 待处理任务的审批人；任务级提醒只看指定任务，且必须是待处理。 */
async function recipientsOf(
  connection: DatabaseConnection,
  event: ApprovalNotificationEvent,
): Promise<readonly string[]> {
  if (event.kind !== 'submit' && event.kind !== 'reminder') {
    return [event.applicantId];
  }
  if (event.taskId !== undefined) {
    const task = await connection
      .query.selectFrom('approvalRecords')
      .select(['assigneeId', 'status'])
      .where('id', '=', event.taskId)
      .executeTakeFirst();
    return task?.status === 'pending' && typeof task.assigneeId === 'string'
      ? [task.assigneeId]
      : [];
  }
  const rounds = await connection
    .query.selectFrom('approvalRounds')
    .select(['id'])
    .where('approvalId', '=', event.approvalId)
    .execute();
  if (rounds.length === 0) return [];
  const records = await connection
    .query.selectFrom('approvalRecords')
    .select(['assigneeId'])
    .where('roundId', 'in', rounds.map((round) => String(round.id)))
    .where('status', '=', 'pending')
    .execute();
  return [
    ...new Set(
      records
        .map((row) => row.assigneeId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
}

export function createApprovalNotifier({
  notifications,
  i18n,
  connection,
  database,
  people,
  authorization,
  ruleReader,
}: ApprovalNotifierOptions): ApprovalNotifier {
  return {
    async notify(event) {
      const locale = i18n.getDefaultLocale();
      await i18n.ensureLocaleLoaded(locale);
      const t = i18n.getFixedT(APPROVAL_NOTIFICATION_NAMESPACE, locale);
      const named = await people.byIds([event.applicantId]);
      const applicantName = named[0]?.name ?? '';
      const doc = await docInfoOf(
        database,
        event.collectionName,
        event.dataKey,
      );
      const content = renderApprovalNotification(t, event.kind, {
        approvalId: event.approvalId,
        workflowKey: event.workflowKey,
        applicantName,
        docNo: doc.docNo,
        docType: doc.docType,
        shortId: doc.docNo ? undefined : event.approvalId.slice(0, 8),
      });

      // RS-SET-025：规则命中时额外发一条给审批人；规则读失败不影响原有审批通知。
      // 幂等键带上规则 id，和固定时点的通知不是同一条；触发集合只有提交/通过/驳回。
      if (
        ruleReader !== undefined &&
        event.collectionName !== undefined &&
        RULE_TRIGGERS.includes(event.kind)
      ) {
        try {
          const matched = await ruleReader.matchingRules(
            event.collectionName,
            event.kind,
          );
          if (matched.length > 0) {
            for (const rule of matched) {
              // RS-SET-025：收件人按规则选的对象取；不选（或用旧规则）就是审批人。
              const to = await ruleRecipientIds(
                connection,
                authorization,
                rule.recipient,
                event.approvalId,
              );
              if (to.length === 0) continue;
              await notifications.send({
                idempotencyKey: `notification-rule:${rule.id}:${event.approvalId}:${event.version}:${event.kind}`,
                source: { type: 'notification-rule', referenceId: rule.id },
                messages: {
                  [APPROVAL_NOTIFICATION_CHANNEL]: {
                    to: to as [string, ...string[]],
                    title: content.title,
                    body: content.body,
                    target: { type: 'route', path: '/approvals' },
                  },
                },
              });
            }
          }
        } catch {
          // 规则读或发送失败都不阻断主流程；原有通知照发。
        }
      }

      const to = await recipientsOf(connection, event);
      if (to.length === 0) return false;
      const result = await notifications.send({
        idempotencyKey: idempotencyKeyOf(event),
        source: { type: APPROVAL_NOTIFICATION_SOURCE, referenceId: event.approvalId },
        messages: {
          [APPROVAL_NOTIFICATION_CHANNEL]: {
            to: to as [string, ...string[]],
            title: content.title,
            body: content.body,
            target: { type: 'route', path: '/approvals' },
          },
        },
      });
      return result.deduplicated === false;
    },
  };
}

export const approvalNotifierToken: ServiceToken<ApprovalNotifier> =
  createServiceToken<ApprovalNotifier>('app/approval-notifier');
