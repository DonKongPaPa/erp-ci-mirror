import type { ListState } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef, Row } from '@tanstack/react-table';
import { Search } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { ProductUnitsClient, type TraceByBatchRow } from './client.js';

interface ItemOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

const SELECT_CONTENT_CLASS =
  'w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal';

function toneOf(status: string): 'info' | 'warning' | 'success' | 'neutral' {
  if (status === 'generated') return 'info';
  if (status === 'reported') return 'warning';
  if (status === 'received') return 'success';
  return 'neutral';
}

/**
 * R-006 反向追溯：按领料批次反查用料的工单，再列这些工单下的全部成品。
 * 领料按工单记、不按单台记，所以答不了「这一台用的是哪一批」；文案把粒度写明。
 * 权限由页面按 workOrders.view 与 inventory.stockView 两个读动作裁，端点只回五列。
 */
export function TraceByBatchPanel({
  client,
  items,
}: {
  readonly client: ProductUnitsClient;
  readonly items: readonly ItemOption[];
}): ReactElement {
  const { t } = useTranslation();
  const [itemId, setItemId] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const [rows, setRows] = useState<readonly TraceByBatchRow[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<ListState>('ready');
  const [error, setError] = useState<string>();
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);

  const search = async (): Promise<void> => {
    const batch = batchNo.trim();
    if (itemId === '' || batch === '') {
      setError(t('productUnits.traceBatch.invalid'));
      return;
    }
    setBusy(true);
    setSearched(true);
    setState('loading');
    setError(undefined);
    try {
      const page = await client.traceByBatch({
        itemId, batchNo: batch, page: 1, pageSize: 20,
      });
      setRows(page.items);
      setTotal(page.total);
      setState('ready');
    } catch {
      setRows([]);
      setTotal(0);
      setState('failed');
      setError(t('productUnits.traceBatch.error'));
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<TraceByBatchRow>[]>(() => [
    {
      id: 'unitCode',
      header: t('productUnits.traceBatch.columns.code'),
      cell: ({ row }) => (
        <span className='font-medium break-words tabular-nums'>
          {row.original.unitCode}
        </span>
      ),
    },
    {
      id: 'workOrderNo',
      header: t('productUnits.traceBatch.columns.workOrder'),
      cell: ({ row }) => <span>{row.original.workOrderNo ?? '—'}</span>,
    },
    {
      id: 'status',
      header: t('productUnits.traceBatch.columns.status'),
      cell: ({ row }) => (
        <StatusBadge size='sm' tone={toneOf(row.original.status)}>
          {t(`productUnits.status.${row.original.status}`)}
        </StatusBadge>
      ),
    },
    {
      id: 'batchNo',
      header: t('productUnits.traceBatch.columns.batchNo'),
      cell: ({ row }) => <span className='break-words'>{row.original.batchNo ?? '—'}</span>,
    },
  ], [t]);

  // 手机卡片只放关键字段，和桌面表格同一套状态与空态。
  const renderCard = (row: Row<TraceByBatchRow>): ReactElement => {
    const unit = row.original;
    return (
      <article aria-label={unit.unitCode} className='flex flex-col gap-1 text-sm'>
        <span className='font-medium break-words tabular-nums'>{unit.unitCode}</span>
        <span className='text-muted-foreground'>{unit.workOrderNo ?? '—'}</span>
        <span className='break-words'>{unit.batchNo ?? '—'}</span>
        <StatusBadge size='sm' tone={toneOf(unit.status)}>
          {t(`productUnits.status.${unit.status}`)}
        </StatusBadge>
      </article>
    );
  };

  return (
    <section className='flex flex-col gap-3 rounded-lg border border-border bg-card p-4'>
      <div className='flex flex-col gap-1'>
        <h2 className='text-sm font-medium'>{t('productUnits.traceBatch.title')}</h2>
        <p className='text-sm text-muted-foreground'>
          {t('productUnits.traceBatch.description')}
        </p>
      </div>
      <div className='flex flex-wrap items-end gap-2'>
        <label className='flex min-w-48 flex-1 flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('productUnits.traceBatch.item')}
          </span>
          <Select value={itemId} onValueChange={(value) => setItemId(value ?? '')}>
            <SelectTrigger aria-label={t('productUnits.traceBatch.item')}>
              <SelectValue placeholder={t('productUnits.traceBatch.itemPlaceholder')} />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {items.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {[item.code, item.name].filter(Boolean).join(' ')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <label className='flex min-w-48 flex-1 flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('productUnits.traceBatch.batchNo')}
          </span>
          <Input
            aria-label={t('productUnits.traceBatch.batchNo')}
            placeholder={t('productUnits.traceBatch.batchPlaceholder')}
            value={batchNo}
            onChange={(event) => setBatchNo(event.target.value)}
          />
        </label>
        <Button disabled={busy} onClick={() => void search()}>
          <Search data-icon='inline-start' aria-hidden='true' />
          {t('productUnits.traceBatch.action')}
        </Button>
      </div>
      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : null}
      {searched ? (
        <DataTable<TraceByBatchRow>
          columns={columns}
          data={rows}
          getRowId={(row) => row.unitCode}
          manualPagination
          rowCount={total}
          pagination={false}
          loading={state === 'loading'}
          listState={state}
          onRetry={() => void search()}
          emptyMessage={t('productUnits.traceBatch.empty')}
          renderCard={renderCard}
          showSelectedCount={false}
          getColumnLabel={(column) =>
            typeof column.columnDef.header === 'string'
              ? column.columnDef.header
              : column.id
          }
        />
      ) : null}
    </section>
  );
}
