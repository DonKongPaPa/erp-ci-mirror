import { labelOrDash } from '../../lib/display-values.js';
import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { ListImportExport } from '#components/erp/list-import-export';
import type { ExportColumn } from '#components/erp/list-import-export-csv';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import { TypeBadge } from '#components/erp/detail';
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
import { errorText } from '#components/erp/messages';
import { LegacySourceBadge } from '#components/erp/legacy-docs';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { StatusBadge } from '#components/status-badge';
import { dateInputValue, endOfDay, formatAmount, formatDateTime, startOfDay } from '../stock/format.js';
import { DateField } from '#components/erp/date-field';
import { Button } from '#components/ui/button';
import { ITEMS_RESOURCE, itemLabel, useInventoryLookup } from '../stock/lookup.js';

import { StockDocsClient, type StockDocSummary } from './client.js';
import type { StockKind } from './kind.js';
import { isNotDraft } from './model.js';
import { OrderPickerDialog } from './order-picker.js';
import type { NarrowOrder } from '../orders/client.js';
import { INVENTORY_RESOURCE } from '../warehouses/page-id.js';

const detailLink = (def: StockKind, doc: StockDocSummary): string =>
  `${def.base}/${encodeURIComponent(doc.id)}`;

/** 端点的来源单据类型（建单只允许前两种，过滤放开到六种）。 */
const sourceTypeOptions = [
  'purchase_order', 'sales_order', 'outsourcingOrder',
  'productionIssue', 'materialReturn', 'workOrder',
] as const;

/**
 * 入库单、出库单的列表（`/inbound-orders`、`/outbound-orders`，R-020）：搜索（单号或备注），
 * 展开的筛选里是状态、类型（出入库原因）与创建时间。默认是全部状态。
 * 读要 inventory.stockView；编辑要 stockWrite，作废要 stockVoid。
 * 行末固定「查看 / 修改（仅草稿）/ 作废（仅草稿）」（RS-INV-011）：已过账、已作废的只剩查看，
 * 任何状态都不提供删除。
 */
