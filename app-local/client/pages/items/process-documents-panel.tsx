import { useApiClient, useSubmission } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { History, Upload } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { DataTableFilter } from '#components/data-table/filters';
import { ConfirmDialog } from '#components/erp/confirm';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import {
  ActiveFilterChips,
  type FilterChip,
} from '#components/erp/list-page';
import { useEntityList } from '#components/erp/list-state';
import { errorText } from '#components/erp/messages';
import { RecordCardSkeleton } from '#components/erp/record-card';
import { RowActions } from '#components/row-actions';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { dateTimeText } from '#lib/format';
import {
  PROCESS_DOC_CATEGORIES,
  PROCESS_DOC_CATEGORY_LABELS,
  ProcessDocumentsClient,
  type ProcessDocCategory,
  type ProcessDocumentView,
} from '#lib/process-documents';

/**
 * 物料详情的「工艺文件」页签：分类筛选、历史开关与分页都写进地址栏（useEntityList），
 * 服务端默认只回每个 docKey 的最高有效版本；勾历史才用 status=all 把停用版与旧版带出来。
 *
 * 列表重取时 useEntityList 保留上一页的行，只有首帧没有数据时才画骨架，
 * 不会因为一次筛选把整行替换成加载占位。
 */
export function ProcessDocumentsPanel({
  itemId,
  canMaintain,
}: {
  readonly itemId: string;
  readonly canMaintain: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const location = useLocation();
  const client = useMemo(() => new ProcessDocumentsClient(api), [api]);
  const list = useEntityList<ProcessDocumentView>({
    path: 'process-documents',
    fixed: { itemId },
    filterKeys: ['category'],
    searchable: false,
    inactiveParam: 'status-all',
  });
  const [stopping, setStopping] = useState<ProcessDocumentView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const disableSubmission = useSubmission({ scope: `${itemId}:process-doc:disable` });

  const confirmDisable = async (): Promise<void> => {
    if (stopping === undefined) return;
    const id = stopping.id;
    setBusy(true);
    setError(undefined);
    try {
      await disableSubmission.run(id, (key) => client.disable(id, key));
      setStopping(undefined);
      list.reload();
    } catch (cause) {
      // 失败留在确认框里，关掉之前不丢用户已经看到的上下文。
      setError(errorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<ProcessDocumentView>[]>(() => {
    const actions: ColumnDef<ProcessDocumentView> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }) => {
        const record = row.original;
        return (
          <RowActions
            label={t('erp.fields.actionsFor', { name: record.name })}
            // 下载是设计里要点验的直链，按确认的页面设计放在菜单外；其余操作留在 ⋮ 里。
            exposed={['export']}
            actions={[
              {
                key: 'export',
                label: t('processDocs.actions.download'),
                render: (
                  <a
                    href={client.downloadUrl(record.id)}
                    download
                    aria-label={t('processDocs.actions.download')}
                  />
                ),
              },
              canMaintain && record.status === 'active'
                ? {
                    key: 'uploadVersion',
                    label: t('processDocs.actions.uploadVersion'),
                    render: (
                      <Link
                        to={`process-documents/new?docKey=${encodeURIComponent(record.docKey)}${location.search.replace(/^\?/u, '&')}`}
                      />
                    ),
                  }
                : null,
              canMaintain && record.status === 'active'
                ? {
                    key: 'disable',
                    label: t('processDocs.actions.disable'),
                    destructive: true,
                    onClick: () => setStopping(record),
                  }
                : null,
            ]}
          />
        );
      },
    };
    return [
      {
        id: 'name',
        header: t('processDocs.columns.name'),
        cell: ({ row }) => (
          <span className='min-w-0 break-words font-medium tabular-nums'>
            {row.original.name}
          </span>
        ),
      },
      {
        id: 'category',
        header: t('processDocs.columns.category'),
        cell: ({ row }) => (
          <Badge variant='secondary' className='min-w-0 shrink'>
            <span className='truncate'>
              {t(PROCESS_DOC_CATEGORY_LABELS[row.original.category])}
            </span>
          </Badge>
        ),
      },
      {
        id: 'version',
        header: t('processDocs.columns.version'),
        cell: ({ row }) => (
          <span className='tabular-nums'>v{row.original.version}</span>
        ),
      },
      {
        id: 'status',
        header: t('processDocs.columns.status'),
        cell: ({ row }) => (
          <Badge variant={row.original.status === 'active' ? 'default' : 'outline'}>
            {t(
              row.original.status === 'active'
                ? 'erp.status.active'
                : 'processDocs.status.disabled',
            )}
          </Badge>
        ),
      },
      {
        id: 'uploader',
        header: t('processDocs.columns.uploader'),
        cell: ({ row }) => <span>{row.original.uploader.name}</span>,
      },
      {
        id: 'createdAt',
        header: t('processDocs.columns.createdAt'),
        cell: ({ row }) => (
          <span className='whitespace-nowrap tabular-nums'>
            {dateTimeText(row.original.createdAt, locale)}
          </span>
        ),
      },
      actions,
    ];
  }, [t, locale, client, canMaintain, location.search]);

  const filters = (
    <DataTableFilter label={t('processDocs.filters.category')}>
      <Select
        items={[
          { value: '', label: t('erp.list.all') },
          ...PROCESS_DOC_CATEGORIES.map((value) => ({
            value,
            label: t(PROCESS_DOC_CATEGORY_LABELS[value]),
          })),
        ]}
        value={list.filters.category ?? ''}
        onValueChange={(next) => list.setFilter('category', String(next))}
      >
        <SelectTrigger aria-label={t('processDocs.filters.category')} className='w-full'>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
          <SelectItem value=''>{t('erp.list.all')}</SelectItem>
          {PROCESS_DOC_CATEGORIES.map((value) => (
            <SelectItem key={value} value={value}>
              {t(PROCESS_DOC_CATEGORY_LABELS[value])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </DataTableFilter>
  );

  const skeleton = list.skeleton;
  const category = list.filters.category ?? '';
  const filterChips: FilterChip[] = [
    ...(category
      ? [
          {
            id: 'category',
            label: (PROCESS_DOC_CATEGORIES as readonly string[]).includes(
              category,
            )
              ? t(PROCESS_DOC_CATEGORY_LABELS[category as ProcessDocCategory])
              : category,
            remove: () => list.setFilter('category', ''),
          },
        ]
      : []),
    ...(list.includeInactive
      ? [
          {
            id: 'history',
            label: t('processDocs.filters.history'),
            remove: () => list.setIncludeInactive(false),
          },
        ]
      : []),
  ];
  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center justify-end gap-2'>
        <Button
          variant='outline'
          size='sm'
          aria-pressed={list.includeInactive}
          onClick={() => list.setIncludeInactive(!list.includeInactive)}
        >
          <History data-icon='inline-start' aria-hidden='true' />
          {t('processDocs.filters.history')}
        </Button>
        {canMaintain ? (
          <Button
            size='sm'
            nativeButton={false}
            render={<Link to={`process-documents/new${location.search}`} />}
          >
            <Upload data-icon='inline-start' aria-hidden='true' />
            {t('processDocs.actions.upload')}
          </Button>
        ) : null}
      </div>
      <DataTable<ProcessDocumentView>
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), canMaintain)
            : columns
        }
        data={skeleton ? skeletonRows<ProcessDocumentView>(SKELETON_ROW_COUNT) : list.rows}
        getRowId={(row, index) => (skeleton ? `skeleton-${index}` : row.id)}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={skeleton ? undefined : list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        filters={filters}
        filterCount={filterChips.length}
        filterPanel={
          filterChips.length > 0 ? (
            <ActiveFilterChips
              chips={filterChips}
              onClear={list.clearFilters}
            />
          ) : undefined
        }
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('processDocs.empty')}
        renderCard={
          (row, card) =>
            skeleton ? (
              <RecordCardSkeleton />
            ) : (
              <article className='flex items-start justify-between gap-2 rounded-lg border border-border bg-card p-4 text-sm'>
                <div className='flex min-w-0 flex-col gap-1'>
                  <span className='min-w-0 break-words font-medium'>
                    {row.original.name}
                  </span>
                  <span className='text-xs text-muted-foreground'>
                    {t(PROCESS_DOC_CATEGORY_LABELS[row.original.category])} · v
                    {row.original.version}
                  </span>
                </div>
                {card.actions}
              </article>
            )
        }
      />
      <ConfirmDialog
        open={stopping !== undefined}
        title={t('processDocs.disable.title', {
          name: stopping?.name ?? '',
        })}
        description={t('processDocs.disable.description')}
        confirmLabel={t('processDocs.actions.disableConfirm')}
        busy={busy}
        error={error === undefined ? undefined : <span role='alert'>{error}</span>}
        onCancel={() => {
          setError(undefined);
          setStopping(undefined);
        }}
        onConfirm={() => void confirmDisable()}
      />
    </div>
  );
}
