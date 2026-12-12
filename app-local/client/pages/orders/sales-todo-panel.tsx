import {
  ApiClientError,
  resolveListState,
  useApiClient,
  useToaster,
} from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useMemo, useState, type FormEvent, type ReactElement } from 'react';

import { ActionGlyph } from '#components/action-glyph';
import { FeedbackForm } from '#components/feedback-form';
import { DateField } from '#components/erp/date-field';
import { errorText } from '#components/erp/messages';
import { personChoices, usePersonOptions } from '#components/erp/options';
import { PendingButton } from '#components/pending-button';
import { DataTable } from '#components/data-table';
import { Button } from '#components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '#components/ui/dialog';
import { Empty, EmptyHeader, EmptyTitle } from '#components/ui/empty';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';
import { useListData } from '#hooks/use-list-data';

import { formatDateTime } from './model.js';
import {
  OrderReviewsClient,
  REVIEW_FACTORS,
  type OrderReview,
  type ReviewFactor,
} from './review-client.js';
import { type ReviewAccess } from './review-access.js';

interface FactorDraft {
  readonly conclusion: string;
  readonly note: string;
}

const emptyFactors = (): Record<ReviewFactor, FactorDraft> => ({
  man: { conclusion: '', note: '' },
  machine: { conclusion: '', note: '' },
  material: { conclusion: '', note: '' },
  method: { conclusion: '', note: '' },
  environment: { conclusion: '', note: '' },
});

/**
 * RS-SAL-023 / RS-PUR-023：订单详情的待办事项页签，销售与采购共用这一份。
 * 只读 R-064 已有的 order-reviews 端点：`mine=true` 由服务端换成当前评审人，
 * `status=pending` 换成 submitted（提交未确认）；不建新端点、新表。
 * 添加待办走既有 POST /order-reviews，完成日期走既有 POST /:id/confirm。
 * `kind` 决定来源单据落在哪张订单表；销售侧请求体保持老形状，行为不变。
 */
