import { ApiClientError, useApiClient, useToaster } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';

import {
  FormDialog,
  type FormApi,
} from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { announceDataChange } from '#hooks/use-data-changes';

import { SalesTargetsClient } from './client.js';
import { TargetFields } from './form.js';
import {
  emptyTargetForm,
  targetCreateInputs,
  validateTargetForm,
  type TargetFormValues,
  type TargetValidationCopy,
} from './model.js';
import { SALES_TARGETS_RESOURCE, SALES_TARGETS_SCOPE } from './page-id.js';

const CURRENT_YEAR = new Date().getFullYear();

function targetCopy(t: (key: string) => string): TargetValidationCopy {
  return {
    users: t('salesTargets.errors.users'),
    year: t('salesTargets.errors.year'),
    annual: t('salesTargets.errors.annual'),
    months: t('salesTargets.errors.months'),
    month: t('salesTargets.errors.month'),
  };
}

/** 新建业绩目标（`/sales-targets/new`）：盖在列表上的路由对话框。 */
export default function SalesTargetNewPage(): ReactElement {
  const { t } = useTranslation();
  const { session } = useAuthentication();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new SalesTargetsClient(api), [api]);
  const create = useCan({ resource: SALES_TARGETS_RESOURCE, action: 'create' });
  const allScope = useCan({
    resource: SALES_TARGETS_RESOURCE,
    action: 'viewAll',
  });
  const bizOptions = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const title = t('salesTargets.form.newTitle');
  // 非 viewAll：考核人员固定为当前登录人，不再列出其他员工让人选完再吃 403。
  const lockedUserId = allScope.can ? '' : (session?.user?.id ?? '');
  const lockedUserName = session?.user?.name ?? lockedUserId;
  const initialValues = useMemo(
    () => ({
      ...emptyTargetForm(CURRENT_YEAR),
      ...(lockedUserId === '' ? {} : { userIds: [lockedUserId] }),
    }),
    [lockedUserId],
  );
  return (
    <FormRoute title={title} pending={create.isPending} allowed={create.can}>
      <FormDialog<TargetFormValues, { readonly count: number; readonly year: string }>
        key={lockedUserId === '' ? 'all' : lockedUserId}
        title={title}
        description={t('salesTargets.form.description')}
        action='create'
        submitLabel={t('erp.actions.create')}
        initialValues={initialValues}
        validate={(values) => validateTargetForm(values, targetCopy(t))}
        save={async (values) => {
          const inputs = targetCreateInputs(values);
          const conflicts = await client.findMonthConflicts(
            values.userIds,
            inputs.map((input) => input.periodKey),
          );
          if (conflicts.length > 0) {
            // 与 POST 被拒时同一个规则码；表单据此显示「该年份已有目标」。
            throw new ApiClientError('SALES_TARGET_PERIOD_DUPLICATED', {
              status: 422,
              reason: 'SALES_TARGET_PERIOD_DUPLICATED',
              method: 'POST',
              url: 'sales-targets',
            });
          }
          for (const input of inputs) await client.create(input);
          return { count: values.userIds.length, year: values.year.trim() };
        }}
        onSuccess={({ count, year }) => {
          announceDataChange({ scopes: [SALES_TARGETS_SCOPE] });
          toaster.show({
            type: 'success',
            title: t('salesTargets.toasts.created', { count, year }),
          });
        }}
      >
        {(form: FormApi<TargetFormValues>) => (
          <TargetFields
            form={form}
            peopleEnabled={allScope.can && bizOptions.can}
            {...(lockedUserId === ''
              ? {}
              : { lockedUser: { userId: lockedUserId, name: lockedUserName } })}
          />
        )}
      </FormDialog>
    </FormRoute>
  );
}
