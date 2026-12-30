import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';

import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { announceDataChange } from '#hooks/use-data-changes';

import { WechatSettingsClient } from './client.js';
import { WechatGroupFormFields } from './form.js';
import {
  EMPTY_WECHAT_GROUP_FORM,
  createInputOf,
  validateWechatGroupForm,
  wechatGroupFieldErrors,
} from './model.js';
import { WECHAT_GROUPS_RESOURCE, WECHAT_GROUPS_SCOPE } from './page-id.js';

/** 新增群客户对应行（`/wechat-settings/new`）。 */
export default function WechatSettingsNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new WechatSettingsClient(api), [api]);
  const manage = useCan({ resource: WECHAT_GROUPS_RESOURCE, action: 'manage' });
  const title = t('wechatSettings.form.newTitle');
  return (
    <FormRoute title={title} pending={manage.isPending} allowed={manage.can}>
      <FormDialog
        title={title}
        description={t('wechatSettings.form.newDescription')}
        submitLabel={t('erp.actions.create')}
        action='create'
        size='narrow'
        initialValues={EMPTY_WECHAT_GROUP_FORM}
        validate={(values) => validateWechatGroupForm(values, t, 'new')}
        fieldErrors={(error, translate) =>
          wechatGroupFieldErrors(error, translate)
        }
        save={(values) => client.create(createInputOf(values))}
        onSuccess={(group) => {
          announceDataChange({ scopes: [WECHAT_GROUPS_SCOPE] });
          toaster.show({
            type: 'success',
            title: t('wechatSettings.createdToast', {
              name: group.customerName,
            }),
          });
        }}
      >
        {(form) => <WechatGroupFormFields form={form} mode='new' />}
      </FormDialog>
    </FormRoute>
  );
}
