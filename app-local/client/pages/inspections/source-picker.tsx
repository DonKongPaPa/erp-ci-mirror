import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { FeedbackForm } from '#components/feedback-form';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';

import { InspectionsClient } from './client.js';

/** 用户选中的来源单据：表单只存 id，显示的是单号。 */
export interface SourcePick {
  readonly id: string;
  readonly docNo: string;
}

type SourceScene = 'ipqc' | 'fqc' | 'oqc';
interface Row {
  readonly id: string;
  readonly docNo: string;
  readonly docDate: string;
  readonly status: string;
  readonly meta: string;
}

/**
 * 新建检验单按场景选上游单据。三个端点都是窄读：只有认单需要的字段，
 * 不回金额、联系人与地址；选中后交给表单存 id、显示单号。
 */
export function InspectionSourcePickerDialog({
  scene,
  open,
  onOpenChange,
  onPick,
}: {
  readonly scene: SourceScene;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (source: SourcePick) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new InspectionsClient(api), [api]);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<readonly Row[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const options = { q: query, page: 1, pageSize: 100 };
    const read = scene === 'ipqc'
      ? client.sourceWorkOrders(options).then((page) => page.items.map((item) => ({
        id: item.id,
        docNo: item.docNo,
        docDate: '',
        status: item.status,
        meta: `${item.product.code} ${item.product.name}`.trim(),
      })))
      : scene === 'fqc'
        ? client.sourceProductionReceipts(options).then((page) => page.items.map((item) => ({
          id: item.id,
          docNo: item.docNo,
          docDate: item.docDate,
          status: '',
          meta: item.warehouseName,
        })))
        : client.sourceSalesIssues(options).then((page) => page.items.map((item) => ({
          id: item.id,
          docNo: item.docNo,
          docDate: item.docDate,
          status: '',
          meta: item.customerName ?? '',
        })));
    read
      .then((items) => {
        if (!controller.signal.aborted) {
          setError(undefined);
          setRows(items);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => controller.abort();
  }, [open, scene, client, query]);

  const metaLabel = scene === 'ipqc'
    ? t('inspections.pickSourceColumns.product')
    : scene === 'fqc'
      ? t('inspections.pickSourceColumns.warehouse')
      : t('inspections.pickSourceColumns.customer');
  const columns = useMemo<ColumnDef<Row>[]>(() => {
    const cols: ColumnDef<Row>[] = [
      {
        id: 'docNo',
        header: t('inspections.fields.docNo'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>{row.original.docNo}</span>
        ),
      },
      {
        id: 'meta',
        header: metaLabel,
        cell: ({ row }) => row.original.meta || '—',
      },
      {
        id: 'pick',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => (
          <Button
            size='sm'
            variant='outline'
            aria-label={t('inspections.pickSource', { docNo: row.original.docNo })}
            onClick={() => {
              onPick({ id: row.original.id, docNo: row.original.docNo });
              onOpenChange(false);
            }}
          >
            {t('inspections.pick')}
          </Button>
        ),
      },
    ];
    if (scene === 'ipqc') {
      cols.splice(2, 0, {
        id: 'status',
        header: t('inspections.pickSourceColumns.status'),
        cell: ({ row }) => row.original.status,
      });
    } else {
      cols.splice(1, 0, {
        id: 'docDate',
        header: t('inspections.pickSourceColumns.docDate'),
        cell: ({ row }) => row.original.docDate,
      });
    }
    return cols;
  }, [t, scene, metaLabel, onPick, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-4xl'>
        <DialogHeader>
          <DialogTitle>{t('inspections.pickSourceTitle')}</DialogTitle>
          <DialogDescription>{t('inspections.pickSourceHint')}</DialogDescription>
        </DialogHeader>
        <FeedbackForm
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(q.trim());
          }}
          className='flex gap-2'
        >
          <Input
            aria-label={t('inspections.pickSourceSearch')}
            placeholder={t('inspections.pickSourceSearch')}
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
          <Button type='submit' variant='outline'>
            {t('erp.list.filters')}
          </Button>
        </FeedbackForm>
        {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
        <DataTable<Row>
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          pagination={false}
          showSelectedCount={false}
          sortableColumns={[]}
          emptyMessage={t('inspections.noSourcesToPick')}
        />
      </DialogContent>
    </Dialog>
  );
}
