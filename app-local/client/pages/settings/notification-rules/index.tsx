import { useApiClient, useToaster } from '@nocobase/app-client';
import type { LocalizedText } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useCallback, useEffect, useState, type ReactElement } from 'react';

import { PersonSelect } from '#components/erp/person-select';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { Card } from '#components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table';

import { useSettingsData } from '../hooks.js';

/**
 * RS-SET-025：业务通知规则。单据类型取现有审批覆盖的三类，触发条件取提交/通过/驳回；
 * 通知人三选一：审批人（默认，也是旧规则的口径）、指定角色、指定人。
 * 角色清单来自权限集，人员清单走收窄的 `/person-options`（不回邮箱与手机号）。
 * 只停用不删除。
 */
type RecipientType = 'approver' | 'role' | 'user';

interface Recipient {
  readonly type: RecipientType;
  readonly key?: string;
  readonly userId?: string;
}

interface Rule {
  readonly id: string;
  readonly docType: string;
  readonly trigger: string;
  readonly recipient: Recipient;
  readonly recipientName?: string | null;
  readonly active: boolean;
}

interface RoleRow {
  readonly key: string;
  readonly title?: LocalizedText;
}

const DOC_TYPES = ['financeRequestDocs', 'purchaseRequests', 'documentCorrections'] as const;
const TRIGGERS = ['submit', 'approve', 'reject'] as const;
const RECIPIENT_TYPES: readonly RecipientType[] = ['approver', 'role', 'user'];