export function SalesTodoPanel({
  orderId,
  kind,
  access,
}: {
  readonly orderId: string;
  readonly kind: 'sales' | 'purchase';
  readonly access: ReviewAccess;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new OrderReviewsClient(api), [api]);
  const people = usePersonOptions(access.personOptions && access.create);

  const path = useMemo(() => {
    const query = new URLSearchParams({
      salesOrderId: orderId,
      ...(kind === 'purchase' ? { kind: 'purchase' } : {}),
      mine: 'true',
      status: 'pending',
      pageSize: '100',
    });
    return `order-reviews?${query.toString()}`;
  }, [orderId, kind]);
  const list = useListData<{ items: readonly OrderReview[]; total: number }>(path, {
    active: access.view && !access.pending,
  });
  const denied = list.error instanceof ApiClientError && list.error.status === 403;
  const items = denied ? [] : (list.data?.items ?? []);

  const [creating, setCreating] = useState(false);
  const [reviewer, setReviewer] = useState('');
  const [factors, setFactors] = useState<Record<ReviewFactor, FactorDraft>>(emptyFactors);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [dates, setDates] = useState<Record<string, string>>({});

  const openCreate = (): void => {
    setReviewer('');
    setFactors(emptyFactors());
    setActionError(undefined);
    setCreating(true);
  };

  const create = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const missing = REVIEW_FACTORS.some((factor) => factors[factor].conclusion.trim() === '');
    if (missing || reviewer === '') {
      setActionError(t('orderReviews.factorsIncomplete'));
      return;
    }
    setBusy(true);
    setActionError(undefined);
    try {
      await client.create({
        kind,
        orderId,
        reviewerUserId: reviewer,
        lines: REVIEW_FACTORS.map((factor) => ({
          factor,
          conclusion: factors[factor].conclusion.trim(),
          ...(factors[factor].note.trim() === '' ? {} : { note: factors[factor].note.trim() }),
        })),
      });
      setCreating(false);
      toaster.show({ type: 'success', title: t('salesOrders.todo.created') });
      list.reload();
    } catch (cause) {
      setActionError(errorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const saveDate = useCallback(async (row: OrderReview): Promise<void> => {
    const value = dates[row.id] ?? '';
    if (value === '') return;
    setBusy(true);
    setActionError(undefined);
    try {
      await client.confirm(row.id, value);
      toaster.show({ type: 'success', title: t('salesOrders.todo.saved') });
      list.reload();
    } catch (cause) {
      setActionError(errorText(cause, t));
    } finally {
      setBusy(false);
    }
  }, [client, dates, list, t, toaster]);

  const columns = useMemo<ColumnDef<OrderReview>[]>(() => [
    {
      id: 'reviewer',
      header: t('salesOrders.todo.reviewer'),
      cell: ({ row }) => row.original.reviewer.name,
    },
    {
      id: 'reviewedAt',
      header: t('salesOrders.ledger.date'),
      cell: ({ row }) => formatDateTime(row.original.reviewedAt, locale),
    },
    {
      id: 'status',
      header: t('salesOrders.ledger.status'),
      cell: ({ row }) => t(`orderReviews.status.${row.original.status}`),
    },
    {
      id: 'confirmedDeliveryDate',
      header: t('salesOrders.todo.date'),
      cell: ({ row }) => {
        const done = row.original.confirmedDeliveryDate;
        if (done !== null || !access.confirm) return done ?? '—';
        return (
          <div className='flex flex-wrap items-center gap-2'>
            <DateField
              ariaLabel={t('salesOrders.todo.date')}
              value={dates[row.original.id] ?? ''}
              onChange={(value) => setDates((old) => ({ ...old, [row.original.id]: value }))}
            />
            <PendingButton
              busy={busy}
              action='review'
              onClick={() => void saveDate(row.original)}
            >
              {t('salesOrders.todo.saveDate')}
            </PendingButton>
          </div>
        );
      },
    },
  ], [t, locale, access.confirm, dates, busy, saveDate]);

  const listState = resolveListState(
    {
      data: denied ? undefined : list.data,
      error: denied ? undefined : list.error,
      isPending: access.view && list.loading && list.data === undefined,
    },
    items.length,
    false,
  );

  return (
    <section data-testid='sales-todo-panel' className='flex flex-col gap-4'>
      {access.create && !access.pending ? (
        <div className='flex flex-wrap items-center gap-2'>
          <Button onClick={openCreate}>
            <ActionGlyph action='create' />
            {t('salesOrders.todo.add')}
          </Button>
        </div>
      ) : null}
      {actionError !== undefined && !creating ? (
        <p role='alert' className='text-sm text-destructive'>
          {actionError}
        </p>
      ) : null}
      {!access.view || denied ? (
        <Empty className='min-h-24 flex-row gap-2'>
          <EmptyHeader>
            <EmptyTitle>{t('salesOrders.todo.empty')}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <DataTable<OrderReview>
          columns={columns}
          data={items}
          getRowId={(row) => row.id}
          pagination={false}
          showSelectedCount={false}
          sortableColumns={[]}
          loading={list.loading}
          loadingIdentity={path}
          listState={listState}
          onRetry={list.reload}
          emptyMessage={t('salesOrders.todo.empty')}
        />
      )}
      <Dialog open={creating} onOpenChange={(open) => { if (!open && !busy) setCreating(false); }}>
        <DialogContent data-testid='sales-todo-create-dialog'>
          <FeedbackForm onSubmit={(event) => void create(event)}>
            <DialogHeader>
              <DialogTitle>{t('salesOrders.todo.createTitle')}</DialogTitle>
            </DialogHeader>
            <div className='flex flex-col gap-1'>
              <Label htmlFor='sales-todo-reviewer'>{t('orderReviews.reviewer')}</Label>
              <Select value={reviewer || null} onValueChange={(value) => setReviewer(String(value ?? ''))}>
                <SelectTrigger
                  id='sales-todo-reviewer'
                  aria-label={t('orderReviews.reviewer')}
                >
                  <SelectValue placeholder={t('orderReviews.chooseReviewer')} />
                </SelectTrigger>
                <SelectContent>
                  {personChoices(people.items).map((person) => (
                    <SelectItem key={person.value} value={person.value}>
                      {person.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {REVIEW_FACTORS.map((factor) => (
              <div key={factor} className='flex flex-col gap-1'>
                <Label htmlFor={`sales-todo-${factor}`}>
                  {t(`orderReviews.factor.${factor}`)}
                </Label>
                <Textarea
                  id={`sales-todo-${factor}`}
                  aria-label={t(`orderReviews.factor.${factor}`)}
                  value={factors[factor].conclusion}
                  onChange={(event) =>
                    setFactors((old) => ({
                      ...old,
                      [factor]: { ...old[factor], conclusion: event.target.value },
                    }))
                  }
                />
                <Input
                  aria-label={t('orderReviews.note')}
                  placeholder={t('orderReviews.note')}
                  value={factors[factor].note}
                  onChange={(event) =>
                    setFactors((old) => ({
                      ...old,
                      [factor]: { ...old[factor], note: event.target.value },
                    }))
                  }
                />
              </div>
            ))}
            {actionError !== undefined ? (
              <p role='alert' className='text-sm text-destructive'>
                {actionError}
              </p>
            ) : null}
            <DialogFooter>
              <Button type='button' variant='outline' onClick={() => setCreating(false)}>
                {t('orderReviews.cancel')}
              </Button>
              <PendingButton type='submit' busy={busy} action='create'>
                {t('salesOrders.todo.submit')}
              </PendingButton>
            </DialogFooter>
          </FeedbackForm>
        </DialogContent>
      </Dialog>
    </section>
  );
}
