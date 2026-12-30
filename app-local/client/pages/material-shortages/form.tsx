import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import {
  CalculatorIcon,
  LoaderCircleIcon,
  PlusIcon,
  SendIcon,
  XIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import {
  DocumentPage,
  DocumentSection,
  DocumentStatusBar,
} from '#components/erp/document';
import { ConfirmDialog } from '#components/erp/confirm';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  departmentChoices,
  useDepartmentOptions,
} from '#components/erp/options';
import { FeedbackForm } from '#components/feedback-form';
import { PendingButton } from '#components/pending-button';
import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table';
import { cn } from 'cn';

import {
  MaterialShortagesClient,
  type ShortageLine,
  type ShortageProductInput,
  type ShortageView,
} from './client.js';
import { SHORTAGE_HIGHLIGHT_CLASS, ShortageStatusBadge } from './fields.js';
import { qtyText } from './format.js';
import { MATERIAL_SHORTAGES_RESOURCE } from './page-id.js';
import { ruleText } from './rules.js';
import {
  itemChoices,
  useReferencePage,
  type Item,
} from '../orders/reference.js';

interface DraftRow {
  readonly key: string;
  readonly id?: string;
  productId: string;
  sets: string;
}

const MAX_PRODUCTS = 20;
const newRow = (key: number): DraftRow => ({
  key: String(key),
  productId: '',
  sets: '',
});
const rowsOf = (doc: ShortageView): readonly DraftRow[] =>
  doc.products.map((product, index) => ({
    key: String(index + 1),
    id: product.id,
    productId: product.productId,
    sets: String(product.sets),
  }));
const selectedOf = (doc: ShortageView): ReadonlySet<string> =>
  new Set(
    doc.lines
      .filter((line) => line.selected && line.shortageQty > 0)
      .map((line) => line.id),
  );

function NumberCell({
  value,
}: {
  readonly value: string;
}): ReactElement {
  return <span className='tabular-nums'>{value}</span>;
}

/**
 * 新建与详情共用的整页表单：上表录成品与组数，下表是服务端算出的缺料结果。
 * 新建的「重新计算」发 POST；草稿详情的「重新计算」发 PATCH 并全量重算；
 * 勾选与部门在转请购时先 PATCH 勾选、再 POST convert。非草稿只读。
 */
