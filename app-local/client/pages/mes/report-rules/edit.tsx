import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useLocation, useParams } from 'react-router';

import type { EntityPage } from '#components/erp/list-state';
import { FormDialog, FormField, FormGrid } from '#components/erp/form-dialog';
import {
  FormRoute,
  OverlayNote,
  RecordRoute,
} from '#components/erp/form-route';
import { useListData } from '#hooks/use-list-data';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { MesSettingsClient, type RuleRow } from '../client.js';
import {
  MES_ENDPOINTS,
  MES_RESOURCE,
  MES_RULE_CODES,
  MES_RULE_OPTIONS,
} from '../page-id.js';

interface RuleFormValue {
  readonly value: string;
}

/** 按 code 改值：值只能从该规则的下拉里选，提交体只有 { value }。 */
export default function MesReportRuleEditPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const { code = '' } = useParams();
  const valid = (MES_RULE_CODES as readonly string[]).includes(code);
  const client = useMemo(() => new MesSettingsClient(api), [api]);
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const pending = view.isPending || maintain.isPending;
  const state = location.state as { rule?: RuleRow } | null | undefined;
  const listed = state?.rule?.code === code ? state.rule : undefined;
  const needFetch = valid && listed === undefined && !pending && view.can;
  const fetched = useListData<EntityPage<RuleRow>>(
    `${MES_ENDPOINTS.reportRules}?pageSize=100&page=1`,
    { active: needFetch },
  );
  const rule =
    listed ??
    (needFetch
      ? [...(fetched.data?.items ?? [])].find((item) => item.code === code)
      : undefined);
  const title = t('mesSettings.reportRules.form.editTitle');

  if (!valid)
    return (
      <OverlayNote title={title}>
        {t('mesSettings.errors.invalidRule')}
      </OverlayNote>
    );

  return (
    <FormRoute title={title} pending={pending} allowed={maintain.can}>
      <RecordRoute
        title={title}
        record={{
          data: rule,
          loading: rule === undefined,
          error: needFetch ? fetched.error : undefined,
        }}
      >
        {(found) => {
          const key = found.code;
          const options = MES_RULE_OPTIONS[key];
          const items = options.map((option) => ({
            value: option.value,
            label: t(option.labelKey),
          }));
          return (
            <FormDialog<RuleFormValue, RuleRow>
              key={`${found.code}-${found.value}`}
              title={title}
              description={t('mesSettings.reportRules.form.description', {
                code: found.code,
              })}
              submitLabel={t('erp.actions.save')}
              initialValues={{ value: found.value }}
              save={(values) => client.updateRule(found.code, values.value)}
              onSuccess={() =>
                toaster.show({
                  type: 'success',
                  title: t('mesSettings.toasts.saved', { name: found.code }),
                })
              }
            >
              {(form) => (
                <FormGrid>
                  <FormField name='value' label={t('mesSettings.fields.value')}>
                    {(id) => (
                      <Select
                        items={items}
                        value={form.values.value}
                        onValueChange={(value) =>
                          form.set('value', value ?? '')
                        }
                      >
                        <SelectTrigger
                          id={id}
                          aria-label={t('mesSettings.fields.value')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {items.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </FormField>
                </FormGrid>
              )}
            </FormDialog>
          );
        }}
      </RecordRoute>
    </FormRoute>
  );
}
