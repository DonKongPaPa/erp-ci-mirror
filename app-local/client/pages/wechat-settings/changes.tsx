import { resolveListState } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';
import { useParams } from 'react-router';

import { DataTable } from '#components/data-table';
import { RecordDrawer } from '#components/erp/detail';
import { useListData } from '#hooks/use-list-data';
import { dateTimeText } from '#lib/format';

import type { WechatGroupChange } from './client.js';
import { WECHAT_GROUP_CHANGES_RESOURCE } from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/** 该群 id 的变更记录（按 changedAt 倒序）；只展示五项，不含消息正文与微信号。 */
export default function WechatSettingsChangesPage(): ReactElement {
  const { groupId = '' } = useParams();
  const { t } = useTranslation();
  const { locale } = useLocale();
  const canView = useCan({
    resource: WECHAT_GROUP_CHANGES_RESOURCE,
    action: 'view',
  });
  const request = useListData<{ data: readonly WechatGroupChange[] }>(
    `quality/wechat-groups/${encodeURIComponent(groupId)}/changes`,
    { active: canView.can && !canView.isPending },
  );
  const rows = request.data?.data;
  const error = request.error;
  const listState = canView.isPending
    ? 'loading'
    : !canView.can
      ? 'forbidden'
      : resolveListState(
          {
            data: error === undefined ? rows : undefined,
            error,
            isPending: request.loading && rows === undefined,
          },
          rows?.length ?? 0,
          false,
        );

  const columns = useMemo<ColumnDef<WechatGroupChange>[]>(() => {
    const displayValue = (
      field: string,
      value: string | null,
    ): ReactElement | string => {
      if (value === null || value === '') return DASH;
      if (field === 'status') {
        return t(`wechatSettings.status.${value}`, { defaultValue: value });
      }
      return <span className='break-words whitespace-pre-line'>{value}</span>;
    };
    return [
      {
        id: 'field',
        header: t('wechatSettings.changes.columns.field'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className='font-medium'>
            {t(`wechatSettings.changes.fields.${row.original.field}`, {
              defaultValue: row.original.field,
            })}
          </span>
        ),
      },
      {
        id: 'oldValue',
        header: t('wechatSettings.changes.columns.oldValue'),
        enableSorting: false,
        cell: ({ row }) =>
          displayValue(row.original.field, row.original.oldValue),
      },
      {
        id: 'newValue',
        header: t('wechatSettings.changes.columns.newValue'),
        enableSorting: false,
        cell: ({ row }) =>
          displayValue(row.original.field, row.original.newValue),
      },
      {
        id: 'changedBy',
        header: t('wechatSettings.changes.columns.changedBy'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className='font-mono text-xs'>{row.original.changedBy}</span>
        ),
      },
      {
        id: 'changedAt',
        header: t('wechatSettings.changes.columns.changedAt'),
        enableSorting: false,
        cell: ({ row }) => (
          <span>{dateTimeText(row.original.changedAt, locale)}</span>
        ),
      },
    ];
  }, [locale, t]);

  return (
    <RecordDrawer title={t('wechatSettings.changes.title')} wide>
      <DataTable<WechatGroupChange>
        columns={columns}
        data={rows ?? []}
        getRowId={(_row, index) => `change-${index}`}
        pagination={false}
        showSelectedCount={false}
        listState={listState}
        loading={request.loading}
        onRetry={request.reload}
        emptyMessage={t('wechatSettings.changes.empty')}
      />
    </RecordDrawer>
  );
}
