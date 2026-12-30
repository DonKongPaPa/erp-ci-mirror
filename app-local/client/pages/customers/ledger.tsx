import { useTranslation } from '@nocobase/i18n/client';
import type { Row } from '@tanstack/react-table';
import { useState, type ReactElement, type ReactNode } from 'react';

import { useListData } from '#hooks/use-list-data';
import { DataTable } from '#components/data-table';
import type { EntityPage } from '#components/erp/list-state';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '#components/ui/empty';
import { LockIcon } from 'lucide-react';

import { LEDGER_PAGE_SIZE } from './ledger-model.js';

/** 页签自己管页码（不写地址栏：抽屉上的页签不是独立视图）；没有权限时不发请求。 */
function useLedgerPage<T>(path: string, enabled: boolean) {
  const [pageIndex, setPageIndex] = useState(0);
  const request = useListData<EntityPage<T>>(
    `${path}${path.includes('?') ? '&' : '?'}page=${pageIndex + 1}&pageSize=${LEDGER_PAGE_SIZE}`,
    { active: enabled },
  );
  return {
    pageIndex,
    setPageIndex,
    page: enabled ? request.data : undefined,
    error: enabled ? request.error : undefined,
  };
}

/** 一页只读表的三态：没有权限 → 空态；加载中 → 骨架；出错 → 一行说明；空 → 暂无记录。 */
export function LedgerTable<T>({
  path, enabled, columns, rowId, renderCard, columnLabels, rowLink,
}: {
  readonly path: string;
  readonly enabled: boolean;
  readonly columns: readonly import('@tanstack/react-table').ColumnDef<T, unknown>[];
  readonly rowId: (row: T) => string;
  readonly renderCard: (row: Row<T>) => ReactNode;
  readonly columnLabels: Readonly<Record<string, string>>;
  readonly rowLink?: (row: Row<T>) => string | undefined;
}): ReactElement {
  const { t } = useTranslation();
  const { pageIndex, setPageIndex, page, error } = useLedgerPage<T>(path, enabled);
  if (!enabled) return <LedgerNotice icon='lock'>{t('customers.ledger.noPermission')}</LedgerNotice>;
  if (page === undefined) {
    if (error !== undefined) return <LedgerNotice>{t('customers.ledger.loadFailed')}</LedgerNotice>;
    return <p role='status'>{t('status.loading')}</p>;
  }
  return (
    <DataTable<T>
      rowLink={rowLink}
      columns={[...columns]}
      data={page.items}
      getRowId={rowId}
      manualPagination
      rowCount={page.total}
      paginationState={{ pageIndex: pageIndex, pageSize: LEDGER_PAGE_SIZE }}
      onPaginationChange={(next) => {
        const value = typeof next === 'function' ? next({ pageIndex: pageIndex, pageSize: LEDGER_PAGE_SIZE }) : next;
        setPageIndex(value.pageIndex);
      }}
      pageSizeOptions={[10, 20, 50]}
      pageSize={LEDGER_PAGE_SIZE}
      sortableColumns={[]}
      showSelectedCount={false}
      getColumnLabel={(column) => columnLabels[column.id] ?? column.id}
      emptyMessage={t('customers.ledger.empty')}
      renderCard={renderCard}
    />
  );
}

function LedgerNotice({ icon, children }: {
  readonly icon?: 'lock'; readonly children: ReactNode;
}): ReactElement {
  return (
    <Empty className='min-h-24 border border-dashed'>
      <EmptyHeader>
        {icon === 'lock' ? (
          <EmptyMedia variant='icon'><LockIcon aria-hidden='true' /></EmptyMedia>
        ) : null}
        <EmptyTitle className='text-sm'>{children}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}
