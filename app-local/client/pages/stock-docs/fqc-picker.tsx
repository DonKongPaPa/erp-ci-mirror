import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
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

import {
  InspectionsClient,
  type FqcReceivableInspection,
} from '../inspections/client.js';
import { INSPECTIONS_RESOURCE } from '../inspections/page-id.js';
import { WorkOrdersClient } from '../work-orders/client.js';
import type { WorkOrder } from '../work-orders/model.js';

/**
 * R-070 加片二：仓管建完工入库单时先选工单，再取这张工单的 FQC 可入库检验单。
 * 两步都只读窄数据：工单只列单号，FQC 只列单号、日期与尚可入库数量，
 * 没有备注、检验人、单价、工价或联系方式。
 */
export function FqcPickerDialog({
  open,
  onOpenChange,
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (
    inspection: FqcReceivableInspection,
    workOrderId: string,
  ) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const inspections = useMemo(() => new InspectionsClient(api), [api]);
  const workOrders = useMemo(() => new WorkOrdersClient(api), [api]);
  const may = useCan({
    resource: INSPECTIONS_RESOURCE,
    action: 'fqcReceiveView',
  });
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [orders, setOrders] = useState<readonly WorkOrder[]>([]);
  const [pickedOrder, setPickedOrder] = useState<string>('');
  const [rows, setRows] = useState<readonly FqcReceivableInspection[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open || !may.can) return;
    const controller = new AbortController();
    workOrders
      .list({ page: 1, pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) {
          setError(undefined);
          setOrders(page.items);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setOrders([]);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => controller.abort();
  }, [open, may.can, workOrders]);

  useEffect(() => {
    if (!open || !may.can || !pickedOrder) return;
    const controller = new AbortController();
    inspections
      .fqcReceivable({ workOrderId: pickedOrder, q: query || undefined, page: 1, pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) {
          setError(undefined);
          setRows(page.items);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => controller.abort();
  }, [open, may.can, pickedOrder, query, inspections]);

  const orderColumns = useMemo<ColumnDef<WorkOrder>[]>(
    () => [
      {
        id: 'docNo',
        header: t('workOrders.fields.docNo'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>{row.original.docNo}</span>
        ),
      },
      {
        id: 'pick',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => (
          <Button
            size='sm'
            variant='outline'
            aria-label={t('stockDocs.pickWorkOrderGo', { docNo: row.original.docNo })}
            onClick={() => {
              setPickedOrder(row.original.id);
              setRows([]);
            }}
          >
            {t('stockDocs.pick')}
          </Button>
        ),
      },
    ],
    [t],
  );

  const fqcColumns = useMemo<ColumnDef<FqcReceivableInspection>[]>(
    () => [
      {
        id: 'docNo',
        header: t('stockDocs.pickInspectionDocNo'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>{row.original.docNo}</span>
        ),
      },
      {
        id: 'inspectionDate',
        header: t('stockDocs.pickInspectionDate'),
        cell: ({ row }) => row.original.inspectionDate,
      },
      {
        id: 'remaining',
        header: t('stockDocs.pickInspectionRemaining'),
        cell: ({ row }) =>
          row.original.lines.reduce(
            (sum, line) => sum + Math.max(0, line.remainQty),
            0,
          ),
      },
      {
        id: 'pick',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => (
          <Button
            size='sm'
            variant='outline'
            aria-label={t('stockDocs.pickFqc', { docNo: row.original.docNo })}
            onClick={() => {
              onPick(row.original, pickedOrder);
              onOpenChange(false);
            }}
          >
            {t('stockDocs.pick')}
          </Button>
        ),
      },
    ],
    [t, onPick, onOpenChange, pickedOrder],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-4xl'>
        <DialogHeader>
          <DialogTitle>{t('stockDocs.pickWorkOrder')}</DialogTitle>
          <DialogDescription>{t('stockDocs.pickWorkOrderHint')}</DialogDescription>
        </DialogHeader>
        {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
        {!may.can ? (
          <p role='status' className='text-sm text-muted-foreground'>
            {t('erp.errors.denied')}
          </p>
        ) : (
          <>
            <DataTable<WorkOrder>
              columns={orderColumns}
              data={orders}
              getRowId={(row) => row.id}
              pagination={false}
              showSelectedCount={false}
              sortableColumns={[]}
              emptyMessage={t('stockDocs.noWorkOrdersToPick')}
            />
            {pickedOrder ? (
              <>
                <FeedbackForm
                  onSubmit={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setQuery(q.trim());
                  }}
                  className='flex gap-2'
                >
                  <Input
                    aria-label={t('stockDocs.pickInspectionSearch')}
                    placeholder={t('stockDocs.pickInspectionSearch')}
                    value={q}
                    onChange={(event) => setQ(event.target.value)}
                  />
                  <Button type='submit' variant='outline'>
                    {t('erp.list.filters')}
                  </Button>
                </FeedbackForm>
                <DataTable<FqcReceivableInspection>
                  columns={fqcColumns}
                  data={rows}
                  getRowId={(row) => row.id}
                  pagination={false}
                  showSelectedCount={false}
                  sortableColumns={[]}
                  emptyMessage={t('stockDocs.noFqcToPick')}
                />
              </>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
