import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { FeedbackForm } from '#components/feedback-form';
import { useOptionPage } from '#components/erp/options';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { NumberField } from '#components/erp/number-field';
import { PendingButton } from '#components/pending-button';
import { RouteChildPage } from '#components/route-child-page';
import { Button } from '#components/ui/button';
import { DateField } from '#components/erp/date-field';
import { Textarea } from '#components/ui/textarea';

import { today } from '../orders/model.js';
import { CellField, PageField } from '../returns/fields.js';
import { SelectField } from './fields.js';
import {
  ProductionMaterialsClient,
  type IssueDoc,
  type WarehouseOption,
  type WorkOrderOption,
} from './client.js';
import {
  emptyReturnForm,
  errorHint,
  parseQty,
  returnInputOf,
  validateReturnForm,
  type ReturnFormValues,
  type ReturnLineDraft,
} from './model.js';
import {
  INVENTORY_RESOURCE,
  ISSUE_RESOURCE,
  RETURN_RESOURCE,
  WORK_ORDERS_RESOURCE,
} from './page-id.js';

function FormShell({ children }: { readonly children: ReactNode }): ReactElement {
  const { t } = useTranslation();
  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={t('productionMaterials.newReturnTitle')}
          description={t('productionMaterials.newReturnDescription')}
        />
        {children}
      </PageContainer>
    </RouteChildPage>
  );
}

