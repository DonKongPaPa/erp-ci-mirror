import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef, Row } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
  NewButton,
  ResultCount,
  SelectFilter,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { RecordLink } from '#components/record-link';
import { Input } from '#components/ui/input';

import { formatDateTime, formatNumber } from '../orders/model.js';
import {
  ProductionMaterialsClient,
  type IssueDoc,
  type ReturnDoc,
  type WorkOrderOption,
} from './client.js';
import { ProductionStatusBadge } from './fields.js';
import {
  ISSUE_LIST_KEYS,
  ISSUE_RESOURCE,
  RETURN_RESOURCE,
} from './page-id.js';

const BASE = {
  issue: '/production-issue-docs',
  return: '/material-return-docs',
} as const;

/** from / to 服务端没有对应查询参数：先按地址栏收窄本页行，缺口写进交付。 */
function inRange(date: string, from: string, to: string): boolean {
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

/** 两张单据的日期列不同名，用 in 收窄后再读，避免字符串强转。 */
function docDate(doc: IssueDoc | ReturnDoc): string {
  return 'issueDate' in doc ? doc.issueDate : doc.returnDate;
}

interface ListConfig {
  readonly path: string;
  readonly base: string;
  readonly titleKey: string;
  readonly descriptionKey: string;
  readonly searchKey: string;
  readonly newKey: string;
  readonly dateKey: string;
  readonly emptyKey: string;
  readonly resource: { readonly type: 'composite'; readonly id: string };
}

function useWorkOrderOptions(enabled: boolean): readonly WorkOrderOption[] {
  const api = useApiClient();
  const [options, setOptions] = useState<readonly WorkOrderOption[]>([]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const rows = await new ProductionMaterialsClient(api).issueableWorkOrders();
        if (active && !controller.signal.aborted) setOptions(rows);
      } catch {
        // 下拉取数失败就只留空选项，列表照常显示。
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [api, enabled]);
  return options;
}

export function IssueListPage(): ReactElement {
  return <ProductionDocList config={{
    path: 'production-issues',
    base: BASE.issue,
    titleKey: 'navigation.productionIssueDocs',
    descriptionKey: 'productionMaterials.description.issue',
    searchKey: 'productionMaterials.searchLabel',
    newKey: 'productionMaterials.actions.newIssue',
    dateKey: 'productionMaterials.fields.issueDate',
    emptyKey: 'productionMaterials.empty.issue',
    resource: ISSUE_RESOURCE,
  }} />;
}

export function ReturnListPage(): ReactElement {
  return <ProductionDocList config={{
    path: 'material-returns',
    base: BASE.return,
    titleKey: 'navigation.materialReturnDocs',
    descriptionKey: 'productionMaterials.description.return',
    searchKey: 'productionMaterials.searchLabel',
    newKey: 'productionMaterials.actions.newReturn',
    dateKey: 'productionMaterials.fields.returnDate',
    emptyKey: 'productionMaterials.empty.return',
    resource: RETURN_RESOURCE,
  }} />;
}

function ProductionDocList({ config }: { readonly config: ListConfig }): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const view = useCan({ resource: config.resource, action: 'view' });
  const create = useCan({ resource: config.resource, action: 'create' });
  const list = useEntityList<IssueDoc | ReturnDoc>({
    path: config.path,
    filterKeys: ISSUE_LIST_KEYS,
    enabled: view.can,
    pending: view.isPending,
  });
  const workOrders = useWorkOrderOptions(view.can);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const dateKey = config.path === 'production-issues' ? 'issueDate' : 'returnDate';
  const rows = useMemo(
    () =>
      list.rows.filter((doc) =>
        inRange(
          docDate(doc),
          list.filters.from ?? '',
          list.filters.to ?? '',
        ),
      ),
    [list.rows, list.filters.from, list.filters.to],
  );

  const columns = useMemo<ColumnDef<IssueDoc | ReturnDoc>[]>(() => {
    const qtyOf = (doc: IssueDoc | ReturnDoc): number =>
      (doc.lines ?? []).reduce((sum, line) => sum + line.qty, 0);
    return [
      {
        id: 'docNo',
        header: t('productionMaterials.columns.docNo'),
        cell: ({ row }) => (
          <RecordLink to={{ pathname: `${config.base}/${encodeURIComponent(row.original.id)}`, search: location.search }}>
            {row.original.docNo}
          </RecordLink>
        ),
      },
      {
        id: 'workOrder',
        header: t('productionMaterials.columns.workOrder'),
        cell: ({ row }) => workOrders.find((wo) => wo.id === row.original.workOrderId)?.docNo
          ?? row.original.workOrderId,
      },
      {
        id: dateKey,
        header: t(config.dateKey),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {docDate(row.original)}
          </span>
        ),
      },
      {
        id: 'qty',
        header: t('productionMaterials.columns.qty'),
        cell: ({ row }: CellContext<IssueDoc | ReturnDoc, unknown>) => (
          <span className='text-right tabular-nums'>
            {formatNumber(qtyOf(row.original), locale, 2)}
          </span>
        ),
      },
      ...(view.can
        ? [{
            id: 'remark',
            header: t('productionMaterials.fields.remark'),
            cell: ({ row }: CellContext<IssueDoc | ReturnDoc, unknown>) => row.original.remark,
          } as ColumnDef<IssueDoc | ReturnDoc>]
        : []),
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => <ProductionStatusBadge status={row.original.status} />,
      },
      {
        id: 'createdAt',
        header: t('productionMaterials.columns.createdAt'),
        cell: ({ row }) => <span className='tabular-nums'>{formatDateTime(row.original.createdAt, locale)}</span>,
      },
    ];
  }, [t, locale, config, location.search, workOrders, view.can, dateKey]);

  const statusOptions = useMemo(
    () => (['draft', 'posted', 'void'] as const).map((status) => ({
      value: status,
      label: t(`productionMaterials.status.${status}`),
    })),
    [t],
  );
  const workOrderOptions = useMemo(
    () => workOrders.map((wo) => ({ value: wo.id, label: wo.docNo })),
    [workOrders],
  );
  const labels: Readonly<Record<string, string>> = {
    docNo: t('productionMaterials.columns.docNo'),
    workOrder: t('productionMaterials.columns.workOrder'),
    [dateKey]: t(config.dateKey),
    qty: t('productionMaterials.columns.qty'),
    remark: t('productionMaterials.fields.remark'),
    status: t('erp.fields.status'),
    createdAt: t('productionMaterials.columns.createdAt'),
  };

  const card = (row: Row<IssueDoc | ReturnDoc>) => (
    <article aria-label={row.original.docNo} className='flex flex-col gap-1 text-sm'>
      <RecordLink to={{ pathname: `${config.base}/${encodeURIComponent(row.original.id)}`, search: location.search }}>
        {row.original.docNo}
      </RecordLink>
      <span className='text-muted-foreground'>{row.original.workOrderId}</span>
      <span className='text-right tabular-nums'>
        {formatNumber((row.original.lines ?? []).reduce((sum, line) => sum + line.qty, 0), locale, 2)}
      </span>
      <ProductionStatusBadge status={row.original.status} />
    </article>
  );

  return (
    <ListPage
      title={t(config.titleKey)}
      description={t(config.descriptionKey)}
      actions={create.can ? <NewButton to={`${config.base}/new`} label={t(config.newKey)} /> : undefined}
    >
      {!view.can && !view.isPending ? (
        <p role='status' className='text-sm text-muted-foreground' data-testid='production-docs-denied'>
          {t('productionMaterials.notices.noPermission')}
        </p>
      ) : null}
      <DataTable<IssueDoc | ReturnDoc>
        columns={list.skeleton
          ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
          : columns}
        data={list.skeleton ? skeletonRows<IssueDoc | ReturnDoc>(SKELETON_ROW_COUNT) : rows}
        getRowId={(row, index) => (list.skeleton ? `skeleton-${index}` : row.id)}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        pageSize={20}
        sortableColumns={list.sortableColumns}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={list.skeleton ? undefined : list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        pagination={!list.skeleton}
        showSelectedCount={false}
        emptyMessage={`${t(config.emptyKey)} ${t('productionMaterials.emptyHint')}`}
        emptyAction={create.can
          ? <NewButton to={`${config.base}/new`} label={t(config.newKey)} />
          : undefined}
        renderCard={list.skeleton ? undefined : card}
        getColumnLabel={(column) => labels[column.id] ?? column.id}
        search={<ListSearch value={list.q} onSearch={list.setSearch} label={t(config.searchKey)} />}
        toolbar={() =>
          view.can ? (
            <FilterToggle
              expanded={filtersOpen}
              applied={Object.values(list.filters).filter(Boolean).length}
              onClick={() => setFiltersOpen((open) => !open)}
            />
          ) : undefined
        }
        filterPanel={
          view.can && filtersOpen ? (
            <FilterRow>
              <SelectFilter
                label={t('productionMaterials.filters.status')}
                value={list.filters.status ?? ''}
                options={statusOptions}
                onChange={(value) => list.setFilter('status', value)}
              />
              <SelectFilter
                label={t('productionMaterials.filters.workOrder')}
                value={list.filters.workOrderId ?? ''}
                options={workOrderOptions}
                onChange={(value) => list.setFilter('workOrderId', value)}
              />
              {/*
                ui-component-exception: 项目尚无日期选择器与日历依赖，沿用库存页与盘点页的两个原生日期输入；
                服务端 DocListQuery 没有 from / to，这里按单据日期在本地收窄本页行，缺口写进交付。
              */}
              <Input
                type='date'
                aria-label={t('productionMaterials.filters.from')}
                value={list.filters.from ?? ''}
                onChange={(event) => list.setFilter('from', event.target.value)}
              />
              {/* ui-component-exception: 同上，沿用库存页的原生日期输入；服务端没有 to 参数。 */}
              <Input
                type='date'
                aria-label={t('productionMaterials.filters.to')}
                value={list.filters.to ?? ''}
                onChange={(event) => list.setFilter('to', event.target.value)}
              />
            </FilterRow>
          ) : undefined
        }
        summary={<ResultCount count={rows.length} />}
      />
      <Outlet />
    </ListPage>
  );
}
