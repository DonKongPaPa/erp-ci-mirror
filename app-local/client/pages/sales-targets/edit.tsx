import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useParams } from 'react-router';

import {
  FormDialog,
  type FormApi,
} from '#components/erp/form-dialog';
import { OverlayNote } from '#components/erp/form-route';
import { errorText } from '#components/erp/messages';
import { useListData } from '#hooks/use-list-data';
import { announceDataChange } from '#hooks/use-data-changes';

import { SalesTargetsClient, type SalesTarget, type SalesTargetPage } from './client.js';
import { TargetFields } from './form.js';
import {
  MONTHS,
  metricPrecision,
  monthKey,
  sumMonths,
  validateTargetForm,
  yearOf,
  type TargetFormValues,
  type TargetValidationCopy,
} from './model.js';
import { SALES_TARGETS_RESOURCE, SALES_TARGETS_SCOPE } from './page-id.js';

function targetCopy(t: (key: string) => string): TargetValidationCopy {
  return {
    users: t('salesTargets.errors.users'),
    year: t('salesTargets.errors.year'),
    annual: t('salesTargets.errors.annual'),
    months: t('salesTargets.errors.months'),
    month: t('salesTargets.errors.month'),
  };
}

/** 编辑一条员工-年度：按 12 个月带出，季度与全年自动求和；保存逐月 PATCH，缺月用既有 POST 补齐。 */
function EditTargetForm({
  targets,
  userId,
  year,
  metric,
}: {
  readonly targets: readonly SalesTarget[];
  readonly userId: string;
  readonly year: string;
  readonly metric: 'amount' | 'qty';
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new SalesTargetsClient(api), [api]);
  const precision = metricPrecision(metric);
  const rowsByMonth = useMemo(() => {
    const map = new Map<number, SalesTarget>();
    for (const row of targets) {
      if (row.period !== 'month') continue;
      const month = Number(row.periodKey.slice(5));
      if (Number.isInteger(month) && month >= 1 && month <= 12) {
        map.set(month, row);
      }
    }
    return map;
  }, [targets]);
  const initialValues = useMemo<TargetFormValues>(() => {
    const months = MONTHS.map((month) => {
      const row = rowsByMonth.get(month);
      const value = metric === 'qty' ? row?.targetQty : (row?.targetAmount ?? 0);
      return Number(value ?? 0).toFixed(precision);
    });
    return {
      userIds: [userId],
      metric,
      year,
      annual: sumMonths(months, precision),
      months,
    };
  }, [rowsByMonth, userId, year, metric, precision]);
  const userName = targets[0]?.user?.name ?? userId;
  return (
    <FormDialog<TargetFormValues, { readonly count: number }>
      title={t('salesTargets.form.editTitle')}
      submitLabel={t('erp.actions.save')}
      initialValues={initialValues}
      validate={(values) => validateTargetForm(values, targetCopy(t))}
      save={async (values) => {
        let count = 0;
        for (const [index, month] of MONTHS.entries()) {
          const value = Number(values.months[index] ?? '0');
          const row = rowsByMonth.get(month);
          if (row !== undefined) {
            await client.update(
              row.id,
              metric === 'amount' ? { targetAmount: value } : { targetQty: value },
            );
          } else {
            // 旧数据可能缺月；用既有 POST 补齐，保证 12 个月完整，不另造批量端点。
            await client.create({
              userId,
              period: 'month',
              periodKey: monthKey(year, month),
              targetAmount: metric === 'amount' ? value : 0,
              targetQty: metric === 'qty' ? value : 0,
            });
          }
          count += 1;
        }
        return { count };
      }}
      onSuccess={() => {
        announceDataChange({ scopes: [SALES_TARGETS_SCOPE] });
        toaster.show({
          type: 'success',
          title: t('salesTargets.toasts.saved', { year }),
        });
      }}
    >
      {(form: FormApi<TargetFormValues>) => (
        <TargetFields
          form={form}
          peopleEnabled={false}
          lockedUser={{ userId, name: userName }}
          lockedYear={year}
          lockedMetric={metric}
        />
      )}
    </FormDialog>
  );
}

/** 编辑业绩目标（`/sales-targets/:userId/:year/edit`）：盖在列表上的路由对话框。 */
export default function SalesTargetEditPage(): ReactElement {
  const { t } = useTranslation();
  const { userId = '', year = '' } = useParams();
  const update = useCan({ resource: SALES_TARGETS_RESOURCE, action: 'update' });
  const list = useListData<SalesTargetPage>(
    `sales-targets?userId=${encodeURIComponent(userId)}&page=1&pageSize=100`,
    { active: update.can && !update.isPending, scopes: [SALES_TARGETS_SCOPE] },
  );
  const targets = useMemo(
    () =>
      (list.data?.items ?? []).filter(
        (row) => row.period === 'month' && row.userId === userId && yearOf(row.periodKey) === year,
      ),
    [list.data, userId, year],
  );
  const metric = targets.some((row) => (row.targetAmount ?? 0) > 0)
    ? 'amount'
    : 'qty';
  if (update.isPending) {
    return <OverlayNote title={t('salesTargets.form.editTitle')}>{t('status.loading')}</OverlayNote>;
  }
  if (!update.can) {
    return <OverlayNote title={t('salesTargets.form.editTitle')}>{t('erp.form.noWrite')}</OverlayNote>;
  }
  if (list.error !== undefined) {
    return (
      <OverlayNote title={t('salesTargets.form.editTitle')}>
        {errorText(list.error, t)}
      </OverlayNote>
    );
  }
  if (list.loading && list.data === undefined) {
    return <OverlayNote title={t('salesTargets.form.editTitle')}>{t('status.loading')}</OverlayNote>;
  }
  if (targets.length === 0) {
    return (
      <OverlayNote title={t('salesTargets.form.editTitle')}>
        {t('salesTargets.errors.notFound')}
      </OverlayNote>
    );
  }
  return (
    <EditTargetForm
      targets={targets}
      userId={userId}
      year={year}
      metric={metric}
    />
  );
}
