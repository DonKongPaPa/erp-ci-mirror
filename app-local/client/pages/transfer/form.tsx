import { unitName, categoryName, useItemDictionaries } from '../items/dictionaries.js';
import {
  ApiClientError,
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import {
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate, useParams, useResolvedPath } from 'react-router';

import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { DetailSection } from '#components/erp/detail';
import { LinesTable } from '#components/erp/document';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { errorText } from '#components/erp/messages';
import { PersonSelectField } from '#components/erp/page-fields';
import { FeedbackForm } from '#components/feedback-form';
import { NumberField } from '#components/erp/number-field';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { RouteChildPage } from '#components/route-child-page';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { FieldGroup } from '#components/ui/field';
import { DateField } from '#components/erp/date-field';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';

import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { useAncestorSearch } from '../../routing/route-context.js';
import {
  itemChoices,
  useReferencePage,
  type Item,
  type WarehouseOption,
} from '../orders/reference.js';
import { today } from '../orders/model.js';
import { CellField, Dash, PageField, SelectField } from './fields.js';
import {
  emptyTransferForm,
  newTransferLine,
  transferFormOf,
  transferInputOf,
  validateTransferForm,
  type LineDraft,
  type TransferFormValues,
} from './model.js';
import { TRANSFERS_LIST_KEYS, TRANSFERS_RESOURCE } from './page-id.js';
import { useTransfer } from './record.js';
import { TransferClient, type Transfer } from './client.js';

/** 新建与编辑调拨单：表头填调入仓、调出仓与数量，实调默认等于申请数。 */
export default function TransferFormPage({
  editing,
}: {
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const params = useParams();
  const id = editing ? (params.transferId ?? '') : '';
  const client = useMemo(() => new TransferClient(api), [api]);
  const view = useCan({ resource: TRANSFERS_RESOURCE, action: 'view' });
  const create = useCan({ resource: TRANSFERS_RESOURCE, action: 'create' });
  const update = useCan({ resource: TRANSFERS_RESOURCE, action: 'update' });
  const itemsView = useCan({ resource: { type: 'composite', id: 'items' }, action: 'view' });
  const warehouseView = useCan({ resource: { type: 'composite', id: 'inventory' }, action: 'warehouseView' });
  const optionsView = useCan({ resource: { type: 'composite', id: 'bizOptions' }, action: 'view' });
  const allowed = editing ? update.can : create.can;
  const pending = editing
    ? update.isPending || view.isPending
    : create.isPending;
  const record = useTransfer(id, editing && view.can);
  const items = useReferencePage<Item>('items', itemsView.can);
  const warehouses = useReferencePage<WarehouseOption>('warehouses', warehouseView.can);
  const transfer = record.data;

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  const listLevel = {
    label: t('navigation.transfers'),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, TRANSFERS_LIST_KEYS),
    },
  };
  const title = editing ? t('transfer.editTitle') : t('transfer.newTitle');
  const description = editing
    ? t('transfer.editDescription', { docNo: transfer?.docNo ?? '' })
    : t('transfer.newDescription');
  usePageBreadcrumb(
    editing
      ? [listLevel, { label: transfer?.docNo ?? t('transfer.detailTitle') }, { label: title }]
      : [listLevel, { label: title }],
  );

  if (pending)
    return (
      <FormShell title={title} description={description}>
        <p role='status' className='text-sm text-muted-foreground'>
          {t('status.loading')}
        </p>
      </FormShell>
    );
  if (!allowed)
    return (
      <FormShell title={title} description={description}>
        <p role='status' className='text-sm text-muted-foreground'>
          {t('erp.form.noWrite')}
        </p>
      </FormShell>
    );
  if (editing && transfer === undefined)
    return (
      <FormShell title={title} description={description}>
        {!view.can ? (
          <p role='alert' className='text-sm text-muted-foreground'>
            {t('erp.errors.denied')}
          </p>
        ) : record.error !== undefined ? (
          <Alert variant='destructive'>
            <AlertDescription>{errorText(record.error, t)}</AlertDescription>
          </Alert>
        ) : (
          <p role='status' className='text-sm text-muted-foreground'>
            {t('status.loading')}
          </p>
        )}
      </FormShell>
    );
  if (editing && transfer?.status !== 'draft')
    return (
      <FormShell title={title} description={description}>
        <Alert>
          <AlertDescription>{t('transfer.form.notEditable')}</AlertDescription>
        </Alert>
      </FormShell>
    );
  return (
    <TransferForm
      key={transfer?.updatedAt}
      client={client}
      editing={editing}
      record={transfer}
      initial={transfer ? transferFormOf(transfer) : emptyTransferForm(today())}
      items={items.items}
      warehouses={warehouses.items}
      personOptionsEnabled={optionsView.can}
      onNotEditable={record.reload}
    />
  );
}

