import {
  resolveListState,
  useApiClient,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet } from 'react-router';

import { DataTable } from '#components/data-table';
import { dateTimeText } from '#lib/format';
import { ConfirmDialog } from '#components/erp/confirm';
import { errorText } from '#components/erp/messages';
import { ListPage, NewButton } from '#components/erp/list-page';
import { useListData } from '#hooks/use-list-data';
import { announceDataChange } from '#hooks/use-data-changes';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { StatusBadge } from '#components/status-badge';
import { LongTextPreview } from '#components/long-text';

import { WechatSettingsClient, type WechatGroup } from './client.js';
import { statusLabel } from './model.js';
import {
  WECHAT_GROUP_CHANGES_RESOURCE,
  WECHAT_GROUPS_RESOURCE,
  WECHAT_GROUPS_SCOPE,
} from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;
const changesPath = (id: string): string =>
  `/wechat-settings/${encodeURIComponent(id)}/changes`;

/**
 * R-001 S1「微信接入设置」页：群与客户的对应关系。
 *
 * 质量主管与 root 可新增、修改、停用；质量员只能看列表与变更记录，
 * 页面不渲染写入口，直接调 PATCH 也由服务端 403。停用只改状态，行与历史都留着。
 */
export default function WechatSettingsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new WechatSettingsClient(api), [api]);
  const view = useCan({ resource: WECHAT_GROUPS_RESOURCE, action: 'view' });
  const manage = useCan({ resource: WECHAT_GROUPS_RESOURCE, action: 'manage' });
  const changesView = useCan({
    resource: WECHAT_GROUP_CHANGES_RESOURCE,
    action: 'view',
  });
  const list = useListData<{ data: readonly WechatGroup[] }>(
    'quality/wechat-groups',
    {
      active: view.can && !view.isPending,
      scopes: [WECHAT_GROUPS_SCOPE],
    },
  );
  const rows = list.data?.data;
  const storedError = list.error;
  const listState = view.isPending
    ? 'loading'
    : !view.can
      ? 'forbidden'
      : resolveListState(
          {
            data: storedError === undefined ? rows : undefined,
            error: storedError,
            isPending: list.loading && rows === undefined,
          },
          rows?.length ?? 0,
          false,
        );

  const [disabling, setDisabling] = useState<WechatGroup>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  const confirmDisable = async (): Promise<void> => {
    if (disabling === undefined) return;
    setBusy(true);
    setActionError(undefined);
    try {
      await client.update(disabling.id, { status: 'disabled' });
      announceDataChange({ scopes: [WECHAT_GROUPS_SCOPE] });
      toaster.show({
        type: 'success',
        title: t('wechatSettings.disabledToast', {
          name: disabling.customerName,
        }),
      });
      setDisabling(undefined);
    } catch (error) {
      setActionError(errorText(error, t));
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<WechatGroup>[]>(() => {
    const canManage = manage.can;
    const canViewChanges = changesView.can;
    return [
      {
        id: 'groupExternalId',
        header: t('wechatSettings.columns.groupExternalId'),
        enableSorting: false,
        cell: ({ row }) => (
          <RecordLink to={changesPath(row.original.id)}>
            <span className='break-words'>{row.original.groupExternalId}</span>
          </RecordLink>
        ),
      },
      {
        id: 'customerName',
        header: t('wechatSettings.columns.customerName'),
        cell: ({ row }) => (
          <span className='break-words'>{row.original.customerName}</span>
        ),
      },
      {
        id: 'status',
        header: t('wechatSettings.columns.status'),
        enableSorting: false,
        cell: ({ row }) => (
          <StatusBadge
            tone={row.original.status === 'active' ? 'success' : 'neutral'}
          >
            {statusLabel(row.original.status, t)}
          </StatusBadge>
        ),
      },
      {
        id: 'note',
        header: t('wechatSettings.columns.note'),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.note ? (
            <LongTextPreview label={t('wechatSettings.columns.note')} lines={2}>
              {row.original.note}
            </LongTextPreview>
          ) : (
            DASH
          ),
      },
      {
        id: 'updatedAt',
        header: t('wechatSettings.columns.updatedAt'),
        cell: ({ row }) => (
          <span className='text-muted-foreground text-sm'>
            {dateTimeText(row.original.updatedAt, locale)}
          </span>
        ),
      },
      {
        id: 'updatedBy',
        header: t('wechatSettings.columns.updatedBy'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className='font-mono text-xs'>{row.original.updatedBy}</span>
        ),
      },
      ...(canManage || canViewChanges
        ? [
            {
              id: 'actions',
              header: () => (
                <span className='sr-only'>{t('erp.fields.actions')}</span>
              ),
              cell: ({ row }: CellContext<WechatGroup, unknown>) => (
                <RowActions
                  label={t('erp.fields.actionsFor', {
                    name: row.original.groupExternalId,
                  })}
                  actions={[
                    canViewChanges && {
                      key: 'view',
                      label: t('wechatSettings.actions.viewChanges'),
                      render: <Link to={changesPath(row.original.id)} />,
                    },
                    canManage && {
                      key: 'edit',
                      label: t('wechatSettings.actions.edit'),
                      render: (
                        <Link
                          to={`/wechat-settings/${encodeURIComponent(
                            row.original.id,
                          )}/edit`}
                        />
                      ),
                    },
                    canManage &&
                      row.original.status === 'active' && {
                        key: 'deactivate',
                        label: t('wechatSettings.actions.disable'),
                        destructive: true,
                        onClick: () => setDisabling(row.original),
                      },
                  ]}
                />
              ),
            },
          ]
        : []),
    ];
  }, [changesView.can, locale, manage.can, t]);

  return (
    <ListPage
      title={t('wechatSettings.title')}
      description={t('wechatSettings.description')}
      actions={
        manage.can ? (
          <NewButton
            to='/wechat-settings/new'
            label={t('wechatSettings.new')}
          />
        ) : undefined
      }
    >
      <DataTable<WechatGroup>
        columns={columns}
        data={rows ?? []}
        getRowId={(row) => row.id}
        pagination={false}
        showSelectedCount={false}
        listState={listState}
        loading={list.loading}
        onRetry={list.reload}
        rowLink={(row) => changesPath(row.original.id)}
        emptyMessage={t('wechatSettings.empty')}
      />
      <ConfirmDialog
        open={disabling !== undefined}
        title={t('wechatSettings.disableTitle', {
          name: disabling?.customerName ?? '',
        })}
        description={t('wechatSettings.disableDescription')}
        confirmLabel={t('wechatSettings.actions.disable')}
        error={
          actionError ? <span role='alert'>{actionError}</span> : undefined
        }
        busy={busy}
        onCancel={() => {
          setDisabling(undefined);
          setActionError(undefined);
        }}
        onConfirm={() => {
          void confirmDisable();
        }}
      />
      <Outlet />
    </ListPage>
  );
}
