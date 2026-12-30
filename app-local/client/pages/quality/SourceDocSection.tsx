import { ApiClientError } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { Loader2, Search } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

import { LinesTable } from '#components/erp/document';
import { DetailFields, DetailSection } from '#components/erp/detail';
import { StatusBadge } from '#components/status-badge';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { qtyText } from '../../lib/format.js';
import { SALES } from '../orders/kinds.js';
import {
  QualityClient,
  type QualitySourceDoc,
  type QualitySourceDocType,
  type QualitySourceOrderLine,
  type QualitySourceReturnLine,
  type QualityTicket,
} from './client.js';

type QueryType = QualitySourceDocType | 'purchase_order';

const QUERY_TYPES: readonly QueryType[] = [
  'sales_order',
  'receivable_recon',
  'sales_return',
  'purchase_order',
];

const isSupported = (value: string): value is QualitySourceDocType =>
  value === 'sales_order' ||
  value === 'receivable_recon' ||
  value === 'sales_return';

const isPermissionDenied = (error: unknown): boolean =>
  error instanceof ApiClientError &&
  (error.status === 403 ||
    error.reason === 'AUTHORIZATION_DENIED' ||
    error.reason === 'READ_FORBIDDEN');

/**
 * R-003：工单详情里的只读来源单据摘要。
 *
 * 工单从反馈转来（有 sourceMessageId）时读那张反馈的 bizDocType / bizDocNo 再查；
 * 没有来源时给类型下拉 + 单号输入 + 查询，不落库。采购订单本片不做查询，显示一句
 * 说明。只显示业务字段：金额、经办人、联系人、电话、地址、内部编号都不出现。
 */
