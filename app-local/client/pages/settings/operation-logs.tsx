import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useCallback, useMemo, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';

import { OperationLogList } from '#components/erp/operation-log-panel';
import { usePersonOptions } from '#components/erp/options';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Button } from '#components/ui/button';
import { DateField } from '#components/erp/date-field';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { useTableUrlState } from '#hooks/use-table-url-state';

const ALL = 'all';
/**
 * 操作记录全局查询的两个筛选选项：镜像服务端的 OPERATION_LOG_DOC_TYPES
 * 与写端点登记表里已接入的动作码。服务端没有选项端点，本片也不新增端点，
 * 所以在页面里留一份去重后的码清单；显示文字走 operationLog.docTypes / actions 词条。
 */
const DOC_TYPE_CODES = [
  'purchaseOrders',
  'salesOrders',
  'purchaseRequests',
  'items',
  'inspectionOrders',
  'expenses',
  'invoiceReceipts',
  'incomeRecords',
  'saleInvoiceRecords',
  'receivableRecons',
  'payableRecons',
  'financeRequests',
  'stockDocs',
  'stocktakings',
  'transfers',
  'purchaseReturns',
  'salesReturns',
  'productionIssues',
  'materialReturns',
  'quotations',
  'orderReviews',
  'internalProductionOrders',
] as const;

const ACTION_CODES = [
  'abort',
  'accept',
  'add_address',
  'add_contact',
  'add_sign',
  'approve',
  'archive',
  'askOwner',
  'assignPermissionSet',
  'batchApply',
  'batchDecideAuthorization',
  'cancel',
  'cancelAck',
  'checkConnection',
  'checkModel',
  'claim',
  'clear',
  'close',
  'commit',
  'complete',
  'confirm',
  'connect',
  'convert',
  'countRecords',
  'create',
  'createApiKey',
  'createApiKeyAccount',
  'createDefaultAccess',
  'createPermissionSet',
  'createRestrictionRule',
  'createSharingRule',
  'decideAuthorization',
  'delegate',
  'delete',
  'deleteApiKey',
  'deleteDefaultAccess',
  'deletePermissionSet',
  'deletePermissionSetAssignment',
  'deleteRestrictionRule',
  'deleteSharingRule',
  'disable',
  'discoverModels',
  'downloadTokens',
  'dry_run',
  'enable',
  'ensureScan',
  'export',
  'fail',
  'favorite',
  'finalize',
  'finish',
  'generate',
  'heartbeat',
  'import',
  'issue',
  'lease',
  'lookup',
  'markAllRead',
  'markRead',
  'markSeen',
  'markUnread',
  'modifyLabels',
  'move',
  'online',
  'parse',
  'post',
  'preview',
  'printMark',
  'redeem',
  'refresh',
  'register',
  'reject',
  'remove_address',
  'remove_contact',
  'reopen',
  'reorder',
  'reparse',
  'replace',
  'replaceApiKeyRoles',
  'replaceFile',
  'resend',
  'reset',
  'resetPassword',
  'resolveAuthorizationSubjects',
  'resolveDefaultAccessSubjects',
  'resolveDraftConflict',
  'resolvePermissionSetSubjects',
  'resolveRestrictionRuleSubjects',
  'resolveSharingRuleSubjects',
  'restore',
  'retry',
  'retryContent',
  'return',
  'reveal',
  'revoke',
  'revokeSessions',
  'rotateApiKey',
  'run',
  'runAsMe',
  'saveDraft',
  'send',
  'sendBulk',
  'set_lines',
  'start',
  'stop',
  'submit',
  'switchAgent',
  'switchRunner',
  'sync',
  'unfavorite',
  'update',
  'updateDefaultAccess',
  'updatePermissionSet',
  'updateRestrictionRule',
  'updateSharingRule',
  'update_address',
  'update_contact',
  'upload',
  'verify',
  'void',
  'withdraw',
] as const;

const SELECT_CONTENT_CLASS =
  'w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal';

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;

/**
 * R-079 全局查询页：只有 `operationLogs.query` 的人进得来，筛人、时间、单据类型、动作。
 * 操作人下拉走收窄的 `person-options`，只列账号标识与姓名，不拉整份用户名单，
 * 也不显示邮箱、部门等人员信息。结果与单据详情共用同一份 OperationLog 表。
 */
