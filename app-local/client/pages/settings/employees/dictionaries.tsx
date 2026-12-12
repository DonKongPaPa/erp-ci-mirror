import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useSearchParams } from 'react-router';
import {
  useMemo,
  type ReactElement,
} from 'react';

import { ListPage, ListTabs } from '#components/erp/list-page';
import { Alert, AlertDescription } from '#components/ui/alert';

import { EmployeesClient } from './client.js';
import { DictionaryPanel } from './dialogs.js';
import { EMPLOYEES_RESOURCE } from './page-id.js';

type DictionaryTab = 'positions' | 'grades';

/**
 * 岗位与职级字典的独立子页：两个页签共用一套 DictionaryPanel，字典不再挤员工列表。
 * 页签记在地址栏里，刷新能回到同一个页签（前端规范第 37 条）。
 */
export default function EmployeeDictionariesPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new EmployeesClient(api), [api]);
  const view = useCan({ resource: EMPLOYEES_RESOURCE, action: 'view' });
  const manage = useCan({ resource: EMPLOYEES_RESOURCE, action: 'manage' });
  const [params, setParams] = useSearchParams();
  const tab: DictionaryTab = params.get('tab') === 'grades' ? 'grades' : 'positions';

  const changeTab = (next: string) =>
    setParams(next === 'grades' ? { tab: 'grades' } : {}, { replace: true });

  let body: ReactElement;
  if (view.isPending) {
    body = (
      <div role='status' aria-busy='true' className='grid gap-2'>
        <span className='sr-only'>{t('settings.employeeDictionaries')}</span>
      </div>
    );
  } else if (!view.can) {
    body = (
      <Alert variant='destructive'>
        <AlertDescription>{t('employees.noView')}</AlertDescription>
      </Alert>
    );
  } else {
    body = (
      <div className='flex flex-col gap-4'>
        <ListTabs
          items={[
            { key: 'positions', label: t('employees.positions') },
            { key: 'grades', label: t('employees.grades') },
          ]}
          value={tab}
          onChange={changeTab}
        />
        <DictionaryPanel
          client={client}
          kind={tab}
          canManage={manage.can}
          onChanged={() => undefined}
        />
      </div>
    );
  }

  return (
    <ListPage
      title={t('settings.employeeDictionaries')}
      description={t('settings.employeeDictionariesDescription')}
    >
      {body}
    </ListPage>
  );
}
