import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, type ReactElement } from 'react';

import { DateField } from '#components/erp/date-field';
import { DepartmentSelect } from '#components/erp/department-select';
import type { FieldErrors, FormApi } from '#components/erp/form-dialog';
import {
  FormDialog,
  FormField,
  FormGrid,
} from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { ItemSearchSelect } from '#components/erp/item-search-select';
import { NumberField } from '#components/erp/number-field';
import { useOptionPage } from '#components/erp/options';
import { PersonSelect } from '#components/erp/person-select';
import {
  archiveSelectLabels,
  personSelectLabels,
} from '#components/erp/select-labels';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';

import {
  InternalProductionClient,
  type CreateInternalOrderInput,
} from './client.js';
import { INTERNAL_PRODUCTION_RESOURCE } from './page-id.js';

interface SalesOrderRow {
  readonly id: string;
  readonly orderNo: string;
}

interface LineDraft {
  readonly key: string;
  readonly section: 'product' | 'material';
  readonly itemId: string;
  readonly plannedQty: string;
  readonly note: string;
}

interface InternalOrderFormValues {
  readonly demandDate: string;
  readonly productionDepartmentId: string;
  readonly productionUserId: string;
  readonly salesOrderId: string;
  readonly remark: string;
  readonly lines: readonly LineDraft[];
}

const EMPTY: InternalOrderFormValues = {
  demandDate: '',
  productionDepartmentId: '',
  productionUserId: '',
  salesOrderId: '',
  remark: '',
  lines: [
    { key: 'line-1', section: 'product', itemId: '', plannedQty: '', note: '' },
  ],
};

/**
 * 没有 bizOptions.view 时提交被禁用：把说明写进 asyncErrors，由 FormDialog 的
 * blockSubmitOn 拦住按钮；validate 里的同名错误兜住回车提交。
 */
function PermissionBlock({
  setError,
  message,
}: {
  readonly setError: FormApi<InternalOrderFormValues>['setError'];
  readonly message?: string;
}): null {
  useEffect(() => {
    if (message !== undefined) setError('bizOptions', message);
  }, [message, setError]);
  return null;
}

function lineErrors(
  values: InternalOrderFormValues,
  t: ReturnType<typeof useTranslation>['t'],
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.productionDepartmentId) {
    errors.productionDepartmentId = t('erp.form.required');
  }
  if (!values.productionUserId) {
    errors.productionUserId = t('erp.form.required');
  }
  if (values.lines.length === 0) errors.lines = t('erp.form.required');
  for (const line of values.lines) {
    if (!line.itemId) errors[`lines-${line.key}-item`] = t('erp.form.required');
    const qty = line.plannedQty.trim() === '' ? Number.NaN : Number(line.plannedQty);
    if (!(Number.isFinite(qty) && qty > 0)) {
      errors[`lines-${line.key}-qty`] = t('erp.errors.invalid');
    }
  }
  return errors;
}