export default function ShortageFormPage({
  editing,
}: {
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const { locale } = useLocale();
  const departmentSelectId = useId();
  const api = useApiClient();
  const toaster = useToaster();
  const navigate = useNavigate();
  const id = useParams().shortageId ?? '';
  const client = useMemo(() => new MaterialShortagesClient(api), [api]);
  const view = useCan({ resource: MATERIAL_SHORTAGES_RESOURCE, action: 'view' });
  const write = useCan({
    resource: MATERIAL_SHORTAGES_RESOURCE,
    action: editing ? 'update' : 'create',
  });
  const convert = useCan({
    resource: MATERIAL_SHORTAGES_RESOURCE,
    action: 'convert',
  });
  const voiding = useCan({
    resource: MATERIAL_SHORTAGES_RESOURCE,
    action: 'void',
  });
  const products = useReferencePage<Item>(
    'items?itemType=product',
    write.can || view.can,
  );
  const departments = useDepartmentOptions(convert.can);

  const [rows, setRows] = useState<readonly DraftRow[]>(() =>
    editing ? [] : [newRow(1)],
  );
  const [result, setResult] = useState<ShortageView>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [selectionDirty, setSelectionDirty] = useState(false);
  const [departmentId, setDepartmentId] = useState('');
  const [busy, setBusy] = useState(false);
  const [recalculating, setRecalculating] = useState(false);
  const [slowCalculation, setSlowCalculation] = useState(false);
  const calculationRef = useRef<AbortController | undefined>(undefined);
  const [error, setError] = useState<string>();
  const [convertOpen, setConvertOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);

  const [saved, setSaved] = useState(() =>
    JSON.stringify({ rows: editing ? [] : [newRow(1)], selected: [] }),
  );
  const snapshot = JSON.stringify({ rows, selected: [...selected] });
  const dirty = snapshot !== saved;
  const leave = usePageLeave(dirty, busy);

  useEffect(() => {
    if (!editing || !view.can) return;
    let live = true;
    void client.detail(id).then(
      (doc: ShortageView) => {
        if (!live) return;
        const nextRows = rowsOf(doc);
        const nextSelected = selectedOf(doc);
        setResult(doc);
        setRows(nextRows);
        setSelected(nextSelected);
        setSaved(
          JSON.stringify({ rows: nextRows, selected: [...nextSelected] }),
        );
      },
      (cause: unknown) => {
        if (!live) return;
        setError(ruleText(cause, t));
      },
    );
    return () => {
      live = false;
    };
  }, [editing, view.can, client, id, t]);

  // 10 秒还没回来才说明原因并给重试 / 取消；短请求只转圈、不闪提示。
  useEffect(() => {
    if (!recalculating) return;
    const timer = setTimeout(() => setSlowCalculation(true), 10_000);
    return () => clearTimeout(timer);
  }, [recalculating]);

  const patchRow = useCallback((key: string, patch: Partial<DraftRow>): void => {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
  }, []);
  const addRow = (): void => {
    setRows((current) =>
      current.length >= MAX_PRODUCTS
        ? current
        : [...current, newRow(current.length + 1)],
    );
  };
  const removeRow = (key: string): void => {
    setRows((current) =>
      current.length === 1 ? current : current.filter((row) => row.key !== key),
    );
  };

  const productOptions = useMemo(() => {
    const choices = itemChoices(
      products.items ?? [],
      t('orderDocs.form.inactiveItem'),
    );
    // 详情里的成品可能不在已加载的选项页里；单据自带物料摘要，照新建页「编码 名称」的
    // 写法补成选项，下拉才不会退回显示原始 id。此处不另发请求。
    const seen = new Set(choices.map((choice) => choice.value));
    const fromDoc = (result?.products ?? [])
      .filter((product) => !seen.has(product.productId))
      .map((product) => ({
        value: product.productId,
        label: `${product.item.code} ${product.item.name}`,
      }));
    return [...choices, ...fromDoc];
  }, [products.items, result?.products, t]);
  const productLabelOf = (value: string): string =>
    productOptions.find((option) => option.value === value)?.label ?? value;
  const inputOf = (row: DraftRow): ShortageProductInput => ({
    ...(row.id ? { id: row.id } : {}),
    productId: row.productId,
    sets: Number(row.sets),
  });
  const canRecalculate =
    write.can &&
    rows.length > 0 &&
    rows.every((row) => row.productId !== '' && Number(row.sets) > 0);
  const status = result?.status ?? 'draft';
  const editable = write.can && (!editing || status === 'draft');
  const transferable =
    result?.lines.filter(
      (line) => line.shortageQty > 0 && line.purchaseRequestId === null,
    ) ?? [];
  const canConvert =
    editable && convert.can && departmentId !== '' && transferable.length > 0;

  const apply = (doc: ShortageView): void => {
    const nextRows = rowsOf(doc);
    const nextSelected = selectedOf(doc);
    setResult(doc);
    setRows(nextRows);
    setSelected(nextSelected);
    setSelectionDirty(false);
    setSaved(JSON.stringify({ rows: nextRows, selected: [...nextSelected] }));
  };

  const recalculate = async (): Promise<void> => {
    setBusy(true);
    setRecalculating(true);
    setSlowCalculation(false);
    setError(undefined);
    const controller = new AbortController();
    calculationRef.current = controller;
    const bodyProducts = rows.map(inputOf);
    try {
      if (editing) {
        apply(
          await client.update(
            id,
            {
              products: bodyProducts,
              ...(selectionDirty ? { selectedLineIds: [...selected] } : {}),
            },
            controller.signal,
          ),
        );
        toaster.show({
          type: 'success',
          title: t('materialShortages.toasts.recalculated'),
        });
      } else {
        const created = await client.create(
          { products: bodyProducts },
          controller.signal,
        );
        // 建单成功后的跳转不是放弃草稿，不能再弹「放弃修改」把人拦在新建页。
        leave.allow();
        void navigate(`/material-shortages/${encodeURIComponent(created.id)}`);
      }
    } catch (cause) {
      setError(
        controller.signal.aborted
          ? t('materialShortages.progress.cancelled')
          : ruleText(cause, t),
      );
    } finally {
      calculationRef.current = undefined;
      setRecalculating(false);
      setBusy(false);
    }
  };

  const cancelCalculation = (): void => {
    calculationRef.current?.abort();
    calculationRef.current = undefined;
    setRecalculating(false);
    setSlowCalculation(false);
    setBusy(false);
    setError(t('materialShortages.progress.cancelled'));
  };
  const retryCalculation = (): void => {
    cancelCalculation();
    void recalculate();
  };

  const runConvert = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      if (selectionDirty) {
        apply(await client.update(id, { selectedLineIds: [...selected] }));
      }
      const converted = await client.convert(id, departmentId);
      setConvertOpen(false);
      toaster.show({
        type: 'success',
        title: t('materialShortages.toasts.converted', {
          count: converted.purchaseRequestIds.length,
        }),
      });
      apply(await client.detail(id));
    } catch (cause) {
      setConvertOpen(false);
      setError(ruleText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const runVoid = async (reason: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const voided = await client.void(id, reason);
      setVoidOpen(false);
      apply(voided);
      toaster.show({
        type: 'success',
        title: t('materialShortages.toasts.voided', { name: voided.docNo }),
      });
    } catch (cause) {
      setVoidOpen(false);
      setError(ruleText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const toggleLine = (line: ShortageLine): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(line.id)) next.delete(line.id);
      else next.add(line.id);
      return next;
    });
    setSelectionDirty(true);
  };

  const renderLineCells = (line: ShortageLine): ReactElement => (
    <>
      <TableCell>{`${line.item.code} ${line.item.name}`}</TableCell>
      <TableCell>{line.item.spec ?? t('materialShortages.notProvided')}</TableCell>
      <TableCell>{unitName(dictionaries.data, line.item.unitCode)}</TableCell>
      <TableCell className='text-right'>
        <NumberCell value={qtyText(line.demandQty, locale)} />
      </TableCell>
      <TableCell className='text-right'>
        <NumberCell value={qtyText(line.onHandQty, locale)} />
      </TableCell>
      <TableCell className='text-right'>
        <NumberCell value={qtyText(line.shortageQty, locale)} />
      </TableCell>
      <TableCell>
        {line.purchaseRequestId ? (
          <Link
            to={`/purchase-requests/${encodeURIComponent(line.purchaseRequestId)}`}
          >
            {t('materialShortages.fields.purchaseRequest')}
          </Link>
        ) : editable && line.shortageQty > 0 ? (
          <Checkbox
            checked={selected.has(line.id)}
            onCheckedChange={() => toggleLine(line)}
            aria-label={t('materialShortages.fields.selectLine')}
          />
        ) : (
          <span>{t('materialShortages.notProvided')}</span>
        )}
      </TableCell>
    </>
  );

  if (!editing && !write.can) {
    return (
      <DocumentPage title={t('materialShortages.newTitle')}>
        <p role='alert'>{t('erp.form.noWrite')}</p>
      </DocumentPage>
    );
  }
  if (editing && !view.can) {
    return (
      <DocumentPage title={t('materialShortages.detailTitle')}>
        <p role='alert'>{t('materialShortages.noAccess')}</p>
      </DocumentPage>
    );
  }

  return (
    <DocumentPage
      title={
        editing ? (
          <Link to='/material-shortages'>{result?.docNo ?? t('status.loading')}</Link>
        ) : (
          t('materialShortages.newTitle')
        )
      }
      badge={editing && result ? <ShortageStatusBadge status={result.status} /> : undefined}
      actions={
        <>
          {editing && voiding.can && status !== 'void' && result ? (
            <Button
              type='button'
              variant='destructive'
              disabled={busy}
              onClick={() => setVoidOpen(true)}
            >
              {t('materialShortages.actions.void')}
            </Button>
          ) : null}
          {editing && !editable ? (
            <Button
              type='button'
              variant='outline'
              nativeButton={false}
              render={<Link to='/material-shortages' />}
            >
              {t('actions.cancel')}
            </Button>
          ) : null}
          {editable ? (
            <PendingButton
              type='button'
              form='material-shortage-form'
              lockGroup='material-shortage-form'
              busy={busy}
              disabled={!canRecalculate}
              onClick={() => void recalculate()}
            >
              <CalculatorIcon data-icon='inline-start' aria-hidden='true' />
              {t('materialShortages.actions.recalculate')}
            </PendingButton>
          ) : null}
        </>
      }
      status={
        <DocumentStatusBar
          tone={error === undefined ? 'neutral' : 'destructive'}
        >
          {error ?? t(`materialShortages.statusBar.${status}`)}
        </DocumentStatusBar>
      }
    >
      <FeedbackForm
        id='material-shortage-form'
        values={() => snapshot}
        savedValues={saved}
        onSubmit={(event) => {
          event.preventDefault();
          if (canRecalculate && (editing ? editable : true))
            void recalculate();
        }}
        className='flex w-full flex-col gap-6'
      >
        {leave.dialog}
        {error ? (
          <Alert variant='destructive'>
            <AlertDescription role='alert'>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className='mx-auto flex w-full max-w-3xl flex-col gap-6'>
          <DocumentSection title={t('materialShortages.sections.products')}>
            <fieldset
              className='flex flex-col gap-3'
              disabled={busy || (editing && !editable)}
            >
              {rows.map((row, index) => (
                <div
                  key={row.key}
                  className='grid items-end gap-3 md:grid-cols-3'
                >
                  <div className='flex flex-col gap-1.5'>
                    <Label htmlFor={`product-${row.key}`}>
                      {t('materialShortages.fields.product', { row: index + 1 })}
                    </Label>
                    <Select
                      value={row.productId}
                      onValueChange={(value) =>
                        patchRow(row.key, { productId: value ?? '' })
                      }
                    >
                      <SelectTrigger
                        id={`product-${row.key}`}
                        aria-label={t('materialShortages.fields.product', {
                          row: index + 1,
                        })}
                      >
                        <SelectValue
                          placeholder={t('materialShortages.form.choose')}
                        >
                          {row.productId === ''
                            ? undefined
                            : productLabelOf(row.productId)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {productOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className='flex flex-col gap-1.5'>
                    <Label htmlFor={`sets-${row.key}`}>
                      {t('materialShortages.fields.sets', { row: index + 1 })}
                    </Label>
                    <Input
                      id={`sets-${row.key}`}
                      inputMode='decimal'
                      autoComplete='off'
                      aria-label={t('materialShortages.fields.sets', {
                        row: index + 1,
                      })}
                      value={row.sets}
                      onChange={(event) =>
                        patchRow(row.key, { sets: event.target.value })
                      }
                    />
                  </div>
                  {editable ? (
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon'
                      aria-label={t('materialShortages.actions.removeLine', {
                        row: index + 1,
                      })}
                      disabled={rows.length === 1}
                      onClick={() => removeRow(row.key)}
                    >
                      <XIcon aria-hidden='true' />
                    </Button>
                  ) : (
                    <span />
                  )}
                </div>
              ))}
              {editable ? (
                <div className='flex flex-wrap items-center gap-3'>
                  <Button type='button' variant='outline' onClick={addRow} disabled={rows.length >= MAX_PRODUCTS}>
                    <PlusIcon aria-hidden='true' />
                    {t('materialShortages.actions.addLine')}
                  </Button>
                  <p className='text-sm text-muted-foreground'>
                    {t('materialShortages.hints.maxRows')}
                  </p>
                </div>
              ) : null}
            </fieldset>
          </DocumentSection>
        </div>

        <DocumentSection title={t('materialShortages.sections.result')}>
          <p className='text-sm text-muted-foreground'>
            {t('materialShortages.hints.stockBasis')}
          </p>
          {recalculating ? (
            <div className='flex flex-col gap-2 rounded-lg border border-border bg-card p-4 text-sm'>
              <p role='status' className='flex items-center gap-2'>
                <LoaderCircleIcon
                  className='animate-spin'
                  aria-hidden='true'
                />
                {t('materialShortages.progress.calculating')}
              </p>
              {slowCalculation ? (
                <>
                  <p className='text-muted-foreground'>
                    {t('materialShortages.progress.longWait')}
                  </p>
                  <div className='flex flex-wrap gap-2'>
                    <PendingButton
                      type='button'
                      variant='outline'
                      busy={recalculating}
                      onClick={retryCalculation}
                    >
                      {t('materialShortages.actions.retry')}
                    </PendingButton>
                    <Button
                      type='button'
                      variant='ghost'
                      onClick={cancelCalculation}
                    >
                      {t('materialShortages.actions.cancelCalculation')}
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
          ) : result === undefined ? (
            <p className='text-muted-foreground'>
              {t('materialShortages.resultHint')}
            </p>
          ) : result.lines.length === 0 ? (
            <p role='status'>{t('materialShortages.resultEmpty')}</p>
          ) : (
            <>
              <div data-testid='shortage-table' className='hidden md:block'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('materialShortages.fields.item')}</TableHead>
                      <TableHead>{t('materialShortages.fields.spec')}</TableHead>
                      <TableHead>{t('materialShortages.fields.unit')}</TableHead>
                      <TableHead className='text-right'>
                        {t('materialShortages.fields.demandQty')}
                      </TableHead>
                      <TableHead className='text-right'>
                        {t('materialShortages.fields.onHandQty')}
                      </TableHead>
                      <TableHead className='text-right'>
                        {t('materialShortages.fields.shortageQty')}
                      </TableHead>
                      <TableHead>{t('materialShortages.fields.transfer')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.lines.map((line) => (
                      <TableRow
                        key={line.id}
                        data-testid='shortage-line'
                        className={cn(
                          line.shortageQty > 0 && SHORTAGE_HIGHLIGHT_CLASS,
                        )}
                      >
                        {renderLineCells(line)}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className='flex flex-col gap-2 md:hidden'>
                {result.lines.map((line) => (
                  <article
                    key={line.id}
                    data-testid='shortage-card'
                    className={cn(
                      'flex flex-col gap-2 rounded-lg border border-border bg-card p-4 text-sm',
                      line.shortageQty > 0 && SHORTAGE_HIGHLIGHT_CLASS,
                    )}
                  >
                    <div className='flex items-start justify-between gap-2'>
                      <span className='font-medium'>
                        {`${line.item.code} ${line.item.name}`}
                      </span>
                      {line.purchaseRequestId ? (
                        <Link
                          to={`/purchase-requests/${encodeURIComponent(line.purchaseRequestId)}`}
                        >
                          {t('materialShortages.fields.purchaseRequest')}
                        </Link>
                      ) : editable && line.shortageQty > 0 ? (
                        <Checkbox
                          checked={selected.has(line.id)}
                          onCheckedChange={() => toggleLine(line)}
                          aria-label={t('materialShortages.fields.selectLine')}
                        />
                      ) : null}
                    </div>
                    <p className='text-muted-foreground'>
                      {`${line.item.spec ?? t('materialShortages.notProvided')} · ${unitName(dictionaries.data, line.item.unitCode)}`}
                    </p>
                    <div className='flex flex-wrap gap-x-3 tabular-nums'>
                      <span>
                        {t('materialShortages.fields.demandQty')}{' '}
                        {qtyText(line.demandQty, locale)}
                      </span>
                      <span>
                        {t('materialShortages.fields.onHandQty')}{' '}
                        {qtyText(line.onHandQty, locale)}
                      </span>
                      <span>
                        {t('materialShortages.fields.shortageQty')}{' '}
                        {qtyText(line.shortageQty, locale)}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}

          {editing && status === 'draft' && convert.can && transferable.length > 0 ? (
            <div className='flex flex-wrap items-end gap-3'>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor={departmentSelectId}>{t('materialShortages.fields.department')}</Label>
                <Select
                  value={departmentId}
                  onValueChange={(value) => setDepartmentId(value ?? '')}
                >
                  <SelectTrigger id={departmentSelectId} aria-label={t('materialShortages.fields.department')}>
                    <SelectValue
                      placeholder={t('materialShortages.form.chooseDepartment')}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {departmentChoices(departments.items).map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type='button'
                disabled={!canConvert || busy}
                onClick={() => setConvertOpen(true)}
              >
                <SendIcon data-icon='inline-start' aria-hidden='true' />
                {t('materialShortages.actions.convert')}
              </Button>
              <p className='text-sm text-muted-foreground'>
                {t('materialShortages.hints.selectedOnly')}
              </p>
            </div>
          ) : null}
          {status === 'converted' ? (
            <p className='text-sm text-muted-foreground'>
              {t('materialShortages.hints.converted')}
            </p>
          ) : null}
          {status !== 'draft' ? (
            <p className='text-sm text-muted-foreground'>
              {t('materialShortages.hints.readOnly')}
            </p>
          ) : null}
        </DocumentSection>
      </FeedbackForm>

      <ConfirmDialog
        open={convertOpen}
        title={t('materialShortages.convertTitle', { name: result?.docNo ?? '' })}
        description={t('materialShortages.convertDescription')}
        confirmLabel={t('materialShortages.actions.convert')}
        error={error ? <span role='alert'>{error}</span> : undefined}
        busy={busy}
        onCancel={() => setConvertOpen(false)}
        onConfirm={() => {
          void runConvert();
        }}
      />
      <VoidReasonDialog
        open={voidOpen}
        summary={result?.docNo ?? ''}
        error={error ? <span role='alert'>{error}</span> : undefined}
        busy={busy}
        onCancel={() => setVoidOpen(false)}
        onConfirm={(reason) => void runVoid(reason)}
      />
    </DocumentPage>
  );
}
