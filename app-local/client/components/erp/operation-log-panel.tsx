import {
  ApiClientError,
  listStateShowsData,
  resolveListState,
} from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import {
  getCoreRowModel,
  getFilteredRowModel,
  type PaginationState,
  useReactTable,
} from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';

import { DataTablePagination } from '#components/data-table';
import { ListFeedback, ListFeedbackActions } from '#components/list-feedback';
import { RefreshIndicator } from '#components/loading';
import { Timeline, TimelineItem } from '#components/ui/timeline';
import { useListData } from '#hooks/use-list-data';

/**
 * R-079 操作记录的通用展示组件。两个读端点回的是同一份 `OperationLog`，所以单据详情
 * 与全局查询共用一条时间线，只是入口路径和正文显隐不同。
 *
 * 字段严格按服务端的 `operation-logs-schemas.ts`：只认这里列出的键，不猜没有回的值。
 * 403 / 404 时只给一句说明，不渲染任何记录内容；组件不提供改、删记录的入口。
 */
export interface OperationLogActor {
  readonly actorId: string;
  readonly actorName: string;
}

export interface OperationLogChange {
  readonly field: string;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly changed?: true;
}

export interface OperationLogChangeSummary {
  readonly changed: readonly OperationLogChange[];
}

export interface OperationLog {
  readonly id: string;
  readonly at: string;
  readonly actor: OperationLogActor;
  readonly docType: string;
  readonly docId: string | null;
  readonly docNo: string | null;
  readonly action: string;
  readonly changeSummary: unknown;
  readonly reason: string | null;
  readonly requestId: string;
}

export interface OperationLogPage {
  readonly items: readonly OperationLog[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * 变更明细里的原始字段名 → 词条键。服务端存原始键，翻译只在展示层做；
 * 映射表里没有的键原样显示，不猜词条。能复用已有域词条的就复用，缺的总数量单独补。
 */
const CHANGE_FIELD_KEYS: Readonly<Record<string, string>> = {
  status: 'purchaseRequests.filters.status',
  totalQty: 'operationLog.changeFields.totalQty',
  requestDate: 'purchaseRequests.fields.requestDate',
  departmentId: 'purchaseRequests.fields.department',
  requesterUserId: 'purchaseRequests.fields.requester',
  description: 'purchaseRequests.fields.description',
  // 订单 / 请购 / 库存 / 财务四类单据的常见字段；服务端只存原始键，展示层统一翻译。
  stockDocId: 'operationLog.changeFields.stockDocId',
  supplyId: 'operationLog.changeFields.supplyId',
  supplierId: 'operationLog.changeFields.supplierId',
  customerId: 'operationLog.changeFields.customerId',
  warehouseId: 'operationLog.changeFields.warehouseId',
  itemId: 'operationLog.changeFields.itemId',
  settlementCode: 'operationLog.changeFields.settlementCode',
  submittedAt: 'operationLog.changeFields.submittedAt',
  payableTotal: 'operationLog.changeFields.payableTotal',
  taxIncludedTotal: 'operationLog.changeFields.taxIncludedTotal',
  taxExcludedTotal: 'operationLog.changeFields.taxExcludedTotal',
  taxTotal: 'operationLog.changeFields.taxTotal',
  discountAmount: 'operationLog.changeFields.discountAmount',
  projectCode: 'operationLog.changeFields.projectCode',
  customerOrderNo: 'operationLog.changeFields.customerOrderNo',
  orderDate: 'operationLog.changeFields.orderDate',
  remark: 'operationLog.changeFields.remark',
  qty: 'operationLog.changeFields.qty',
  batchNo: 'operationLog.changeFields.batchNo',
  printStatus: 'operationLog.changeFields.printStatus',
};

/** 枚举值 → 词条键；同样未知值兜底原样显示。 */
const CHANGE_VALUE_KEYS: Readonly<Record<string, string>> = {
  draft: 'purchaseRequests.status.draft',
  approving: 'purchaseRequests.status.approving',
  ordered: 'operationLog.changeValues.ordered',
  cancelled: 'operationLog.changeValues.cancelled',
  approved: 'operationLog.changeValues.approved',
  rejected: 'operationLog.changeValues.rejected',
  void: 'operationLog.changeValues.void',
  posted: 'operationLog.changeValues.posted',
  confirmed: 'operationLog.changeValues.confirmed',
  returned: 'operationLog.changeValues.returned',
  pending: 'operationLog.changeValues.pending',
  processing: 'operationLog.changeValues.processing',
  partial: 'operationLog.changeValues.partial',
  received: 'operationLog.changeValues.received',
  shipped: 'operationLog.changeValues.shipped',
};

/** 命中映射表才翻译；没命中就把原始键或值原样还回去。 */
function localized(
  raw: string,
  keys: Readonly<Record<string, string>>,
  t: (key: string, options?: { defaultValue?: string }) => string,
): string {
  const key = keys[raw];
  return key === undefined ? raw : t(key, { defaultValue: raw });
}

/** `changeSummary` 只接受 `{ changed: [...] }`；形状不对就当没有明细，不自己造条目。 */
function changeEntries(value: unknown): readonly OperationLogChange[] {
  if (value === null || typeof value !== 'object' || !('changed' in value))
    return [];
  const changed = (value as { changed?: unknown }).changed;
  if (!Array.isArray(changed)) return [];
  return changed.filter(
    (entry): entry is OperationLogChange =>
      entry !== null &&
      typeof entry === 'object' &&
      'field' in entry &&
      typeof (entry as { field?: unknown }).field === 'string',
  );
}

/** 只把带时区的完整时间戳当时刻；`2026-11-30` 这类日期值原样显示。 */
const ISO_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/u;
/** 裸 UUID 是内部标识，不当作给人看的名字上屏。 */
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

function formatChangeTime(raw: string, locale: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Shanghai',
  }).format(date);
}

