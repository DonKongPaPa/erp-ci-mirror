import {
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import {
  useCallback,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useLocation, useNavigate, useParams, useResolvedPath } from 'react-router';

import { AmountField } from '#components/erp/amount-field';
import { NumberField } from '#components/erp/number-field';
import { FeedbackForm } from '#components/feedback-form';
import { DetailSection } from '#components/erp/detail';
import { LinesTable } from '#components/erp/document';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { errorText } from '#components/erp/messages';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { RouteChildPage } from '#components/route-child-page';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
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

import { useAncestorSearch } from '../../routing/route-context.js';
import {
  itemChoices,
  useReferencePage,
  type Item,
  type PartnerOption,
  type WarehouseOption,
} from '../orders/reference.js';
import {
  CellField,
  PageField,
  SelectField,
} from './fields.js';
import {
  OutsourcingClient,
  type OutsourcingOrder,
} from './client.js';
import {
  createInputOf,
  emptyOutsourcingForm,
  newOutsourceLine,
  outsourceFieldErrors,
  outsourceFormOf,
  validateOutsourcingForm,
  type OutsourceLineDraft,
  type OutsourcingFormValues,
} from './model.js';
import {
  OUTSOURCING_LIST_KEYS,
  OUTSOURCING_RESOURCE,
} from './page-id.js';
import { useOutsourcing } from './record.js';

/** 新建与编辑委外单：表头四列，两区明细各自增删行；加工费字段按 feeView 显隐。 */
export default function OutsourcingFormPage({
  editing,
}: {
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const params = useParams();
  const id = editing ? (params.orderId ?? '') : '';
  const client = useMemo(() => new OutsourcingClient(api), [api]);
  const view = useCan({ resource: OUTSOURCING_RESOURCE, action: 'view' });
  const create = useCan({ resource: OUTSOURCING_RESOURCE, action: 'create' });
  const update = useCan({ resource: OUTSOURCING_RESOURCE, action: 'update' });
  const feeView = useCan({ resource: OUTSOURCING_RESOURCE, action: 'feeView' });
  const allowed = editing ? update.can : create.can;
  const pending = editing ? update.isPending || view.isPending : create.isPending;
  const record = useOutsourcing(id, editing && view.can);
  const items = useReferencePage<Item>('items', view.can);
  const warehouses = useReferencePage<WarehouseOption>('warehouses', view.can);
  const partners = useReferencePage<PartnerOption>('suppliers/options', view.can);
  const order = record.data;

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  usePageBreadcrumb([
    {
      label: t('navigation.outsourcingOrders'),
      to: {
        pathname: owner,
        search: useAncestorSearch(owner, OUTSOURCING_LIST_KEYS),
      },
    },
    {
      label: editing
        ? t('outsourcing.editTitle')
        : t('outsourcing.newTitle'),
    },
  ]);

  if (pending)
    return (
      <FormShell title={editing ? t('outsourcing.editTitle') : t('outsourcing.newTitle')}>
        <p role='status' className='text-sm text-muted-foreground'>
          {t('status.loading')}
        </p>
      </FormShell>
    );
  if (!allowed)
    return (
      <FormShell title={editing ? t('outsourcing.editTitle') : t('outsourcing.newTitle')}>
        <p role='status' className='text-sm text-muted-foreground'>
          {t('erp.form.noWrite')}
        </p>
      </FormShell>
    );
  if (editing && order === undefined)
    return (
      <FormShell title={t('outsourcing.editTitle')}>
        {record.error !== undefined ? (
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
  if (editing && order?.status !== 'draft')
    return (
      <FormShell title={t('outsourcing.editTitle')}>
        <Alert>
          <AlertDescription>{t('outsourcing.form.notEditable')}</AlertDescription>
        </Alert>
      </FormShell>
    );
  return (
    <OutsourceForm
      key={order?.updatedAt}
      client={client}
      editing={editing}
      order={order}
      initial={order ? outsourceFormOf(order) : emptyOutsourcingForm()}
      items={items.items}
      warehouses={warehouses.items}
      partners={partners.items}
      withFee={feeView.can}
    />
  );
}

function FormShell({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactElement;
}): ReactElement {
  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader title={title} />
        {children}
      </PageContainer>
    </RouteChildPage>
  );
}

interface FormProps {
  readonly client: OutsourcingClient;
  readonly editing: boolean;
  readonly order: OutsourcingOrder | undefined;
  readonly initial: OutsourcingFormValues;
  readonly items: readonly Item[] | undefined;
  readonly warehouses: readonly WarehouseOption[] | undefined;
  readonly partners: readonly PartnerOption[] | undefined;
  readonly withFee: boolean;
}

function OutsourceForm({
  client,
  editing,
  order,
  initial,
  items,
  warehouses,
  partners,
  withFee,
}: FormProps): ReactElement {
  const { t } = useTranslation();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<OutsourcingFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validateOutsourcingForm(current, t),
    setErrors,
    skipComboboxBlur: true,
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const set = <K extends keyof OutsourcingFormValues>(
    key: K,
    value: OutsourcingFormValues[K],
  ): void => {
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => (old[key] === undefined ? old : { ...old, [key]: undefined }));
  };
  const setLine = useCallback(
    (section: 'productLines' | 'materialLines', key: string, patch: Partial<OutsourceLineDraft>): void => {
      setValues((old) => ({
        ...old,
        [section]: old[section].map((line) =>
          line.key === key ? { ...line, ...patch } : line,
        ),
      }));
    },
    [],
  );
  const addLine = (section: 'productLines' | 'materialLines'): void => {
    setValues((old) => ({
      ...old,
      [section]: [...old[section], newOutsourceLine(`${section}-${old[section].length}`)],
    }));
  };
  const removeLine = (section: 'productLines' | 'materialLines', key: string): void => {
    setValues((old) => ({
      ...old,
      [section]: old[section].filter((line) => line.key !== key),
    }));
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = validateOutsourcingForm(values, t);
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;
    setBusy(true);
    setError(undefined);
    try {
      const input = createInputOf(values, withFee);
      const saved = editing && order
        ? await client.update(order.id, input)
        : await client.create(input);
      toaster.show({
        type: 'success',
        title: editing
          ? t('outsourcing.toasts.saved', { docNo: saved.docNo })
          : t('outsourcing.toasts.created', { docNo: saved.docNo }),
      });
      await navigate(
        {
          pathname: `/outsourcing-orders/${encodeURIComponent(saved.id)}`,
          search: location.search,
        },
        { replace: true },
      );
    } catch (next) {
      setError(errorText(next, t));
      setErrors(outsourceFieldErrors(next, t));
    } finally {
      setBusy(false);
    }
  };

  const leavePage = (): void => {
    void navigate(
      {
        pathname: editing && order
          ? `/outsourcing-orders/${encodeURIComponent(order.id)}`
          : '/outsourcing-orders',
        search: location.search,
      },
      { replace: true },
    );
  };

  const itemOpts = itemChoices(items ?? [], t('orderDocs.form.inactiveItem'));
  const warehouseOpts = (warehouses ?? []).map((one) => ({
    value: one.id,
    label: one.name,
    disabled: one.status !== 'active',
  }));
  // 供应商选项端点只回在用的，不用 status 再裁一次。
  const partnerOpts = (partners ?? []).map((one) => ({
    value: one.id,
    label: one.name,
  }));

  const linesColumns = (
    section: 'productLines' | 'materialLines',
  ): ColumnDef<OutsourceLineDraft>[] => [
    {
      id: 'index',
      header: '#',
      cell: ({ row }) => (
        <span className='text-muted-foreground tabular-nums'>{row.index + 1}</span>
      ),
    },
    {
      id: 'item',
      header: t('outsourcing.fields.item'),
      cell: ({ row }) => {
        const line = row.original;
        return (
          <CellField
            invalid={Boolean(errors[`item-${line.key}`])}
            error={errors[`item-${line.key}`]}
          >
            <Select
              items={itemOpts}
              // 新行是空串，选中后变成标识：两态都给受控值，避免同页另一处同样的警告。
              value={line.itemId || null}
              onValueChange={(value) => {
                const chosen = items?.find((item) => item.id === value);
                setLine(section, line.key, {
                  itemId: value ?? '',
                  unitCode: chosen?.unitCode ?? '',
                });
              }}
              disabled={busy}
            >
              <SelectTrigger aria-label={t('outsourcing.fields.item')}>
                <SelectValue placeholder={t('outsourcing.form.choose')} />
              </SelectTrigger>
              <SelectContent>
                {itemOpts.map((option) => (
                  <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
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
      id: 'qty',
      header: t('outsourcing.fields.qty'),
      cell: ({ row }) => {
        const line = row.original;
        return (
          <CellField
            invalid={Boolean(errors[`qty-${line.key}`])}
            error={errors[`qty-${line.key}`]}
          >
            <NumberField
              id={`${formId}-qty-${line.key}`}
              label={t('outsourcing.fields.qty')}
              min={0}
              step={1}
              unit={line.unitCode || undefined}
              value={line.qty}
              onChange={(value) => setLine(section, line.key, { qty: value })}
              disabled={busy}
            />
          </CellField>
        );
      },
    },
    {
      id: 'note',
      header: t('outsourcing.fields.note'),
      cell: ({ row }) => {
        const line = row.original;
        return (
          <Input
            aria-label={t('outsourcing.fields.note')}
            value={line.note}
            onChange={(event) => setLine(section, line.key, { note: event.target.value })}
            disabled={busy}
          />
        );
      },
    },
    {
      id: 'remove',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }) => (
        <Button
          type='button'
          variant='ghost'
          size='sm'
          aria-label={t('outsourcing.lines.remove')}
          disabled={busy}
          onClick={() => removeLine(section, row.original.key)}
        >
          {t('outsourcing.lines.remove')}
        </Button>
      ),
    },
  ];

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={editing ? t('outsourcing.editTitle') : t('outsourcing.newTitle')}
          description={
            editing
              ? t('outsourcing.editDescription', { docNo: order?.docNo ?? '' })
              : t('outsourcing.newDescription')
          }
          actions={
            <>
              <Button variant='outline' disabled={busy} onClick={leavePage}>
                {t('actions.cancel')}
              </Button>
              <PendingButton type='submit' form={formId} busy={busy} action='save'>
                {editing ? t('actions.save') : t('outsourcing.actions.create')}
              </PendingButton>
            </>
          }
        />
        <FeedbackForm
          onBlur={onBlur}
          id={formId}
          data-testid='outsourcing-form'
          onSubmit={(event) => void onSubmit(event)}
          values={() => values}
          savedValues={initial}
          className='flex flex-col gap-6'
        >
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DetailSection title={t('outsourcing.form.header')}>
            <FieldGroup className='gap-x-4 sm:grid sm:grid-cols-2'>
              <PageField id={`${formId}-recordDate`} label={t('outsourcing.fields.recordDate')} required error={errors.recordDate}>
                <DateField
                  id={`${formId}-recordDate`}
                  ariaLabel={t('outsourcing.fields.recordDate')}
                  value={values.recordDate}
                  onChange={(value) => set('recordDate', value)}
                  disabled={busy}
                />
              </PageField>
              <SelectField
                id={`${formId}-partnerId`}
                label={t('outsourcing.fields.partner')}
                required
                error={errors.partnerId}
                value={values.partnerId}
                onChange={(value) => set('partnerId', value)}
                options={partnerOpts}
                placeholder={t('erp.partyPick.supplier')}
                disabled={busy}
              />
              <SelectField
                id={`${formId}-sourceWarehouseId`}
                label={t('outsourcing.fields.sourceWarehouse')}
                required
                error={errors.sourceWarehouseId}
                value={values.sourceWarehouseId}
                onChange={(value) => set('sourceWarehouseId', value)}
                options={warehouseOpts}
                placeholder={t('outsourcing.form.choose')}
                disabled={busy}
              />
              <SelectField
                id={`${formId}-targetWarehouseId`}
                label={t('outsourcing.fields.targetWarehouse')}
                required
                error={errors.targetWarehouseId}
                value={values.targetWarehouseId}
                onChange={(value) => set('targetWarehouseId', value)}
                options={warehouseOpts}
                placeholder={t('outsourcing.form.choose')}
                disabled={busy}
              />
              {/* 没有 feeView 的会话连这个字段都不渲染，不只是禁用。 */}
              {withFee ? (
                <PageField
                  id={`${formId}-processingFee`}
                  label={t('outsourcing.fields.processingFee')}
                  error={errors.processingFee}
                >
                  <AmountField
                    id={`${formId}-processingFee`}
                    label={t('outsourcing.fields.processingFee')}
                    min={0}
                    value={values.processingFee}
                    onChange={(value) => set('processingFee', value)}
                    disabled={busy}
                  />
                </PageField>
              ) : null}
              <PageField
                id={`${formId}-remark`}
                label={t('outsourcing.fields.remark')}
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
          <DetailSection title={t('outsourcing.lines.product')}>
            {errors.productLines ? (
              <p role='alert' className='text-sm text-destructive'>
                {errors.productLines}
              </p>
            ) : null}
            <Button type='button' variant='outline' onClick={() => addLine('productLines')} disabled={busy}>
              {t('outsourcing.lines.addProduct')}
            </Button>
            <LinesTable
              columns={linesColumns('productLines')}
              rows={values.productLines}
              getRowId={(line) => line.key}
              emptyMessage={t('outsourcing.lines.empty')}
            />
          </DetailSection>
          <DetailSection title={t('outsourcing.lines.material')}>
            {errors.materialLines ? (
              <p role='alert' className='text-sm text-destructive'>
                {errors.materialLines}
              </p>
            ) : null}
            <Button type='button' variant='outline' onClick={() => addLine('materialLines')} disabled={busy}>
              {t('outsourcing.lines.addMaterial')}
            </Button>
            <LinesTable
              columns={linesColumns('materialLines')}
              rows={values.materialLines}
              getRowId={(line) => line.key}
              emptyMessage={t('outsourcing.lines.empty')}
            />
          </DetailSection>
        </FeedbackForm>
      </PageContainer>
    </RouteChildPage>
  );
}
