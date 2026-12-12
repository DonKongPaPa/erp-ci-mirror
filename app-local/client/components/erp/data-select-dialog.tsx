/**
 * 单据表单里的「会增长的档案」选择器（R-120 ①⑧，2026-12-04 用户反馈）。
 *
 * 与内联下拉的区别：弹窗里是服务端搜索 + 分页的 DataTable，右侧能看选中行的摘要，
 * 确认后才回填。q 随 page/pageSize 发到端点，由端点过滤；不在浏览器里过滤预加载的全量。
 * 仓库、项目、物料、往来单位共用这一层外壳，不为每个字段再写一份弹窗。
 */
import type { ColumnDef } from '@tanstack/react-table';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';

import { DataTable } from '#components/data-table';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';

import { useOptionPage } from './options.js';

export interface DataSelectColumn<T> {
  readonly id: string;
  readonly header: string;
  readonly cell: (row: T) => ReactNode;
}

export interface DataSelectDialogProps<T> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  /** 列表端点，q / page / pageSize 由这一层追加。 */
  readonly path: string;
  readonly columns: readonly DataSelectColumn<T>[];
  readonly getRowId: (row: T) => string;
  readonly rowLabel: (row: T) => string;
  /** 当前字段的值：老单据引用了停用项时也要列在结果最前，不能只剩裸标识。 */
  readonly known?: T | null;
  readonly searchLabel: string;
  readonly emptyMessage: string;
  readonly onPick: (row: T) => void;
}

export function DataSelectDialog<T>({
  open,
  onOpenChange,
  title,
  description,
  path,
  columns,
  getRowId,
  rowLabel,
  known,
  searchLabel,
  emptyMessage,
  onPick,
}: DataSelectDialogProps<T>): ReactElement {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const page = useOptionPage<T>(path, open, 100, q);

  const rows = useMemo<readonly T[]>(() => {
    const items = [...(page.items ?? [])];
    if (known && !items.some((row) => getRowId(row) === getRowId(known))) {
      items.unshift(known);
    }
    return items;
  }, [page.items, known, getRowId]);

  const selected = rows.find((row) => getRowId(row) === selectedId);
  const tableColumns = useMemo<ColumnDef<T>[]>(
    () =>
      columns.map((column) => ({
        id: column.id,
        header: column.header,
        cell: ({ row }) => column.cell(row.original),
      })),
    [columns],
  );

  const close = (next: boolean): void => {
    if (!next) {
      setQ('');
      setSelectedId('');
    }
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      {/* DialogContent 自带视口上限，这里只锁定头尾、让中间列表自己滚。 */}
      <DialogContent className='flex flex-col overflow-hidden sm:max-w-4xl'>
        <DialogHeader className='shrink-0'>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <div className='-mx-6 min-h-0 flex-1 overflow-y-auto px-6'>
          <div className='grid gap-4 md:grid-cols-[2fr_1fr]'>
            <DataTable<T>
              columns={tableColumns}
              data={rows}
              getRowId={getRowId}
              onRowClick={(row) => setSelectedId(getRowId(row.original))}
              showSelectedCount={false}
              sortableColumns={[]}
              pageSize={10}
              loading={page.loading}
              onRetry={page.reload}
              emptyMessage={emptyMessage}
              search={
                <Input
                  aria-label={searchLabel}
                  placeholder={searchLabel}
                  value={q}
                  onChange={(event) => setQ(event.currentTarget.value)}
                />
              }
            />
            <div className='rounded-lg border p-3' data-slot='data-select-detail'>
              <p className='mb-2 text-sm font-medium text-muted-foreground'>
                {selected ? rowLabel(selected) : t('erp.partyPick.emptyDetail')}
              </p>
              {selected ? (
                <dl className='flex flex-col gap-2 text-sm'>
                  {columns.map((column) => (
                    <div key={column.id} className='flex flex-col gap-0.5'>
                      <dt className='text-xs text-muted-foreground'>
                        {column.header}
                      </dt>
                      <dd className='break-words'>{column.cell(selected)}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className='text-sm text-muted-foreground'>
                  {t('erp.partyPick.emptyDetail')}
                </p>
              )}
            </div>
          </div>
        </div>
        <DialogFooter className='shrink-0'>
          <Button variant='outline' onClick={() => close(false)}>
            {t('actions.cancel')}
          </Button>
          <Button
            disabled={selected === undefined}
            onClick={() => {
              if (selected) {
                onPick(selected);
                close(false);
              }
            }}
          >
            {t('erp.partyPick.pick')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