/** 新建退料单：退的是已领的物料，数量必须指向原领料行且不超过未退余额。 */
export default function ReturnFormPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const navigate = useNavigate();
  const formId = useId();
  const client = useMemo(() => new ProductionMaterialsClient(api), [api]);

  const create = useCan({ resource: RETURN_RESOURCE, action: 'create' });
  const workOrderView = useCan({ resource: WORK_ORDERS_RESOURCE, action: 'view' });
  const warehouseView = useCan({ resource: INVENTORY_RESOURCE, action: 'warehouseView' });
  const issueView = useCan({ resource: ISSUE_RESOURCE, action: 'view' });
  const returnView = useCan({ resource: RETURN_RESOURCE, action: 'view' });

  // RS-MFG-015：内部生产单详情把来源工单放在 query 上，新建页直接带出来。
  const [searchParams] = useSearchParams();
  const prefillWorkOrderId = searchParams.get('workOrderId') ?? '';
  const initial = useMemo(
    () => ({
      ...emptyReturnForm(today()),
      ...(prefillWorkOrderId === '' ? {} : { workOrderId: prefillWorkOrderId }),
    }),
    [prefillWorkOrderId],
  );
  const [values, setValues] = useState<ReturnFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [workOrders, setWorkOrders] = useState<readonly WorkOrderOption[]>([]);
  const warehouses = useOptionPage<WarehouseOption>('warehouses?status=active', warehouseView.can);
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  // 放在所有提前返回之前，保证每种渲染路径的 hook 数量一致；仓库默认值与提交时一致。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) =>
      validateReturnForm(
        {
          ...current,
          warehouseId: current.warehouseId || warehouses.items?.[0]?.id || '',
        },
        t,
      ),
    setErrors,
    skipComboboxBlur: true,
  });


  useEffect(() => {
    if (!workOrderView.can) return;
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const rows = await client.issueableWorkOrders();
        if (active && !controller.signal.aborted) setWorkOrders(rows);
      } catch {
        // 下拉取数失败时留空选项。
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, workOrderView.can]);

  useEffect(() => {
    const id = values.workOrderId;
    if (!id) return;
    const controller = new AbortController();
    let active = true;
    void (async () => {
      let issues: readonly IssueDoc[] = [];
      let returned: ReadonlyMap<string, number> = new Map<string, number>();
      if (issueView.can) {
        try {
          issues = (await client.listIssues({ workOrderId: id, pageSize: 100 })).items;
        } catch {
          // 取不到领料行时留空，提交前校验不让空明细通过。
        }
      }
      if (returnView.can) {
        try {
          returned = await client.returnedByWorkOrder(id);
        } catch {
          // 已退数量取不到就按 0 显示，服务端仍会按未退余额校验。
        }
      }
      if (!active || controller.signal.aborted) return;
      const lines: ReturnLineDraft[] = issues
        .filter((doc) => doc.status !== 'void')
        .flatMap((doc) =>
          doc.lines.map((line) => ({
            key: line.id,
            issueLineId: line.id,
            itemId: line.itemId,
            itemLabel: `${line.item.code} ${line.item.name}`,
            issuedQty: line.qty,
            returnedQty: returned.get(line.id) ?? 0,
            qty: '',
            note: '',
          })),
        );
      setValues((old) => ({ ...old, lines }));
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, values.workOrderId, issueView.can, returnView.can]);

  if (create.isPending)
    return <FormShell><p role='status' className='text-sm text-muted-foreground'>{t('status.loading')}</p></FormShell>;
  if (!create.can)
    return <FormShell><p role='status' className='text-sm text-muted-foreground'>{t('erp.form.noWrite')}</p></FormShell>;

  // 仓库选项异步到达后只作默认值；选过就不覆盖，也不重置明细。
  const effectiveWarehouse = values.warehouseId || warehouses.items?.[0]?.id || '';

  const workOrderChoices = workOrders.map((order) => ({
    value: order.id,
    label: `${order.docNo} ${order.product?.name ?? ''}`.trim(),
  }));
  const warehouseChoices = (warehouses.items ?? []).map((warehouse) => ({
    value: warehouse.id,
    label: `${warehouse.code} ${warehouse.name}`,
  }));

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const submitted = { ...values, warehouseId: effectiveWarehouse };
    const found = validateReturnForm(submitted, t);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setActionError(undefined);
    try {
      await client.createReturn(returnInputOf(submitted));
      toaster.show({ type: 'success', title: t('productionMaterials.toasts.returnCreated') });
      await navigate('../');
    } catch (cause) {
      setActionError(errorHint(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const setLine = (key: string, patch: Partial<ReturnLineDraft>): void =>
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    }));

  return (
    <FormShell>
      <FeedbackForm
        onBlur={onBlur}
        id={formId}
        onSubmit={(event) => void onSubmit(event)}
        values={() => values}
        savedValues={initial}
        className='flex flex-col gap-6'
      >
        <div className='grid gap-4 sm:grid-cols-2'>
          <SelectField
            id={`${formId}-workOrderId`}
            label={t('productionMaterials.fields.workOrder')}
            required
            error={errors.workOrderId}
            value={values.workOrderId}
            options={workOrderChoices}
            placeholder={t('productionMaterials.placeholders.workOrder')}
            onChange={(value) =>
              setValues((old) => ({
                ...old,
                workOrderId: value,
                workOrderLabel: workOrderChoices.find((choice) => choice.value === value)?.label ?? '',
                lines: [],
              }))
            }
          />
          <SelectField
            id={`${formId}-warehouseId`}
            label={t('productionMaterials.fields.warehouse')}
            required
            error={errors.warehouseId}
            value={effectiveWarehouse}
            options={warehouseChoices}
            placeholder={t('productionMaterials.placeholders.warehouse')}
            onChange={(value) => setValues((old) => ({ ...old, warehouseId: value }))}
          />
          <PageField id={`${formId}-return-date`} label={t('productionMaterials.fields.returnDate')}>
            <DateField
              id={`${formId}-return-date`}
              ariaLabel={t('productionMaterials.fields.returnDate')}
              value={values.returnDate}
              onChange={(value) => setValues((old) => ({ ...old, returnDate: value }))}
            />
          </PageField>
        </div>

        <section className='flex flex-col gap-4'>
          <h3 className='text-sm font-semibold'>{t('productionMaterials.sections.returnLines')}</h3>
          {errors.lines ? <p role='alert' className='text-sm text-destructive'>{errors.lines}</p> : null}
          {values.lines.map((line, index) => {
            const remain = line.issuedQty - line.returnedQty;
            const qty = parseQty(line.qty);
            const over = qty !== undefined && qty > remain;
            return (
              <div key={line.key} className='flex flex-col gap-3 rounded-lg border p-4'>
                <div className='flex flex-wrap items-center gap-2 text-sm'>
                  <span className='font-medium'>{index + 1}.</span>
                  <span className='font-medium'>{line.itemLabel}</span>
                </div>
                <div className='grid gap-3 sm:grid-cols-3'>
                  <CellField invalid={over} error={errors[`return-${line.key}`]}>
                    <NumberField
                      id={`${formId}-qty-${line.key}`}
                      label={t('productionMaterials.fields.returnQty')}
                      min={0}
                      step={1}
                      value={line.qty}
                      onChange={(value) => setLine(line.key, { qty: value })}
                    />
                  </CellField>
                  <PageField id={`${formId}-issued-${line.key}`} label={t('productionMaterials.fields.issuedQty')}>
                    <span id={`${formId}-issued-${line.key}`} className='tabular-nums'>{line.issuedQty.toFixed(2)}</span>
                  </PageField>
                  <PageField id={`${formId}-remain-${line.key}`} label={t('productionMaterials.fields.remainQty')}>
                    <span id={`${formId}-remain-${line.key}`} className='tabular-nums'>{remain.toFixed(2)}</span>
                  </PageField>
                </div>
                {over ? (
                  <p role='alert' className='text-sm text-destructive'>
                    {t('productionMaterials.errors.returnExceed')}
                  </p>
                ) : null}
                <PageField id={`${formId}-note-${line.key}`} label={t('productionMaterials.fields.note')} error={errors[`note-${line.key}`]}>
                  <Textarea
                    id={`${formId}-note-${line.key}`}
                    aria-label={t('productionMaterials.fields.note')}
                    value={line.note}
                    onChange={(event) => setLine(line.key, { note: event.target.value })}
                  />
                </PageField>
              </div>
            );
          })}
        </section>

        <PageField id={`${formId}-remark`} label={t('productionMaterials.fields.remark')} error={errors.remark}>
          <Textarea
            id={`${formId}-remark`}
            aria-label={t('productionMaterials.fields.remark')}
            value={values.remark}
            onChange={(event) => setValues((old) => ({ ...old, remark: event.target.value }))}
          />
        </PageField>
        {actionError ? <p role='alert' className='text-sm text-destructive'>{actionError}</p> : null}
        <div className='flex justify-end gap-2'>
          <Button type='button' variant='outline' onClick={() => { void navigate('../'); }}>{t('actions.cancel')}</Button>
          <PendingButton type='submit' busy={busy} action='save'>{t('productionMaterials.actions.save')}</PendingButton>
        </div>
      </FeedbackForm>
    </FormShell>
  );
}