export function SourceDocSection({
  ticket,
  client,
}: {
  readonly ticket: Pick<QualityTicket, 'sourceMessageId'>;
  readonly client: QualityClient;
}): ReactElement {
  const { t } = useTranslation();
  const formId = useId();
  const [feedbackPhase, setFeedbackPhase] = useState<
    'idle' | 'loading' | 'ready' | 'unsupported' | 'empty' | 'error'
  >(ticket.sourceMessageId === null ? 'idle' : 'loading');
  const [feedbackError, setFeedbackError] = useState<string>();
  const [queryType, setQueryType] = useState<QueryType>('sales_order');
  const [docNo, setDocNo] = useState('');
  const [querying, setQuerying] = useState(false);
  const [outcome, setOutcome] = useState<
    'idle' | 'notFound' | 'unsupported' | 'forbidden' | 'failed'
  >('idle');
  const [summary, setSummary] = useState<QualitySourceDoc | undefined>();

  const lookup = useCallback(
    async (type: QualitySourceDocType, no: string): Promise<void> => {
      setQuerying(true);
      setSummary(undefined);
      setOutcome('idle');
      try {
        const result = await client.sourceDoc(type, no);
        if (result === null) setOutcome('notFound');
        else setSummary(result);
      } catch (error) {
        setOutcome(isPermissionDenied(error) ? 'forbidden' : 'failed');
      } finally {
        setQuerying(false);
      }
    },
    [client],
  );

  useEffect(() => {
    let active = true;
    if (ticket.sourceMessageId === null) {
      return () => {
        active = false;
      };
    }
    client.feedbackSourceDoc(ticket.sourceMessageId).then(
      (doc) => {
        if (!active) return;
        if (doc.bizDocType === 'purchase_order') {
          setFeedbackPhase('unsupported');
          return;
        }
        if (
          doc.bizDocType === null ||
          doc.bizDocNo === null ||
          doc.bizDocNo.trim() === '' ||
          !isSupported(doc.bizDocType)
        ) {
          setFeedbackPhase('empty');
          return;
        }
        setFeedbackPhase('ready');
        void lookup(doc.bizDocType, doc.bizDocNo);
      },
      (error: unknown) => {
        if (!active) return;
        setFeedbackError(
          isPermissionDenied(error)
            ? t('quality.sourceDoc.forbidden')
            : t('quality.sourceDoc.feedbackLoadFailed'),
        );
        setFeedbackPhase('error');
      },
    );
    return () => {
      active = false;
    };
  }, [client, lookup, t, ticket.sourceMessageId]);

  const submitManual = (event: FormEvent): void => {
    event.preventDefault();
    const no = docNo.trim();
    if (no.length === 0) return;
    if (queryType === 'purchase_order') {
      setSummary(undefined);
      setQuerying(false);
      setOutcome('unsupported');
      return;
    }
    void lookup(queryType, no);
  };

  const outcomeView: ReactNode = querying ? (
    <p
      role='status'
      className='flex items-center gap-2 text-xs text-muted-foreground'
    >
      <Loader2 className='size-4 animate-spin' />
      {t('quality.sourceDoc.searching')}
    </p>
  ) : outcome === 'notFound' ? (
    <p role='status' className='text-sm text-muted-foreground'>
      {t('quality.sourceDoc.notFound')}
    </p>
  ) : outcome === 'unsupported' ? (
    <p role='status' className='text-sm text-muted-foreground'>
      {t('quality.sourceDoc.purchaseUnsupported')}
    </p>
  ) : outcome === 'forbidden' ? (
    <Alert variant='destructive' role='alert'>
      <AlertDescription>{t('quality.sourceDoc.forbidden')}</AlertDescription>
    </Alert>
  ) : outcome === 'failed' ? (
    <Alert variant='destructive' role='alert'>
      <AlertDescription>{t('quality.sourceDoc.loadFailed')}</AlertDescription>
    </Alert>
  ) : summary !== undefined ? (
    <SourceDocSummary summary={summary} />
  ) : null;

  const manualForm: ReactNode = (
    <form className='flex flex-col gap-3' onSubmit={submitManual}>
      <div className='grid gap-3 sm:grid-cols-2'>
        <div className='flex min-w-0 flex-col gap-1'>
          <Label htmlFor={`${formId}-type`}>
            {t('quality.sourceDoc.typeLabel')}
          </Label>
          <Select
            items={QUERY_TYPES.map((value) => ({
              value,
              label: t(`feedbacks.bizDocTypes.${value}`),
            }))}
            value={queryType}
            onValueChange={(value) => setQueryType(value as QueryType)}
          >
            <SelectTrigger id={`${formId}-type`} className='w-full'>
              <SelectValue
                placeholder={t('quality.sourceDoc.typePlaceholder')}
              />
            </SelectTrigger>
            <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
              {QUERY_TYPES.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(`feedbacks.bizDocTypes.${value}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='flex min-w-0 flex-col gap-1'>
          <Label htmlFor={`${formId}-no`}>
            {t('quality.sourceDoc.docNoLabel')}
          </Label>
          <Input
            id={`${formId}-no`}
            autoComplete='off'
            placeholder={t('quality.sourceDoc.docNoPlaceholder')}
            value={docNo}
            onChange={(event) => setDocNo(event.target.value)}
          />
        </div>
      </div>
      <div>
        <Button
          type='submit'
          size='sm'
          disabled={querying || docNo.trim().length === 0}
        >
          {querying ? (
            <Loader2 className='size-4 animate-spin' />
          ) : (
            <Search />
          )}
          {t('quality.sourceDoc.query')}
        </Button>
      </div>
    </form>
  );

  return (
    <DetailSection title={t('quality.sourceDoc.title')}>
      <div data-testid='source-doc-section' className='flex flex-col gap-3'>
        {ticket.sourceMessageId !== null ? (
          feedbackPhase === 'loading' ? (
            <p
              role='status'
              className='flex items-center gap-2 text-xs text-muted-foreground'
            >
              <Loader2 className='size-4 animate-spin' />
              {t('quality.sourceDoc.searching')}
            </p>
          ) : feedbackPhase === 'error' ? (
            <Alert variant='destructive' role='alert'>
              <AlertDescription>{feedbackError}</AlertDescription>
            </Alert>
          ) : feedbackPhase === 'ready' ? (
            outcomeView
          ) : (
            <>
              <p role='status' className='text-sm text-muted-foreground'>
                {feedbackPhase === 'unsupported'
                  ? t('quality.sourceDoc.purchaseUnsupported')
                  : t('quality.sourceDoc.emptyFeedback')}
              </p>
              {manualForm}
              {outcomeView}
            </>
          )
        ) : (
          <>
            {manualForm}
            {outcomeView}
          </>
        )}
      </div>
    </DetailSection>
  );
}

function statusLabelOf(
  type: QualitySourceDocType,
  status: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (type === 'sales_order') {
    const entry = SALES.statuses.find((item) => item.api === status);
    return entry === undefined
      ? t(`salesOrders.status.${status}`, { defaultValue: status })
      : t(`${SALES.l}.status.${entry.value}`);
  }
  if (type === 'receivable_recon') {
    return t(`reconciliation.status.${status}`, { defaultValue: status });
  }
  return t(`returns.status.${status}`, { defaultValue: status });
}

function SourceDocSummary({
  summary,
}: {
  readonly summary: QualitySourceDoc;
}): ReactElement {
  const { t } = useTranslation();
  const dateLabel =
    summary.type === 'sales_order'
      ? t('quality.sourceDoc.orderDate')
      : summary.type === 'receivable_recon'
        ? t('quality.sourceDoc.reconDate')
        : t('quality.sourceDoc.returnDate');
  const dateValue =
    summary.type === 'sales_order'
      ? summary.orderDate
      : summary.type === 'receivable_recon'
        ? summary.reconDate
        : summary.returnDate;
  const status = statusLabelOf(summary.type, summary.status, t);
  const docNoList = (numbers: readonly string[]): ReactNode =>
    numbers.length === 0 ? null : (
      <span className='flex flex-wrap gap-x-2 gap-y-1'>
        {numbers.map((number) => (
          <span key={number} className='font-mono text-xs'>
            {number}
          </span>
        ))}
      </span>
    );
  return (
    <div className='flex flex-col gap-3'>
      <DetailFields
        layout='pair'
        fields={[
          { label: t('quality.sourceDoc.docNo'), value: summary.docNo },
          { label: dateLabel, value: dateValue },
          {
            label: t('quality.sourceDoc.status'),
            value: (
              <StatusBadge size='sm' tone='neutral'>
                {status}
              </StatusBadge>
            ),
          },
          {
            label: t('quality.sourceDoc.customerName'),
            value: summary.customerName,
          },
          ...(summary.type === 'receivable_recon'
            ? [
                {
                  label: t('quality.sourceDoc.outDocNos'),
                  value: docNoList(summary.outDocNos),
                  wide: true,
                },
                {
                  label: t('quality.sourceDoc.returnDocNos'),
                  value: docNoList(summary.returnDocNos),
                  wide: true,
                },
              ]
            : []),
        ]}
      />
      {summary.type === 'sales_order' ? (
        <OrderLines lines={summary.lines} />
      ) : summary.type === 'sales_return' ? (
        <ReturnLines lines={summary.lines} />
      ) : null}
    </div>
  );
}

type OrderRow = QualitySourceOrderLine & { key: string };
type ReturnRow = QualitySourceReturnLine & { key: string };

function OrderLines({
  lines,
}: {
  readonly lines: readonly QualitySourceOrderLine[];
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const columns = useMemo<ColumnDef<OrderRow>[]>(
    () => [
      {
        id: 'itemCode',
        header: t('quality.sourceDoc.columns.itemCode'),
        cell: ({ row }) => row.original.itemCode,
      },
      {
        id: 'itemName',
        header: t('quality.sourceDoc.columns.itemName'),
        cell: ({ row }) => row.original.itemName,
      },
      {
        id: 'qty',
        header: t('quality.sourceDoc.columns.qty'),
        meta: { mobile: 'field' },
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {qtyText(row.original.qty, locale)}
          </span>
        ),
      },
      {
        id: 'shippedQty',
        header: t('quality.sourceDoc.columns.shippedQty'),
        meta: { mobile: 'field' },
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {qtyText(row.original.shippedQty, locale)}
          </span>
        ),
      },
      {
        id: 'returnedQty',
        header: t('quality.sourceDoc.columns.returnedQty'),
        meta: { mobile: 'field' },
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {qtyText(row.original.returnedQty, locale)}
          </span>
        ),
      },
    ],
    [locale, t],
  );
  return (
    <LinesTable
      columns={columns}
      rows={lines.map((line, index) => ({
        ...line,
        key: `${index}:${line.itemCode}:${line.itemName}`,
      }))}
      getRowId={(row) => row.key}
      emptyMessage={t('quality.sourceDoc.noLines')}
    />
  );
}

function ReturnLines({
  lines,
}: {
  readonly lines: readonly QualitySourceReturnLine[];
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const columns = useMemo<ColumnDef<ReturnRow>[]>(
    () => [
      {
        id: 'itemCode',
        header: t('quality.sourceDoc.columns.itemCode'),
        cell: ({ row }) => row.original.itemCode,
      },
      {
        id: 'itemName',
        header: t('quality.sourceDoc.columns.itemName'),
        cell: ({ row }) => row.original.itemName,
      },
      {
        id: 'returnQty',
        header: t('quality.sourceDoc.columns.returnQty'),
        meta: { mobile: 'field' },
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {qtyText(row.original.returnQty, locale)}
          </span>
        ),
      },
    ],
    [locale, t],
  );
  return (
    <LinesTable
      columns={columns}
      rows={lines.map((line, index) => ({
        ...line,
        key: `${index}:${line.itemCode}:${line.itemName}`,
      }))}
      getRowId={(row) => row.key}
      emptyMessage={t('quality.sourceDoc.noLines')}
    />
  );
}