export default function NotificationRulesPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [items, setItems] = useState<readonly Rule[]>([]);
  const [docType, setDocType] = useState<string>(DOC_TYPES[0]);
  const [trigger, setTrigger] = useState<string>(TRIGGERS[0]);
  const [recipientType, setRecipientType] = useState<RecipientType>('approver');
  const [roleKey, setRoleKey] = useState('');
  const [userId, setUserId] = useState('');
  const [busy, setBusy] = useState(false);
  const roles = useSettingsData<{ data: readonly RoleRow[] }>(
    'authorization/permissionSets',
    { active: true },
  );
  const roleRows = roles.data?.data ?? [];

  const load = useCallback((signal?: AbortSignal): void => {
    void api
      .request<{ items: readonly Rule[] }>({ path: 'settings/notification-rules', signal })
      .then((page) => setItems(page.items))
      .catch(() => toaster.show({ type: 'error', title: t('notificationRules.loadFailed') }));
  }, [api, t, toaster]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [api, load]);

  const roleText = (role: RoleRow): string => {
    const title = role.title;
    if (title === undefined) return role.key;
    return typeof title === 'string'
      ? title
      : t(title.key, {
          ns: title.ns,
          defaultValue: title.defaultValue ?? title.key,
        });
  };
  const roleLabel = (key: string): string => {
    const found = roleRows.find((role) => role.key === key);
    return found === undefined ? key : roleText(found);
  };
  const recipientText = (rule: Rule): string => {
    if (rule.recipient.type === 'role') {
      return t('notificationRules.recipient.roleValue', {
        name: roleLabel(rule.recipient.key ?? ''),
      });
    }
    if (rule.recipient.type === 'user') {
      return t('notificationRules.recipient.userValue', {
        name: rule.recipientName ?? rule.recipient.userId ?? '',
      });
    }
    return t('notificationRules.recipient.approver');
  };
  const recipient = (): Recipient | undefined => {
    if (recipientType === 'role') return { type: 'role', key: roleKey };
    if (recipientType === 'user') return { type: 'user', userId };
    return undefined;
  };
  const ready =
    recipientType === 'approver' ||
    (recipientType === 'role' ? roleKey !== '' : userId !== '');

  const create = async (): Promise<void> => {
    setBusy(true);
    try {
      const chosen = recipient();
      await api.request<Rule>({
        path: 'settings/notification-rules',
        method: 'POST',
        json: {
          docType,
          trigger,
          ...(chosen === undefined ? {} : { recipient: chosen }),
        },
      });
      load();
      toaster.show({ type: 'success', title: t('notificationRules.created') });
    } catch {
      toaster.show({ type: 'error', title: t('notificationRules.saveFailed') });
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (rule: Rule): Promise<void> => {
    setBusy(true);
    try {
      await api.request<Rule>({
        path: `settings/notification-rules/${rule.id}`,
        method: 'PATCH',
        json: { active: !rule.active },
      });
      load();
    } catch {
      toaster.show({ type: 'error', title: t('notificationRules.saveFailed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader
        title={t('notificationRules.title')}
        description={t('notificationRules.description')}
      />
      <Card className='flex flex-col gap-4 p-6'>
        <div className='flex flex-wrap items-end gap-2'>
          <label className='flex flex-col gap-1 text-sm'>
            <span>{t('notificationRules.docTypeLabel')}</span>
            <Select value={docType} onValueChange={(value) => setDocType(value ?? DOC_TYPES[0])}>
              <SelectTrigger aria-label={t('notificationRules.docTypeLabel')} className='w-56'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DOC_TYPES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`notificationRules.docType.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            <span>{t('notificationRules.triggerLabel')}</span>
            <Select value={trigger} onValueChange={(value) => setTrigger(value ?? TRIGGERS[0])}>
              <SelectTrigger aria-label={t('notificationRules.triggerLabel')} className='w-40'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRIGGERS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`notificationRules.trigger.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            <span>{t('notificationRules.recipientLabel')}</span>
            <Select
              value={recipientType}
              onValueChange={(value) => {
                setRecipientType((value as RecipientType | undefined) ?? 'approver');
                setRoleKey('');
                setUserId('');
              }}
            >
              <SelectTrigger aria-label={t('notificationRules.recipientLabel')} className='w-40'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RECIPIENT_TYPES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`notificationRules.recipient.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          {recipientType === 'role' ? (
            <label className='flex flex-col gap-1 text-sm'>
              <span>{t('notificationRules.roleLabel')}</span>
              <Select value={roleKey} onValueChange={(value) => setRoleKey(value ?? '')}>
                <SelectTrigger aria-label={t('notificationRules.roleLabel')} className='w-48'>
                  <SelectValue placeholder={t('notificationRules.rolePlaceholder')} />
                </SelectTrigger>
                <SelectContent>
                  {roleRows.map((role) => (
                    <SelectItem key={role.key} value={role.key}>
                      {roleText(role)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          ) : null}
          {recipientType === 'user' ? (
            <span className='flex flex-col gap-1 text-sm'>
              <span>{t('notificationRules.personLabel')}</span>
              <PersonSelect
                value={userId}
                onChange={setUserId}
                labels={{
                  ariaLabel: t('notificationRules.personLabel'),
                  placeholder: t('notificationRules.personPlaceholder'),
                  searchLabel: t('notificationRules.personSearch'),
                  emptyLabel: t('notificationRules.personEmpty'),
                  loadingLabel: t('notificationRules.personLoading'),
                  errorLabel: t('notificationRules.personLoadFailed'),
                  retryLabel: t('notificationRules.personRetry'),
                  searchPrompt: t('notificationRules.personSearch'),
                  clearLabel: t('notificationRules.personClear'),
                }}
              />
            </span>
          ) : null}
          <PendingButton
            busy={busy}
            disabled={!ready}
            action='create'
            onClick={() => void create()}
          >
            {t('notificationRules.create')}
          </PendingButton>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('notificationRules.docTypeLabel')}</TableHead>
              <TableHead>{t('notificationRules.triggerLabel')}</TableHead>
              <TableHead>{t('notificationRules.notifierLabel')}</TableHead>
              <TableHead>{t('notificationRules.status')}</TableHead>
              <TableHead>{t('notificationRules.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className='text-sm text-muted-foreground'>
                  {t('notificationRules.empty')}
                </TableCell>
              </TableRow>
            ) : (
              items.map((rule) => (
                <TableRow key={rule.id}>
                  <TableCell>{t(`notificationRules.docType.${rule.docType}`)}</TableCell>
                  <TableCell>{t(`notificationRules.trigger.${rule.trigger}`)}</TableCell>
                  <TableCell>{recipientText(rule)}</TableCell>
                  <TableCell>
                    {rule.active ? t('notificationRules.active') : t('notificationRules.inactive')}
                  </TableCell>
                  <TableCell>
                    <Button size='sm' variant='outline' disabled={busy} onClick={() => void toggle(rule)}>
                      {rule.active ? t('notificationRules.deactivate') : t('notificationRules.activate')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>
    </PageContainer>
  );
}