export function StockDocsPage({ def }: { readonly def: StockKind }): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const client = useMemo(() => new StockDocsClient(api), [api]);
  const view = useCan({ resource: INVENTORY_RESOURCE, action: 'stockView' });
  const write = useCan({ resource: INVENTORY_RESOURCE, action: 'stockWrite' });
  const voiding = useCan({ resource: INVENTORY_RESOURCE, action: 'stockVoid' });
  const priceView = useCan({ resource: INVENTORY_RESOURCE, action: 'stockPriceView' });
  const itemsView = useCan({ resource: ITEMS_RESOURCE, action: 'view' });
  const warehouseView = useCan({ resource: INVENTORY_RESOURCE, action: 'warehouseView' });
  const importAccess = useCan({
    resource: { type: 'page', id: 'imports' }, action: 'access',
  });
  const lookup = useInventoryLookup({ items: itemsView.can, warehouses: warehouseView.can });
  const canWrite = write.can;
  const canVoid = voiding.can;
  const list = useEntityList<StockDocSummary>({
    path: 'stock-docs',
    fixed: { docType: def.kind },
    filterKeys: ['status', 'reason', 'from', 'to', 'warehouseId', 'itemId', 'sourceType', 'sourceId'],
    enabled: view.can,
    pending: view.isPending,
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  // R-071 条目 4：上游单据用订单选择器，不让人填内部 id。
  const [pickingSource, setPickingSource] = useState(false);
  const [pickedSource, setPickedSource] = useState('');
  const [voidTarget, setVoidTarget] = useState<StockDocSummary>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  /** 行上的作废。先过下面的确认框。 */
  const runVoid = async (doc: StockDocSummary, reason: string) => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.voidDoc(doc.id, reason);
      toaster.show({
        type: 'success',
        title: t(`stockDocs.${def.words}.voidedToast`, { docNo: doc.docNo }),
      });
      setVoidTarget(undefined);
      list.reload();
    } catch (error) {
      // 单据已不是草稿（别处刚过账或作废）：关掉确认框，按最新的一页重画。
      if (isNotDraft(error)) {
        setVoidTarget(undefined);
        list.reload();
        toaster.show({ type: 'error', title: errorText(error, t) });
      } else {
        setActionError(errorText(error, t));
      }
    } finally {
      setBusy(false);
    }
  };
  // 行上的操作调用最新的一份 runVoid；列定义保持是同一个引用，重新取数时不会重装操作格。
  const runRef = useRef(runVoid);
  useEffect(() => {
    runRef.current = runVoid;
  });

  const columns = useMemo<ColumnDef<StockDocSummary>[]>(() => {
    const actions: ColumnDef<StockDocSummary> = {
      // ui-component-exception: 1280 宽下内容区只有 953px，入库/出库表需 1420px、溢出 467px，操作列在屏幕外；按 UX 阶段 3 设计固定在右侧，未溢出的列表不受影响（T1.5）。
      id: 'actions',
      // 操作列表头也在滚动容器右缘固定时，它的实底会压住紧邻的「创建时间 / 应付合计」表头
      // （2026-12-13 在 1440/1280 量到 37.9/53.6px 的矩形相交）。表头本身 sr-only，让它随表滚动；
      // 行的操作格仍固定在右侧。
      meta: { sticky: 'right', stickyHeader: false },
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: CellContext<StockDocSummary, unknown>) => {
        const doc = row.original;
        // RS-INV-011：查看每行都有；修改与作废只在草稿上；没有删除。
        return (
          <RowActions
            label={t('erp.fields.actionsFor', { name: doc.docNo })}
            actions={[
              {
                key: 'view',
                label: t('erp.actions.view'),
                render: (
                  <Link
                    to={{
                      pathname: detailLink(def, doc),
                      search: location.search,
                    }}
                  />
                ),
              },
              doc.status === 'draft' &&
                canWrite && {
                  key: 'edit',
                  label: t('erp.actions.edit'),
                  render: (
                    <Link
                      to={{
                        pathname: `${detailLink(def, doc)}/edit`,
                        search: location.search,
                      }}
                    />
                  ),
                },
              doc.status === 'draft' &&
                canVoid && {
                  key: 'void',
                  label: t('stockDocs.void'),
                  destructive: true,
                  onClick: () => setVoidTarget(doc),
                },
            ]}
          />
        );
      },
    };
    return [
      {
        id: 'docNo',
        meta: { sticky: 'left' },
        header: t('stockDocs.columns.docNo'),
        // 首列是单号，点开单据；地址栏里的搜索与筛选带过去，回到列表时还在。
        cell: ({ row }) => (
          <RecordLink
            to={{
              pathname: detailLink(def, row.original),
              search: location.search,
            }}
          >
            {row.original.docNo}
          </RecordLink>
        ),
      },
      {
        id: 'source',
        header: t('legacyDocs.archive'),
        // 空来源按普通列规则在手机卡上省略；有旧档案时才显示徽标。
        accessorFn: (row) => row.sourceSystem ?? '',
        cell: ({ row }) => <LegacySourceBadge sourceSystem={row.original.sourceSystem} />,
      },
      {
        id: 'reason',
        header: t('stockDocs.columns.typeAndSource'),
        cell: ({ row }) => (
          <span className='flex flex-wrap items-center gap-1'>
            <TypeBadge>{t(`stockDocs.reasons.${row.original.reason}`)}</TypeBadge>
            {/* 契约的来源只有一个标识，显示不出订单号，所以不给链接。 */}
            <span className='text-muted-foreground'>
              {row.original.sourceType
                ? t(`stockDocs.source.${row.original.sourceType}`)
                : t('stockDocs.source.manual')}
            </span>
          </span>
        ),
      },
      {
        id: 'partner',
        header: t(def.kind === 'in' ? 'stockDocs.columns.receivedFrom' : 'stockDocs.columns.issuedTo'),
        cell: ({ row }) => labelOrDash(row.original.partner?.name, labelOrDash(row.original.partnerId)),
      },
      {
        id: 'itemSummary',
        header: t('stockDocs.columns.itemSummary'),
        cell: ({ row }) => {
          const items = row.original.itemSummary ?? [];
          if (items.length === 0) return '—';
          const names = items.slice(0, 3).map((one) => `${one.code} ${one.name}`);
          return (
            <span title={items.map((one) => `${one.code} ${one.name}`).join('\n')}>
              {names.join('、')}
              {items.length > 3 ? ` +${items.length - 3}` : ''}
            </span>
          );
        },
      },
      {
        id: 'createdAt',
        header: t('stockDocs.columns.createdAt'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {formatDateTime(row.original.createdAt, locale)}
          </span>
        ),
      },
      ...(priceView.can
        ? [{
            id: 'payableTotal',
            header: t(`${def.kind === 'in' ? 'purchaseOrders' : 'salesOrders'}.payableLabel`),
            // 金额在手机卡上必须带列名，不能落进无标签的 key 槽位（D-249）。
            meta: { mobile: 'field' as const },
            cell: ({ row }: CellContext<StockDocSummary, unknown>) => (
              <span className='tabular-nums'>
                {row.original.payableTotal === null || row.original.payableTotal === undefined
                  ? '—'
                  : formatAmount(row.original.payableTotal, locale)}
              </span>
            ),
          } satisfies ColumnDef<StockDocSummary>]
        : []),
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <StatusBadge
            size='sm'
            tone={row.original.status === 'posted' ? 'success' : 'neutral'}
          >
            {t(`stockDocs.status.${row.original.status}`)}
          </StatusBadge>
        ),
      },
      // 操作列每行都画：只持读权限的人至少有「查看」。
      actions,
    ];
  }, [t, locale, def, canWrite, canVoid, priceView.can, location.search]);

  const statusOptions = useMemo(
    () =>
      (['draft', 'posted', 'void'] as const).map((status) => ({
        value: status,
        label: t(`stockDocs.status.${status}`),
      })),
    [t],
  );
  const applied = Object.values(list.filters).filter(Boolean).length;
  // RS-INV-010 / 017：导出当前页单据；物品与仓库摘要只读主档名字，不取价格与联系方式。
  const exportColumns = useMemo<ExportColumn<StockDocSummary>[]>(() => [
    { key: 'docNo', label: t('stockDocs.fields.docNo'), value: (row) => row.docNo },
    {
      key: 'docType',
      label: t('stockDocs.columns.typeAndSource'),
      value: (row) => row.docType,
    },
    { key: 'docDate', label: t('stockDocs.fields.docDate'), value: (row) => row.docDate },
    { key: 'status', label: t('erp.fields.status'), value: (row) => row.status },
    { key: 'reason', label: t('stockDocs.fields.reason'), value: (row) => row.reason },
    {
      key: 'warehouses',
      label: t('orderDocs.fields.warehouse'),
      value: (row) => row.warehouses?.map((warehouse) => warehouse.name).join(' / '),
    },
    {
      key: 'itemSummary',
      label: t('orderDocs.fields.itemSummary'),
      value: (row) => row.itemSummary?.map((item) => `${item.code} ${item.name}`).join(' / '),
    },
    { key: 'remark', label: t('erp.fields.note'), value: (row) => row.remark },
  ], [t]);
  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t(`stockDocs.${def.words}.title`)}
      description={t(`stockDocs.${def.words}.description`)}
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          {canWrite ? (
            <NewButton
              to={`${def.base}/new`}
              label={t(`stockDocs.${def.words}.new`)}
            />
          ) : null}
          <ListImportExport
            kind='stockDocs'
            columns={exportColumns}
            rows={list.rows}
            canImport={importAccess.can}
            disabled={list.loading}
          />
        </div>
      }
    >
      <DataTable<StockDocSummary>
        rowLink={(row) => (skeleton ? undefined : `${detailLink(def, row.original)}${location.search}`)}
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                true,
              )
            : columns
        }
        data={
          skeleton
            ? skeletonRows<StockDocSummary>(SKELETON_ROW_COUNT)
            : list.rows
        }
        getRowId={(row, index) =>
          skeleton ? `skeleton-${index}` : row.id
        }
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        pageSize={20}
        sortableColumns={list.sortableColumns}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={skeleton ? undefined : list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('stockDocs.empty')}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('stockDocs.searchLabel')}
          />
        }
        toolbar={() => (
          <FilterToggle
            expanded={filtersOpen}
            applied={applied}
            onClick={() => setFiltersOpen((open) => !open)}
          />
        )}
        filterPanel={
          filtersOpen ? (
            <FilterRow>
              <SelectFilter
                label={t('stockDocs.filters.status')}
                value={list.filters.status ?? ''}
                options={statusOptions}
                onChange={(value) => list.setFilter('status', value)}
              />
              {/* RS-INV-009 / 016：类型（出入库原因）与新建单据用同一份字典，按方向各四种。 */}
              <SelectFilter
                label={t('stockDocs.fields.reason')}
                value={list.filters.reason ?? ''}
                options={def.reasons.map((reason) => ({
                  value: reason,
                  label: t(`stockDocs.reasons.${reason}`),
                }))}
                onChange={(value) => list.setFilter('reason', value)}
              />
              <SelectFilter
                label={t('stockDocs.filters.warehouse')}
                value={list.filters.warehouseId ?? ''}
                options={lookup.warehouses.map((one) => ({
                  value: one.id,
                  label: one.name,
                }))}
                onChange={(value) => list.setFilter('warehouseId', value)}
              />
              <SelectFilter
                label={t('stockDocs.filters.item')}
                value={list.filters.itemId ?? ''}
                options={lookup.items.map((one) => ({
                  value: one.id,
                  label: itemLabel(one),
                }))}
                onChange={(value) => list.setFilter('itemId', value)}
              />
              <SelectFilter
                label={t('stockDocs.filters.sourceType')}
                value={list.filters.sourceType ?? ''}
                options={sourceTypeOptions.map((one) => ({
                  value: one,
                  label: t(`stockDocs.source.${one}`),
                }))}
                onChange={(value) => list.setFilter('sourceType', value)}
              />
              <div className='flex w-48 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('stockDocs.filters.sourceId')}
                </span>
                <Button
                  type='button'
                  variant='outline'
                  className='justify-start overflow-hidden'
                  onClick={() => setPickingSource(true)}
                >
                  {pickedSource || t('stockDocs.filters.sourceIdPick')}
                </Button>
                {list.filters.sourceId ? (
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    onClick={() => {
                      list.setFilter('sourceId', '');
                      list.setFilter('sourceType', '');
                      setPickedSource('');
                    }}
                  >
                    {t('stockDocs.filters.clearSource')}
                  </Button>
                ) : null}
              </div>
              <DateFilter
                label={t('stockDocs.filters.from')}
                value={dateInputValue(list.filters.from ?? '')}
                onChange={(text) => list.setFilter('from', startOfDay(text))}
              />
              <DateFilter
                label={t('stockDocs.filters.to')}
                value={dateInputValue(list.filters.to ?? '')}
                onChange={(text) => list.setFilter('to', endOfDay(text))}
              />
            </FilterRow>
          ) : undefined
        }
        summary={<ResultCount count={list.total} />}
      />
      <VoidReasonDialog
        open={voidTarget !== undefined}
        summary={voidTarget?.docNo ?? ''}
        error={
          actionError ? <span role='alert'>{actionError}</span> : undefined
        }
        busy={busy}
        onCancel={() => setVoidTarget(undefined)}
        onConfirm={(reason) => {
          if (voidTarget) void runRef.current(voidTarget, reason);
        }}
      />
      <OrderPickerDialog
        def={def}
        open={pickingSource}
        onOpenChange={setPickingSource}
        onPick={(order: NarrowOrder) => {
          list.setFilter(
            'sourceType',
            def.kind === 'in' ? 'purchase_order' : 'sales_order',
          );
          list.setFilter('sourceId', order.id);
          setPickedSource(order.orderNo);
        }}
      />
      {/* 新建、详情（及其上的编辑）从这里出来。 */}
      <Outlet />
    </ListPage>
  );
}

/** 展开行里的一个日期：按本地时间的一天算，换成带时区的 ISO 串给端点。 */
function DateFilter({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
}): ReactElement {
  return (
    <div className='flex w-44 flex-col gap-1.5'>
      <span className='text-sm font-medium'>{label}</span>
      <DateField
        ariaLabel={label}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}
