import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { useParams } from 'react-router';

import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { errorText } from '#components/erp/messages';
import { RouteDialog } from '#components/route-dialog';
import { Alert, AlertDescription } from '#components/ui/alert';
import { announceDataChange } from '#hooks/use-data-changes';

import { WechatSettingsClient, type WechatGroup } from './client.js';
import { WechatGroupFormFields } from './form.js';
import {
  editFormOf,
  updateInputOf,
  validateWechatGroupForm,
  wechatGroupFieldErrors,
} from './model.js';
import { WECHAT_GROUPS_RESOURCE, WECHAT_GROUPS_SCOPE } from './page-id.js';

/** 修改客户名或备注（`/wechat-settings/:groupId/edit`）；群 id 只读。 */
export default function WechatSettingsEditPage(): ReactElement {
  const { groupId = '' } = useParams();
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new WechatSettingsClient(api), [api]);
  const manage = useCan({ resource: WECHAT_GROUPS_RESOURCE, action: 'manage' });
  const title = t('wechatSettings.form.editTitle');
  const [record, setRecord] = useState<{
    readonly data?: WechatGroup;
    readonly error?: unknown;
    readonly missing?: boolean;
    readonly loading: boolean;
  }>({ loading: true });

  useEffect(() => {
    if (!manage.can || manage.isPending) return;
    let active = true;
    client.list().then(
      (rows) => {
        if (!active) return;
        const found = rows.find((row) => row.id === groupId);
        setRecord(
          found === undefined
            ? { missing: true, loading: false }
            : { data: found, loading: false },
        );
      },
      (error: unknown) => {
        if (!active) return;
        setRecord({ error, loading: false });
      },
    );
    return () => {
      active = false;
    };
  }, [client, groupId, manage.can, manage.isPending]);

  return (
    <FormRoute title={title} pending={manage.isPending} allowed={manage.can}>
      {record.loading ? (
        <RouteDialog title={title}>
          <p role='status' className='text-sm text-muted-foreground'>
            {t('status.loading')}
          </p>
        </RouteDialog>
      ) : record.error !== undefined ? (
        <RouteDialog title={title}>
          <Alert variant='destructive'>
            <AlertDescription>{errorText(record.error, t)}</AlertDescription>
          </Alert>
        </RouteDialog>
      ) : record.missing === true || record.data === undefined ? (
        <RouteDialog title={title}>
          <Alert variant='destructive'>
            <AlertDescription>
              {t('wechatSettings.errors.notFound')}
            </AlertDescription>
          </Alert>
        </RouteDialog>
      ) : (
        <WechatGroupEditDialog
          key={record.data.id}
          group={record.data}
          onSaved={(group) => {
            announceDataChange({ scopes: [WECHAT_GROUPS_SCOPE] });
            toaster.show({
              type: 'success',
              title: t('wechatSettings.savedToast', {
                name: group.customerName,
              }),
            });
          }}
        />
      )}
    </FormRoute>
  );
}

function WechatGroupEditDialog({
  group,
  onSaved,
}: {
  readonly group: WechatGroup;
  readonly onSaved: (group: WechatGroup) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new WechatSettingsClient(api), [api]);
  const title = t('wechatSettings.form.editTitle');
  return (
    <FormDialog
      key={group.id}
      title={title}
      description={t('wechatSettings.form.editDescription')}
      submitLabel={t('erp.actions.save')}
      size='narrow'
      initialValues={editFormOf(group)}
      validate={(values) => validateWechatGroupForm(values, t, 'edit')}
      fieldErrors={(error, translate) =>
        wechatGroupFieldErrors(error, translate)
      }
      save={(values) => client.update(group.id, updateInputOf(values))}
      onSuccess={onSaved}
    >
      {(form) => <WechatGroupFormFields form={form} mode='edit' />}
    </FormDialog>
  );
}
