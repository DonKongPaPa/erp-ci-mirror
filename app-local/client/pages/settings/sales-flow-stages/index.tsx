import { ApiClientError, useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useId, useMemo, useState, type ReactElement } from 'react';
import { Outlet, useNavigate } from 'react-router';

import { DataTable } from '#components/data-table';
import { ListPage, NewButton } from '#components/erp/list-page';
import { RowActions } from '#components/row-actions';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Label } from '#components/ui/label';
import { useListData } from '#hooks/use-list-data';
import { announceDataChange } from '#hooks/use-data-changes';

import { FlowStagesClient, type FlowStage } from './client.js';
import { MAX_FLOW_STAGES } from './model.js';
import {
  SALES_FLOW_STAGES_RESOURCE,
  SALES_FLOW_STAGES_SCOPE,
} from './page-id.js';

/**
 * RS-SAL-036 销售流程设置页：读服务端已有的列表端点，建改停用走另外两个端点。
 * 到 15 个阶段时禁用新建并写明上限；排序用上下移交换相邻阶段的 sort。
 */
export default function SalesFlowStagesPage(): ReactElement {
  const activeOnlyId = useId();
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const navigate = useNavigate();
  const client = useMemo(() => new FlowStagesClient(api), [api]);
  const view = useCan({ resource: SALES_FLOW_STAGES_RESOURCE, action: 'view' });
  const create = useCan({
    resource: SALES_FLOW_STAGES_RESOURCE,
    action: 'create',
  });
  const update = useCan({
    resource: SALES_FLOW_STAGES_RESOURCE,
    action: 'update',
  });
  const [activeOnly, setActiveOnly] = useState(false);
  const pending = view.isPending || create.isPending || update.isPending;
  // 全量读用于算 15 阶段上限；只看启用时另读一次带 status 的列表。
  const all = useListData<{ items: readonly FlowStage[] }>(
    'sales-flow-stages',
    { active: !pending, scopes: [SALES_FLOW_STAGES_SCOPE] },
  );
  const active = useListData<{ items: readonly FlowStage[] }>(
    'sales-flow-stages?status=active',
    { active: !pending && activeOnly, scopes: [SALES_FLOW_STAGES_SCOPE] },
  );
  const list = activeOnly ? active : all;
  const rows = useMemo(() => list.data?.items ?? [], [list.data?.items]);
  const atLimit = (all.data?.items.length ?? rows.length) >= MAX_FLOW_STAGES;
  const refresh = useCallback(
    () => announceDataChange({ scopes: [SALES_FLOW_STAGES_SCOPE] }),
    [],
  );

  const setStatus = useCallback(
    async (row: FlowStage, status: FlowStage['status']) => {
      try {
        await client.update(row.id, { status });
        refresh();
        toaster.show({
          type: 'success',
          title: t(`salesFlowStages.${status}Toast`, { name: row.name }),
        });
      } catch {
        toaster.show({
          type: 'error',
          title: t('erp.errors.generic', { reason: '' }),
        });
      }
    },
    [client, t, toaster, refresh],
  );

  const move = useCallback(
    async (index: number, direction: -1 | 1) => {
      const row = rows[index];
      const other = rows[index + direction];
      if (row === undefined || other === undefined) return;
      try {
        await client.update(other.id, { sort: row.sort });
        await client.update(row.id, { sort: other.sort });
        refresh();
        toaster.show({
          type: 'success',
          title: t('salesFlowStages.savedToast', { name: row.name }),
        });
      } catch {
        toaster.show({
          type: 'error',
          title: t('erp.errors.generic', { reason: '' }),
        });
      }
    },
    [client, t, toaster, refresh, rows],
  );

  const columns = useMemo<ColumnDef<FlowStage>[]>(
    () => [
      {
        id: 'name',
        header: t('salesFlowStages.fields.name'),
        cell: ({ row }) => (
          <span className='min-w-0'>{row.original.name}</span>
        ),
      },
      {
        id: 'code',
        header: t('salesFlowStages.fields.code'),
        cell: ({ row }) => (
          <span className='min-w-0'>{row.original.code}</span>
        ),
      },
      {
        id: 'sort',
        header: t('salesFlowStages.fields.sort'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.sort}</span>
        ),
      },
      {
        id: 'status',
        header: t('salesFlowStages.fields.status'),
        cell: ({ row }) => (
          <Badge variant={row.original.status === 'active' ? 'secondary' : 'outline'}>
            {t(`salesFlowStages.status.${row.original.status}`)}
          </Badge>
        ),
      },
      {
        id: 'actions',
        header: () => <span className='sr-only'>{t('salesFlowStages.actions.label')}</span>,
        cell: ({ row }) => (
          <span
            data-testid='sales-flow-stage-actions'
            className='flex justify-end'
          >
            <RowActions
              label={t('settings.actionsFor', { name: row.original.name })}
              actions={[
                update.can && {
                  key: 'edit',
                  label: t('salesFlowStages.actions.edit'),
                  onClick: () => {
                    void navigate(`${row.original.id}/edit`);
                  },
                },
                update.can && {
                  key: 'moveUp',
                  label: t('salesFlowStages.actions.moveUp'),
                  onClick: () => void move(row.index, -1),
                  disabled: row.index === 0,
                },
                update.can && {
                  key: 'moveDown',
                  label: t('salesFlowStages.actions.moveDown'),
                  onClick: () => void move(row.index, 1),
                  disabled: row.index === rows.length - 1,
                },
                update.can &&
                  (row.original.status === 'active'
                    ? {
                        key: 'deactivate',
                        label: t('salesFlowStages.actions.deactivate'),
                        onClick: () =>
                          void setStatus(row.original, 'inactive'),
                      }
                    : {
                        key: 'activate',
                        label: t('salesFlowStages.actions.activate'),
                        onClick: () => void setStatus(row.original, 'active'),
                      }),
              ]}
            />
          </span>
        ),
      },
    ],
    [t, navigate, update.can, rows.length, move, setStatus],
  );

  let body: ReactElement;
  if (view.isPending) {
    body = (
      <div role='status' aria-busy='true' className='grid gap-2'>
        <span className='sr-only'>{t('status.loading')}</span>
      </div>
    );
  } else if (!view.can) {
    body = (
      <Alert variant='destructive'>
        <AlertDescription>{t('salesFlowStages.noView')}</AlertDescription>
      </Alert>
    );
  } else {
    body = (
      <div className='flex flex-col gap-4'>
        {list.error ? (
          <Alert variant='destructive'>
            <AlertDescription>
              {t('erp.errors.generic', { reason: '' })}
            </AlertDescription>
          </Alert>
        ) : null}
        {atLimit ? (
          <p role='status' className='text-sm text-muted-foreground'>
            {t('salesFlowStages.limitHint')}
          </p>
        ) : null}
        <div data-testid='sales-flow-stage-list'>
          <DataTable<FlowStage>
            columns={columns}
            data={rows}
            getRowId={(row) => row.id}
            pagination={false}
            loading={list.loading}
            loadingIdentity={activeOnly ? 'active' : 'all'}
            listState={
              list.error
                ? list.error instanceof ApiClientError &&
                  list.error.status === 403
                  ? 'forbidden'
                  : 'failed'
                : undefined
            }
            onRetry={list.reload}
            emptyMessage={t('salesFlowStages.empty')}
            toolbar={() => (
              <Label htmlFor={activeOnlyId} className='h-8 whitespace-nowrap font-normal'>
                <Checkbox
                  id={activeOnlyId}
                  checked={activeOnly}
                  onCheckedChange={(next) => setActiveOnly(next === true)}
                />
                {t('salesFlowStages.activeOnly')}
              </Label>
            )}
          />
        </div>
      </div>
    );
  }

  return (
    <ListPage
      title={t('salesFlowStages.title')}
      description={t('salesFlowStages.description')}
      actions={
        create.can
          ? atLimit
            ? (
                <Button size='sm' disabled>
                  {t('salesFlowStages.actions.new')}
                </Button>
              )
            : (
                <NewButton
                  to='new'
                  label={t('salesFlowStages.actions.new')}
                />
              )
          : undefined
      }
    >
      {body}
      <Outlet />
    </ListPage>
  );
}
