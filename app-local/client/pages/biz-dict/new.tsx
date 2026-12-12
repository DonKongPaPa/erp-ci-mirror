import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';

import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { useListData } from '#hooks/use-list-data';

import { BizDictClient, DICT_TYPES, type DictTypeItem } from './client.js';
import { EntryFields } from './form.js';
import {
  EMPTY_ENTRY_FORM,
  entryCreateInput,
  entryFieldErrors,
  validateEntry,
} from './model.js';
import { BIZ_DICT_RESOURCE } from './page-id.js';

/**
 * 新建一条字典取值（`/biz-dict/new?dictType=…`）：分组在弹窗里选，从筛选进来时带出当前分组，
 * 但不锁死。码要手填，建成后不能改；额外列由选中的分组决定。
 */
export default function BizDictNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [params] = useSearchParams();
  const requested = params.get('dictType') ?? '';
  const initialType = (DICT_TYPES as readonly string[]).includes(requested)
    ? requested
    : '';
  const client = useMemo(() => new BizDictClient(api), [api]);
  const manage = useCan({ resource: BIZ_DICT_RESOURCE, action: 'manage' });
  const types = useListData<{ items: readonly DictTypeItem[] }>(
    'biz-dict/types',
    { active: !manage.isPending },
  );
  const title = t('bizDict.form.newTitle');
  return (
    <FormRoute title={title} pending={manage.isPending} allowed={manage.can}>
      <FormDialog
        title={title}
        description={t('bizDict.form.codeHint')}
        submitLabel={t('erp.actions.create')}
        initialValues={{ ...EMPTY_ENTRY_FORM, dictType: initialType }}
        validate={(values) => validateEntry(values, values.dictType, t)}
        fieldErrors={entryFieldErrors}
        blockSubmitOn={['code']}
        save={(values) => client.create(entryCreateInput(values))}
        onSuccess={(entry) =>
          toaster.show({
            type: 'success',
            title: t('bizDict.createdToast', { name: entry.name }),
          })
        }
      >
        {(form) => (
          <EntryFields
            form={form}
            types={types.data?.items ?? []}
          />
        )}
      </FormDialog>
    </FormRoute>
  );
}