/** R-155 S5：新建内部生产单（`/internal-production-orders/new`），保存为草稿。 */
export default function InternalProductionNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new InternalProductionClient(api), [api]);
  const create = useCan({
    resource: { type: 'composite', id: INTERNAL_PRODUCTION_RESOURCE },
    action: 'create',
  });
  const bizOptions = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const salesOrdersView = useCan({
    resource: { type: 'composite', id: 'salesOrders' },
    action: 'view',
  });
  const title = t('internalProduction.newTitle');
  // 销售订单是可选字段：没有 salesOrders.view 就不渲染、也不请求。
  const salesOrders = useOptionPage<SalesOrderRow>(
    'sales-orders',
    create.can && salesOrdersView.can,
  );
  const missingOptions = !bizOptions.can;
  const missingOptionsText = missingOptions
    ? t('internalProduction.permissions.noOptions')
    : undefined;

  return (
    <FormRoute
      title={title}
      pending={create.isPending || bizOptions.isPending || salesOrdersView.isPending}
      allowed={create.can}
    >
      <FormDialog<InternalOrderFormValues, { readonly id: string }>
        title={title}
        description={t('internalProduction.newDescription')}
        submitLabel={t('erp.actions.save')}
        action='save'
        initialValues={EMPTY}
        blockSubmitOn={['bizOptions']}
        validate={(values): FieldErrors => {
          const found: Record<string, string | undefined> = { ...lineErrors(values, t) };
          if (missingOptionsText !== undefined) found.bizOptions = missingOptionsText;
          return found;
        }}
        save={async (values) => {
          const body: CreateInternalOrderInput = {
            productionDepartmentId: values.productionDepartmentId,
            productionUserId: values.productionUserId,
            lines: values.lines.map((line) => ({
              section: line.section,
              itemId: line.itemId,
              plannedQty: Number(line.plannedQty),
              ...(line.note === '' ? {} : { note: line.note }),
            })),
            ...(values.demandDate === '' ? {} : { demandDate: values.demandDate }),
            ...(values.salesOrderId === '' ? {} : { salesOrderId: values.salesOrderId }),
            ...(values.remark === '' ? {} : { remark: values.remark }),
          };
          return client.create(body);
        }}
        onSuccess={() =>
          toaster.show({
            type: 'success',
            title: t('internalProduction.toasts.created'),
          })
        }
      >
        {(form) => {
          const values = form.values;
          const set = form.set;
          const updateLine = (key: string, patch: Partial<LineDraft>): void => {
            set(
              'lines',
              values.lines.map((line) =>
                line.key === key ? { ...line, ...patch } : line,
              ),
            );
          };
          return (
            <>
              <PermissionBlock
                setError={form.setError}
                message={missingOptionsText}
              />
              {missingOptionsText !== undefined ? (
                <p role='status' className='text-sm text-destructive'>
                  {missingOptionsText}
                </p>
              ) : null}
              <FormGrid>
                <FormField
                  name='demandDate'
                  label={t('internalProduction.fields.demandDate')}
                >
                  {(id) => (
                    <DateField
                      id={id}
                      value={values.demandDate}
                      onChange={(value) => set('demandDate', value)}
                      ariaLabel={t('internalProduction.fields.demandDate')}
                    />
                  )}
                </FormField>
                {!missingOptions ? (
                  <>
                    <FormField
                      name='productionDepartmentId'
                      label={t('internalProduction.fields.productionDepartment')}
                      required
                    >
                      {(id) => (
                        <DepartmentSelect
                          id={id}
                          value={values.productionDepartmentId}
                          onChange={(value) => set('productionDepartmentId', value)}
                          labels={archiveSelectLabels(
                            t,
                            t('internalProduction.fields.productionDepartment'),
                          )}
                        />
                      )}
                    </FormField>
                    <FormField
                      name='productionUserId'
                      label={t('internalProduction.fields.productionUser')}
                      required
                    >
                      {(id) => (
                        <PersonSelect
                          id={id}
                          value={values.productionUserId}
                          onChange={(value) => set('productionUserId', value)}
                          labels={personSelectLabels(
                            t,
                            t('internalProduction.fields.productionUser'),
                          )}
                        />
                      )}
                    </FormField>
                  </>
                ) : null}
                {salesOrdersView.can ? (
                  <FormField
                    name='salesOrderId'
                    label={t('internalProduction.fields.salesOrder')}
                  >
                    {(id) => (
                      <Select
                        value={values.salesOrderId}
                        onValueChange={(next) => set('salesOrderId', String(next))}
                      >
                        <SelectTrigger
                          id={id}
                          aria-label={t('internalProduction.fields.salesOrder')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
                          {(salesOrders.items ?? []).map((order) => (
                            <SelectItem key={order.id} value={order.id}>
                              {order.orderNo}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </FormField>
                ) : null}
              </FormGrid>
              <section className='flex flex-col gap-4'>
                <h3 className='text-sm font-medium'>
                  {t('internalProduction.sections.lines')}
                </h3>
                {form.errors.lines ? (
                  <p role='alert' className='text-sm text-destructive'>
                    {form.errors.lines}
                  </p>
                ) : null}
                {values.lines.map((line, index) => (
                  <div
                    key={line.key}
                    className='flex flex-col gap-3 rounded-lg border p-4'
                  >
                    <div className='flex items-center justify-between gap-2'>
                      <span className='text-sm font-medium'>{index + 1}.</span>
                      {values.lines.length > 1 ? (
                        <Button
                          type='button'
                          variant='ghost'
                          size='sm'
                          onClick={() =>
                            set(
                              'lines',
                              values.lines.filter((one) => one.key !== line.key),
                            )
                          }
                        >
                          {t('internalProduction.actions.removeLine')}
                        </Button>
                      ) : null}
                    </div>
                    <FormGrid>
                      <FormField
                        name={`lines-${line.key}-section`}
                        label={t('internalProduction.fields.section')}
                        required
                      >
                        {(id) => (
                          <Select
                            value={line.section}
                            onValueChange={(next) =>
                              updateLine(line.key, {
                                section: next as 'product' | 'material',
                              })
                            }
                          >
                            <SelectTrigger
                              id={id}
                              aria-label={t('internalProduction.fields.section')}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
                              <SelectItem value='product'>
                                {t('internalProduction.sections.product')}
                              </SelectItem>
                              <SelectItem value='material'>
                                {t('internalProduction.sections.material')}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        )}
                      </FormField>
                      <FormField
                        name={`lines-${line.key}-item`}
                        label={t('internalProduction.fields.item')}
                        required
                      >
                        {(id) => (
                          <ItemSearchSelect
                            id={id}
                            value={line.itemId}
                            onChange={(value) =>
                              updateLine(line.key, { itemId: value })
                            }
                            labels={archiveSelectLabels(
                              t,
                              t('internalProduction.fields.item'),
                            )}
                          />
                        )}
                      </FormField>
                      <FormField
                        name={`lines-${line.key}-qty`}
                        label={t('internalProduction.fields.plannedQty')}
                        required
                      >
                        {(id) => (
                          <NumberField
                            id={id}
                            label={t('internalProduction.fields.plannedQty')}
                            value={line.plannedQty}
                            onChange={(value) =>
                              updateLine(line.key, { plannedQty: value })
                            }
                            min={0}
                            step={1}
                            precision={4}
                            required
                          />
                        )}
                      </FormField>
                      <FormField
                        name={`lines-${line.key}-note`}
                        label={t('internalProduction.fields.lineNote')}
                      >
                        {(id) => (
                          <Input
                            id={id}
                            aria-label={t('internalProduction.fields.lineNote')}
                            value={line.note}
                            onChange={(event) =>
                              updateLine(line.key, { note: event.target.value })
                            }
                          />
                        )}
                      </FormField>
                    </FormGrid>
                  </div>
                ))}
                <div>
                  <Button
                    type='button'
                    variant='outline'
                    onClick={() =>
                      set('lines', [
                        ...values.lines,
                        {
                          key: `line-${values.lines.length + 1}-${Date.now()}`,
                          section: 'product',
                          itemId: '',
                          plannedQty: '',
                          note: '',
                        },
                      ])
                    }
                  >
                    {t('internalProduction.actions.addLine')}
                  </Button>
                </div>
              </section>
              <FormField
                name='remark'
                label={t('internalProduction.fields.remark')}
              >
                {(id) => (
                  <Textarea
                    id={id}
                    aria-label={t('internalProduction.fields.remark')}
                    value={values.remark}
                    onChange={(event) => set('remark', event.target.value)}
                  />
                )}
              </FormField>
            </>
          );
        }}
      </FormDialog>
    </FormRoute>
  );
}