function FormShell({
  title,
  description,
  children,
}: {
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader title={title} description={description} />
        {children}
      </PageContainer>
    </RouteChildPage>
  );
}

interface TransferFormProps {
  readonly client: TransferClient;
  readonly editing: boolean;
  readonly record: Transfer | undefined;
  readonly initial: TransferFormValues;
  readonly items: readonly Item[] | undefined;
  readonly warehouses: readonly WarehouseOption[] | undefined;
  readonly personOptionsEnabled: boolean;
  readonly onNotEditable: () => void;
}

function TransferForm({
  client,
  editing,
  record,
  initial,
  items,
  warehouses,
  personOptionsEnabled,
  onNotEditable,
}: TransferFormProps): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<TransferFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validateTransferForm(current, t),
    setErrors,
    skipComboboxBlur: true,
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  // R-071 条目 7：新建默认勾选「连续新建」，保存后留在新单表单，不跳详情。
  const [continuous, setContinuous] = useState(!editing);
  // 和订单、出入库表单同一套离开守卫：保存成功后先清未保存状态、放行离开，再导航。
  const leave = usePageLeave(touched && !saved, busy);

  const set = <K extends keyof TransferFormValues>(
    key: K,
    value: TransferFormValues[K],
  ): void => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => (old[key] === undefined ? old : { ...old, [key]: undefined }));
  };
  const setLine = (key: string, patch: Partial<LineDraft>): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) => {
        if (line.key !== key) return line;
        const next = { ...line, ...patch };
        // 实调默认等于申请：只在没单独改过实调时跟着申请数走。
        if (patch.qty !== undefined && (line.transferQty === '' || line.transferQty === line.qty))
          next.transferQty = patch.qty;
        return next;
      }),
    }));
  };
  const addLine = (): void => {
    setTouched(true);
    setValues((old) => ({ ...old, lines: [...old.lines, newTransferLine()] }));
  };
  const removeLine = (key: string): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.filter((line) => line.key !== key),
    }));
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = validateTransferForm(values, t);
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;
    setBusy(true);
    setError(undefined);
    try {
      const input = transferInputOf(values);
      const saved = editing && record
        ? await client.update(record.id, input)
        : await client.create({
            ...(input as { lines: NonNullable<typeof input.lines> }),
            transferInWarehouseId: values.transferInWarehouseId,
          });
      toaster.show({
        type: 'success',
        title: editing
          ? t('transfer.toasts.saved', { docNo: saved.docNo })
          : t('transfer.toasts.created', { docNo: saved.docNo }),
      });
      setSaved(true);
      if (!editing && continuous) {
        // R-071 条目 7：连续新建留在本页，换一张干净的表单；
        // 调入 / 调出仓库与经办人保留，日期回到当天。
        const fresh = emptyTransferForm(today());
        setValues({
          ...fresh,
          transferInWarehouseId: values.transferInWarehouseId,
          transferOutWarehouseId: values.transferOutWarehouseId,
          handlerUserId: values.handlerUserId,
        });
        setErrors({});
        setTouched(false);
        setSaved(false);
        return;
      }
      // 放行这一次的离开，否则慢请求下「未保存」守卫会把成功后的导航挡住。
      leave.allow();
      await navigate(
        {
          pathname: `/transfers/${encodeURIComponent(saved.id)}`,
          search: location.search,
        },
        { replace: true },
      );
    } catch (next) {
      setError(errorText(next, t));
      if (
        next instanceof ApiClientError &&
        next.reason === 'TRANSFER_NOT_DRAFT'
      ) {
        setErrors({ lines: errorText(next, t) });
        onNotEditable();
      }
    } finally {
      setBusy(false);
    }
  };

  const leavePage = (): void => {
    void navigate(
      {
        pathname: editing && record ? `/transfers/${record.id}` : '/transfers',
        search: location.search,
      },
      { replace: true },
    );
  };

  const itemOpts = itemChoices(items ?? [], t('orderDocs.form.inactiveItem'));
  const warehouseOpts: { value: string; label: string; disabled?: boolean }[] =
    (warehouses ?? []).map((one) => ({
      value: one.id,
      label: one.name,
      disabled: one.status !== 'active',
    }));

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={editing ? t('transfer.editTitle') : t('transfer.newTitle')}
          description={
            editing
              ? t('transfer.editDescription', { docNo: record?.docNo ?? '' })
              : t('transfer.newDescription')
          }
          actions={
            <>
              <Button variant='outline' disabled={busy} onClick={leavePage}>
                {t('actions.cancel')}
              </Button>
              <PendingButton type='submit' form={formId} busy={busy} action='save'>
                {t('transfer.actions.saveDraft')}
              </PendingButton>
            </>
          }
        />
        <FeedbackForm
          onBlur={onBlur}
          id={formId}
          onSubmit={(event) => void onSubmit(event)}
          values={() => values}
          savedValues={initial}
          className='flex flex-col gap-6'
        >
          {leave.dialog}
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {!editing ? (
            <label className='flex items-center gap-2 text-sm'>
              <Checkbox
                aria-label={t('transfer.fields.continuousCreate')}
                checked={continuous}
                onCheckedChange={(next) => setContinuous(next === true)}
              />
              {t('transfer.fields.continuousCreate')}
            </label>
          ) : null}
          <DetailSection title={t('transfer.form.header')}>
            <FieldGroup className='gap-x-4 sm:grid sm:grid-cols-2'>
              <div
                role='group'
                aria-label={t('transfer.form.warehouses')}
                data-testid='transfer-warehouses'
                className='flex flex-col gap-4 sm:col-span-2 sm:flex-row'
              >
                <div className='flex-1'>
                  <SelectField
                    id={`${formId}-transferInWarehouseId`}
                    label={t('transfer.fields.warehouseIn')}
                    required
                    error={errors.transferInWarehouseId}
                    value={values.transferInWarehouseId}
                    onChange={(value) => set('transferInWarehouseId', value)}
                    options={warehouseOpts}
                    placeholder={t('transfer.form.choose')}
                    disabled={busy}
                  />
                </div>
                <div className='flex-1'>
                  <SelectField
                    id={`${formId}-transferOutWarehouseId`}
                    label={t('transfer.fields.warehouseOut')}
                    error={errors.transferOutWarehouseId}
                    value={values.transferOutWarehouseId}
                    onChange={(value) => set('transferOutWarehouseId', value)}
                    options={warehouseOpts}
                    placeholder={t('transfer.form.choose')}
                    disabled={busy}
                  />
                </div>
              </div>
              <PageField
                id={`${formId}-docDate`}
                label={t('transfer.fields.docDate')}
                error={errors.docDate}
              >
                <DateField
                  id={`${formId}-docDate`}
                  disabled={busy}
                  value={values.docDate}
                  onChange={(value) => set('docDate', value)}
                />
              </PageField>
              <PersonSelectField
                id={`${formId}-handlerUserId`}
                label={t('transfer.fields.handler')}
                error={errors.handlerUserId}
                value={values.handlerUserId}
                onChange={(value) => set('handlerUserId', value)}
                selected={
                  record?.handler === null || record?.handler === undefined
                    ? null
                    : { userId: record.handler.userId, name: record.handler.name }
                }
                enabled={personOptionsEnabled}
                disabled={busy}
              />
              <PageField
                id={`${formId}-remark`}
                label={t('transfer.fields.remark')}
                className='sm:col-span-2'
              >
                <Textarea
                  id={`${formId}-remark`}
                  autoComplete='off'
                  disabled={busy}
                  value={values.remark}
                  onChange={(event) => set('remark', event.target.value)}
                />
              </PageField>
            </FieldGroup>
          </DetailSection>
          <DetailSection title={t('transfer.fields.lines')}>
            {errors.lines ? (
              <p role='alert' className='text-sm text-destructive'>
                {errors.lines}
              </p>
            ) : null}
            <LinesTable
              columns={[
                {
                  id: 'index',
                  header: '#',
                  cell: ({ row }) => (
                    <span className='text-muted-foreground tabular-nums'>
                      {row.index + 1}
                    </span>
                  ),
                },
                {
                  id: 'item',
                  header: t('transfer.fields.item'),
                  cell: ({ row }) => {
                    const line = row.original;
                    const label = t('transfer.fields.itemLine', { n: row.index + 1 });
                    return (
                      <CellField
                        invalid={Boolean(errors[`item-${line.key}`])}
                        error={errors[`item-${line.key}`]}
                      >
                        <Select
                          items={itemOpts}
                          value={line.itemId || null}
                          onValueChange={(value) => {
                            const chosen = items?.find((item) => item.id === value);
                            setLine(line.key, { itemId: value ?? '', unitCode: chosen?.unitCode ?? '', spec: chosen?.spec ?? null, categoryCode: chosen?.categoryCode ?? null, barcode: chosen?.barcode ?? null });
                          }}
                          disabled={busy}
                        >
                          <SelectTrigger aria-label={label}>
                            <SelectValue placeholder={t('transfer.form.choose')} />
                          </SelectTrigger>
                          <SelectContent>
                            {itemOpts.map((option) => (
                              <SelectItem
                                key={option.value}
                                value={option.value}
                                disabled={option.disabled}
                              >
                                {option.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </CellField>
                    );
                  },
                },
                {
                  id: 'spec',
                  header: t('transfer.fields.spec'),
                  cell: ({ row }) => row.original.spec || <Dash />,
                },
                {
                  id: 'category',
                  header: t('transfer.fields.category'),
                  cell: ({ row }) => categoryName(dictionaries.data, row.original.categoryCode) || <Dash />,
                },
                {
                  id: 'barcode',
                  header: t('transfer.fields.barcode'),
                  cell: ({ row }) => row.original.barcode || <Dash />,
                },
                {
                  id: 'qty',
                  header: t('transfer.fields.qty'),
                  cell: ({ row }) => {
                    const line = row.original;
                    const label = t('transfer.fields.qtyLine', { n: row.index + 1 });
                    return (
                      <CellField invalid={Boolean(errors[`qty-${line.key}`])} error={errors[`qty-${line.key}`]}>
                        <NumberField
                          id={`${formId}-qty-${line.key}`}
                          label={label}
                          value={line.qty}
                          onChange={(value) => setLine(line.key, { qty: value })}
                          min={0}
                          step={1}
                          unit={line.unitCode ? unitName(dictionaries.data, line.unitCode) : undefined}
                          disabled={busy}
                        />
                      </CellField>
                    );
                  },
                },
                {
                  id: 'transferQty',
                  header: t('transfer.fields.transferQty'),
                  cell: ({ row }) => {
                    const line = row.original;
                    const label = t('transfer.fields.transferQtyLine', { n: row.index + 1 });
                    return (
                      <CellField invalid={Boolean(errors[`transferQty-${line.key}`])} error={errors[`transferQty-${line.key}`]}>
                        <NumberField
                          id={`${formId}-transferQty-${line.key}`}
                          label={label}
                          value={line.transferQty}
                          onChange={(value) =>
                            setLine(line.key, { transferQty: value })
                          }
                          min={0}
                          step={1}
                          unit={line.unitCode ? unitName(dictionaries.data, line.unitCode) : undefined}
                          disabled={busy}
                        />
                      </CellField>
                    );
                  },
                },
                {
                  id: 'note',
                  header: t('transfer.fields.note'),
                  cell: ({ row }) => (
                    <Input
                      aria-label={t('transfer.fields.noteLine', { n: row.index + 1 })}
                      value={row.original.note}
                      disabled={busy}
                      onChange={(event) =>
                        setLine(row.original.key, { note: event.target.value })
                      }
                    />
                  ),
                },
                {
                  id: 'remove',
                  header: <span className='sr-only'>{t('erp.fields.actions')}</span>,
                  cell: ({ row }) => (
                    <Button
                      type='button'
                      variant='ghost'
                      size='sm'
                      disabled={busy}
                      onClick={() => removeLine(row.original.key)}
                    >
                      {t('transfer.actions.removeLine')}
                    </Button>
                  ),
                },
              ] as ColumnDef<LineDraft>[]}
              rows={values.lines}
              getRowId={(line) => line.key}
              emptyMessage={t('transfer.form.linesEmpty')}
            />
            <Button type='button' variant='outline' disabled={busy} onClick={addLine}>
              {t('transfer.actions.addLine')}
            </Button>
          </DetailSection>
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel
              files={record?.files ?? []}
              ids={values.fileIds}
              disabled={busy}
              onChange={(ids) => set('fileIds', [...ids])}
            />
            {errors.fileIds ? (
              <p role='alert' className='text-sm text-destructive'>
                {errors.fileIds}
              </p>
            ) : null}
          </DetailSection>
        </FeedbackForm>
      </PageContainer>
    </RouteChildPage>
  );
}