/**
 * 有值就照值显示；没有回的那一侧写破折号，不把它当成空串或 0。
 * 字符串再分三类：ISO 时刻按 Asia/Shanghai 格式化、UUID 不原样上屏、枚举走词条。
 */
function shownValue(
  value: unknown,
  asText: (raw: string) => string,
  locale: string,
  internalIdText: string,
): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') {
    if (ISO_INSTANT.test(value)) return formatChangeTime(value, locale);
    if (UUID.test(value)) return internalIdText;
    return asText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function ChangeCell({ value }: { readonly value: unknown }): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const entries = changeEntries(value);
  if (entries.length === 0)
    return <span className='text-muted-foreground'>—</span>;
  const fieldLabel = (raw: string) => localized(raw, CHANGE_FIELD_KEYS, t);
  const valueLabel = (raw: string) => localized(raw, CHANGE_VALUE_KEYS, t);
  const internalIdText = t('operationLog.changeValues.internalId');
  return (
    <ul className='flex min-w-0 flex-col gap-1'>
      {entries.map((entry) => {
        const hasBefore = Object.hasOwn(entry, 'before');
        const hasAfter = Object.hasOwn(entry, 'after');
        const before = hasBefore
          ? shownValue(entry.before, valueLabel, locale, internalIdText)
          : '—';
        const after = hasAfter
          ? shownValue(entry.after, valueLabel, locale, internalIdText)
          : '—';
        return (
          <li
            key={`${entry.field}:${before}:${after}`}
            className='wrap-anywhere'
          >
            <span className='font-medium'>{fieldLabel(entry.field)}</span>
            {hasBefore || hasAfter ? (
              <span>
                {': '}
                {before}
                {' → '}
                {after}
              </span>
            ) : (
              <span>{`: ${t('operationLog.changed')}`}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function formatAt(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

/** 一条记录就是一个时间点：动作与操作人作标题，单据号、变更明细、原因作正文。 */
function LogItem({
  entry,
  locale,
  showDocType,
  showActorId,
}: {
  readonly entry: OperationLog;
  readonly locale: string;
  readonly showDocType: boolean;
  readonly showActorId: boolean;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <TimelineItem
      data-slot='operation-log-item'
      date={formatAt(entry.at, locale)}
      title={t(`operationLog.actions.${entry.action}`, {
        defaultValue: entry.action,
      })}
      description={
        <div className='flex min-w-0 flex-col gap-1'>
          <span className='font-medium'>{entry.actor.actorName}</span>
          {showActorId ? (
            <span className='text-muted-foreground wrap-anywhere'>
              {entry.actor.actorId}
            </span>
          ) : null}
          {showDocType ? (
            <span className='text-xs text-muted-foreground'>
              {t(`operationLog.docTypes.${entry.docType}`, {
                defaultValue: entry.docType,
              })}
            </span>
          ) : null}
          <span className='wrap-anywhere'>
            {entry.docNo ?? <span className='text-muted-foreground'>—</span>}
          </span>
          <ChangeCell value={entry.changeSummary} />
          <span className='wrap-anywhere'>
            {entry.reason ?? <span className='text-muted-foreground'>—</span>}
          </span>
        </div>
      }
    />
  );
}

export interface OperationLogListProps {
  /** 已经带好 page / pageSize / 筛选条件的接口路径（不含 `/api`）。 */
  readonly path: string;
  readonly paginationState: PaginationState;
  readonly onPaginationChange: (next: PaginationState) => void;
  readonly pageSizeOptions?: readonly number[];
  /** 全局查询页才显示单据类型与账号标识；单据详情只显示姓名。 */
  readonly showDocType?: boolean;
  readonly showActorId?: boolean;
  readonly filtered?: boolean;
  readonly onClearFilters?: () => void;
}

/** 一条操作记录时间线。服务器已经按 at 倒序排好，这里照回包顺序画，不再排序。 */
export function OperationLogList({
  path,
  paginationState,
  onPaginationChange,
  pageSizeOptions = [20, 50, 100],
  showDocType = false,
  showActorId = false,
  filtered = false,
  onClearFilters,
}: OperationLogListProps): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const list = useListData<OperationLogPage>(path, { keepPreviousData: true });
  const status =
    list.error instanceof ApiClientError ? list.error.status : undefined;
  const items = list.data?.items ?? [];
  const listState = resolveListState(
    {
      data: list.data,
      error: list.error,
      isPending: list.loading && list.data === undefined,
    },
    items.length,
    filtered,
  );

  // 分页控件沿用 DataTable 的那一套，只是列表本体换成时间线。
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable<OperationLog>({
    data: [...items],
    columns: [],
    state: { pagination: paginationState },
    pageCount: Math.max(
      1,
      Math.ceil((list.data?.total ?? 0) / paginationState.pageSize),
    ),
    // 手动分页：数据换了不要自己把页号拨回第一页，否则翻页后会再读一次 page=1。
    autoResetPageIndex: false,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    onPaginationChange: (updater) => {
      const next =
        typeof updater === 'function' ? updater(paginationState) : updater;
      onPaginationChange(next);
    },
  });

  // 先授权后读内容：这两个状态码连一条记录都不画。
  if (status === 403 || status === 404) {
    return (
      <p role='alert' className='text-sm text-muted-foreground'>
        {t(status === 403 ? 'operationLog.forbidden' : 'operationLog.notFound')}
      </p>
    );
  }

  // keepPreviousData 时翻页请求期间旧记录仍在 items 里：别把它卸下再挂上，
  // 否则等待中的查询会拿到一个刚被移出文档的元素。
  const showRows =
    items.length > 0 &&
    (listStateShowsData(listState) || listState === 'loading');
  const showFeedback = !showRows || listState === 'refresh-failed';
  const clearsWithResults = filtered && onClearFilters !== undefined;
  const hasStateActions =
    (listState === 'no-results' && onClearFilters !== undefined) ||
    (clearsWithResults &&
      listState !== 'forbidden' &&
      listState !== 'unauthenticated') ||
    ((listState === 'failed' || listState === 'refresh-failed') &&
      list.reload !== undefined) ||
    listState === 'unauthenticated';
  const clearFilters = () => {
    onPaginationChange({ pageIndex: 0, pageSize: paginationState.pageSize });
    onClearFilters?.();
  };

  return (
    <div className='flex flex-col gap-4'>
      {hasStateActions ? (
        <div className='flex flex-wrap items-center gap-2'>
          <ListFeedbackActions
            state={listState}
            onClear={onClearFilters !== undefined ? clearFilters : undefined}
            filtered={clearsWithResults}
            onRetry={list.reload}
            busy={Boolean(list.loading)}
          />
        </div>
      ) : null}
      {showFeedback ? (
        <div className='rounded-lg border'>
          <ListFeedback
            state={listState}
            identity={path}
            empty={t('operationLog.empty')}
          />
        </div>
      ) : null}
      {showRows ? (
        <div className='relative'>
          <RefreshIndicator
            pending={Boolean(list.loading && listState !== 'refresh-failed')}
            identity={path}
          />
          <Timeline size='sm'>
            {items.map((entry) => (
              <LogItem
                key={entry.id}
                entry={entry}
                locale={locale}
                showDocType={showDocType}
                showActorId={showActorId}
              />
            ))}
          </Timeline>
        </div>
      ) : null}
      {showRows ? (
        <div data-slot='operation-log-footer'>
          <DataTablePagination
            table={table}
            pageSizeOptions={pageSizeOptions}
            showSelectedCount={false}
            disabled={Boolean(list.loading)}
            countPending={false}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * 单据详情里的「操作记录」页签内容：按这张单取数，服务端先按本单读动作授权。
 * `pageSize` 在 1–100 之间，与端点的入参约束一致。
 */
export function OperationLogPanel({
  docType,
  docId,
}: {
  readonly docType: string;
  readonly docId: string;
}): ReactElement {
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 20,
  });
  const path = useMemo(() => {
    const query = new URLSearchParams({
      page: String(pagination.pageIndex + 1),
      pageSize: String(pagination.pageSize),
    });
    return `operation-logs/doc/${encodeURIComponent(docType)}/${encodeURIComponent(docId)}?${query.toString()}`;
  }, [docType, docId, pagination.pageIndex, pagination.pageSize]);

  return (
    <OperationLogList
      path={path}
      paginationState={pagination}
      onPaginationChange={setPagination}
      pageSizeOptions={[20, 50, 100]}
    />
  );
}