export default function OperationLogsPage(): ReactElement {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const optionsView = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  // 窄读端点只回标识、姓名与部门标识/名称；这里只画标识与姓名两列。
  const people = usePersonOptions(optionsView.can);
  const table = useTableUrlState({
    sortColumns: [],
    defaultPageSize: 20,
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    rowCount: undefined,
  });

  const actorId = params.get('actorId') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const docType = params.get('docType') ?? '';
  const action = params.get('action') ?? '';
  const applied = [actorId, from, to, docType, action].filter(Boolean).length;

  const setFilter = useCallback(
    (key: string, value: string) => {
      setParams(
        (old) => {
          const next = new URLSearchParams(old);
          if (value === '' || value === ALL) next.delete(key);
          else next.set(key, value);
          next.delete('page');
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  const clearFilters = useCallback(() => {
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const key of ['actorId', 'from', 'to', 'docType', 'action'])
          next.delete(key);
        next.delete('page');
        return next;
      },
      { replace: true },
    );
  }, [setParams]);

  const actorChoices = useMemo(
    () =>
      (people.items ?? []).map((person) => ({
        value: person.userId,
        label: `${person.userId} ${person.name}`,
      })),
    [people.items],
  );
  const docTypeChoices = useMemo(
    () =>
      DOC_TYPE_CODES.map((code) => ({
        value: code,
        label: t(`operationLog.docTypes.${code}`),
      })),
    [t],
  );
  const actionChoices = useMemo(
    () =>
      ACTION_CODES.map((code) => ({
        value: code,
        label: t(`operationLog.actions.${code}`, { defaultValue: code }),
      })),
    [t],
  );

  const path = useMemo(() => {
    const query = new URLSearchParams();
    if (actorId) query.set('actorId', actorId);
    if (from) query.set('from', from);
    if (to) query.set('to', to);
    if (docType) query.set('docType', docType);
    if (action) query.set('action', action);
    query.set('page', String(table.paginationState.pageIndex + 1));
    query.set('pageSize', String(table.paginationState.pageSize));
    return `operation-logs/query?${query.toString()}`;
  }, [
    actorId,
    from,
    to,
    docType,
    action,
    table.paginationState.pageIndex,
    table.paginationState.pageSize,
  ]);

  return (
    <PageContainer>
      <PageHeader
        title={t('navigation.operationLogs')}
        description={t('operationLog.description')}
      />
      <div className='flex flex-col gap-4'>
        <div className='flex flex-wrap items-end gap-4'>
          <div className='flex min-w-48 flex-1 flex-col gap-2'>
            <Label htmlFor='operation-log-actor'>
              {t('operationLog.fields.actor')}
            </Label>
            <Select
              value={actorId || ALL}
              onValueChange={(value) => setFilter('actorId', value ?? '')}
            >
              <SelectTrigger
                id='operation-log-actor'
                className='w-full'
                aria-label={t('operationLog.fields.actor')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem value={ALL}>
                  {t('operationLog.allActors')}
                </SelectItem>
                {actorChoices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='flex min-w-40 flex-1 flex-col gap-2'>
            <Label htmlFor='operation-log-doc-type'>
              {t('operationLog.fields.docType')}
            </Label>
            <Select
              items={[{ value: ALL, label: t('operationLog.allDocTypes') }, ...docTypeChoices]}
              value={docType || ALL}
              onValueChange={(value) => setFilter('docType', value ?? '')}
            >
              <SelectTrigger
                id='operation-log-doc-type'
                className='w-full'
                aria-label={t('operationLog.fields.docType')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem value={ALL}>
                  {t('operationLog.allDocTypes')}
                </SelectItem>
                {docTypeChoices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='flex min-w-40 flex-1 flex-col gap-2'>
            <Label htmlFor='operation-log-action'>
              {t('operationLog.fields.action')}
            </Label>
            <Select
              items={[{ value: ALL, label: t('operationLog.allActions') }, ...actionChoices]}
              value={action || ALL}
              onValueChange={(value) => setFilter('action', value ?? '')}
            >
              <SelectTrigger
                id='operation-log-action'
                className='w-full'
                aria-label={t('operationLog.fields.action')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem value={ALL}>
                  {t('operationLog.allActions')}
                </SelectItem>
                {actionChoices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='flex min-w-40 flex-1 flex-col gap-2'>
            <Label htmlFor='operation-log-from'>
              {t('operationLog.fields.from')}
            </Label>
            <DateField
              id='operation-log-from'
              value={from}
              onChange={(value) => setFilter('from', value)}
            />
          </div>
          <div className='flex min-w-40 flex-1 flex-col gap-2'>
            <Label htmlFor='operation-log-to'>
              {t('operationLog.fields.to')}
            </Label>
            <DateField
              id='operation-log-to'
              value={to}
              onChange={(value) => setFilter('to', value)}
            />
          </div>
          {applied > 0 ? (
            <Button variant='ghost' onClick={clearFilters}>
              {t('operationLog.clearFilters')}
            </Button>
          ) : null}
        </div>
        <OperationLogList
          path={path}
          paginationState={table.paginationState}
          onPaginationChange={table.onPaginationChange}
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          showDocType
          showActorId
          filtered={applied > 0}
          onClearFilters={clearFilters}
        />
      </div>
    </PageContainer>
  );
}
