import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { type ReactElement } from 'react';
import { Outlet, useSearchParams } from 'react-router';

import { ListPage, NewButton } from '#components/erp/list-page';
import { useListData } from '#hooks/use-list-data';

import type { DictTypeItem } from './client.js';
import { DictList } from './dict-list.js';
import { BIZ_DICT_RESOURCE } from './page-id.js';

/**
 * 业务字典页（`/biz-dict`）：整版重做后所有分组的取值混在一张表里，分组是筛选，不是页签。
 * 当前筛选记在地址栏的 `dictType` 上；从筛选进新建时带出这个分组。
 * 页授权只给 root；打开之后读要 bizDict.view，建改停用要 bizDict.manage，显隐按动作判断。
 */
export default function BizDictPage(): ReactElement {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const view = useCan({ resource: BIZ_DICT_RESOURCE, action: 'view' });
  const manage = useCan({ resource: BIZ_DICT_RESOURCE, action: 'manage' });
  const pending = view.isPending || manage.isPending;
  const types = useListData<{ items: readonly DictTypeItem[] }>(
    'biz-dict/types',
    { active: !pending },
  );
  const items = types.data?.items ?? [];
  const filterType = params.get('dictType') ?? '';
  const newTo =
    items.some((item) => item.dictType === filterType)
      ? `/biz-dict/new?dictType=${encodeURIComponent(filterType)}`
      : '/biz-dict/new';
  return (
    <ListPage
      title={t('bizDict.title')}
      description={t('bizDict.description')}
      actions={
        manage.can ? <NewButton to={newTo} label={t('bizDict.actions.new')} /> : undefined
      }
    >
      <DictList
        types={items}
        canManage={manage.can}
        pending={pending}
      />
      {types.error ? (
        <p role='status' className='text-sm text-muted-foreground'>
          {t('erp.errors.generic', { reason: '' })}
        </p>
      ) : null}
      <Outlet />
    </ListPage>
  );
}
