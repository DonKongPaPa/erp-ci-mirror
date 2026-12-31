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
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';

import { round4, today } from '../orders/model.js';
import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { CellField, PageField } from '../returns/fields.js';
import { SelectField } from './fields.js';
import {
  ProductionMaterialsClient,
  type ExplodeTotal,
  type ItemOption,
  type WarehouseOption,
  type WorkOrderOption,
} from './client.js';
import {
  emptyIssueForm,
  errorHint,
  issueInputOf,
  parseQty,
  validateIssueForm,
  type IssueFormValues,
  type IssueLineDraft,
} from './model.js';
import {
  BOMS_RESOURCE,
  INVENTORY_RESOURCE,
  ISSUE_RESOURCE,
  ITEMS_RESOURCE,
  WORK_ORDERS_RESOURCE,
} from './page-id.js';

function FormShell({ children }: { readonly children: ReactNode }): ReactElement {
  const { t } = useTranslation();
  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={t('productionMaterials.newIssueTitle')}
          description={t('productionMaterials.newIssueDescription')}
        />
        {children}
      </PageContainer>
    </RouteChildPage>
  );
}

/** 新建领料单：工单（只列 online / completed）→ BOM 带出计划量与已领 → 填本次数量。 */
export default function IssueFormPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const navigate = useNavigate();
  const formId = useId();
  const client = useMemo(() => new ProductionMaterialsClient(api), [api]);

  const create = useCan({ resource: ISSUE_RESOURCE, action: 'create' });
  const workOrderView = useCan({ resource: WORK_ORDERS_RESOURCE, action: 'view' });
  const bomExplode = useCan({ resource: BOMS_RESOURCE, action: 'explode' });
  const warehouseView = useCan({ resource: INVENTORY_RESOURCE, action: 'warehouseView' });
  const itemsView = useCan({ resource: ITEMS_RESOURCE, action: 'view' });
  const issueView = useCan({ resource: ISSUE_RESOURCE, action: 'view' });

  // RS-MFG-015：内部生产单详情把来源工单放在 query 上，新建页直接带出来。
  const [searchParams] = useSearchParams();
  const prefillWorkOrderId = searchParams.get('workOrderId') ?? '';
  const initial = useMemo(
    () => ({
      ...emptyIssueForm(today()),
      ...(prefillWorkOrderId === '' ? {} : { workOrderId: prefillWorkOrderId }),
    }),
    [prefillWorkOrderId],
  );
  const [values, setValues] = useState<IssueFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  // 和订单、出入库表单同一套离开守卫：保存成功后先清未保存状态、放行离开，再导航。
  const leave = usePageLeave(touched && !saved, busy);
  const [workOrders, setWorkOrders] = useState<readonly WorkOrderOption[]>([]);
  const warehouses = useOptionPage<WarehouseOption>('warehouses?status=active', warehouseView.can);
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  // 放在所有提前返回之前，保证每种渲染路径的 hook 数量一致；仓库默认值与提交时一致。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) =>
      validateIssueForm(
        {
          ...current,
          warehouseId: current.warehouseId || warehouses.items?.[0]?.id || '',
        },
        t,
      ),
    setErrors,
    skipComboboxBlur: true,
  });

  const items = useOptionPage<ItemOption>('items?status=active', itemsView.can);

  useEffect(() => {
    if (!workOrderView.can) return;
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const rows = await client.issueableWorkOrders();
        if (active && !controller.signal.aborted) setWorkOrders(rows);
      } catch {
        // 工单下拉取数失败时只留空选项，错误由提交校验兜底。
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, workOrderView.can]);

  /** 选工单后服务端带出计划消耗量与累计已领；没有 boms.explode 时留一行让用户手填。 */
  useEffect(() => {
    const id = values.workOrderId;
    if (!id) return;
    const controller = new AbortController();
    let active = true;
    void (async () => {
      let totals: readonly ExplodeTotal[] = [];
      let nodeIds = new Map<string, string>();
      let planQty = 0;
      if (bomExplode.can) {
        try {
          const order = await client.workOrder(id);
          planQty = order.planQty;
          const asOf = order.lockedBom?.effectiveFrom ?? order.demandDate ?? today();
          const exploded = await client.explode(order.productId, asOf);
          totals = exploded.totals;
          nodeIds = new Map(exploded.nodes.map((node) => [node.itemId, node.nodeId]));
        } catch {
          // BOM 展开失败时不猜测计划量；服务端建单仍会按锁定版本重算。
        }
      }
      let issued: ReadonlyMap<string, number> = new Map<string, number>();
      if (issueView.can) {
        try {
          issued = await client.issuedByWorkOrder(id);
        } catch {
          // 已领取不到就以 0 显示，提交前仍能靠 service 校验拦住。
        }
      }
      if (!active || controller.signal.aborted) return;
      const lines: IssueLineDraft[] = totals.length
        ? totals.map((total) => ({
            key: total.itemId,
            itemId: total.itemId,
            itemLabel: `${total.code} ${total.name}`,
            // R-155 S3（R12Q-08 默认「乘」）：计划消耗量 = BOM 单耗 × 工单计划数。
            plannedQty: round4(total.qty * planQty),
            bomNodeId: nodeIds.get(total.itemId) ?? total.bomNodeId ?? '',
            issuedQty: issued.get(total.itemId) ?? 0,
            warehouseId: '',
            batchNo: '',
            qty: '',
            note: '',
          }))
        : [{ key: 'blank', itemId: '', itemLabel: '', plannedQty: 0, bomNodeId: '', issuedQty: 0, warehouseId: '', batchNo: '', qty: '', note: '' }];
      setValues((old) => ({ ...old, lines }));
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, values.workOrderId, bomExplode.can, issueView.can]);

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
  const itemChoices = (items.items ?? []).map((item) => ({
    value: item.id,
    label: `${item.code} ${item.name}`,
    disabled: item.status !== 'active',
  }));

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const submitted = { ...values, warehouseId: effectiveWarehouse };
    const found = validateIssueForm(submitted, t);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setActionError(undefined);
    try {
      await client.createIssue(issueInputOf(submitted));
      toaster.show({ type: 'success', title: t('productionMaterials.toasts.issueCreated') });
      setSaved(true);
      // 放行这一次的离开，否则慢请求下「未保存」守卫会把成功后的导航挡住。
      leave.allow();
      await navigate('../');
    } catch (cause) {
      setActionError(errorHint(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const setLine = (key: string, patch: Partial<IssueLineDraft>): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    }));
  };

  // 超耗只提示、不拦截：服务端只写 over_issued。
  const isOverIssued = (line: IssueLineDraft): boolean => {
    const qty = parseQty(line.qty);
    return qty !== undefined && line.issuedQty + qty > line.plannedQty;
  };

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
        {leave.dialog}
        <div className='grid gap-4 sm:grid-cols-2'>
          <SelectField
            id={`${formId}-workOrderId`}
            label={t('productionMaterials.fields.workOrder')}
            required
            error={errors.workOrderId}
            value={values.workOrderId}
            options={workOrderChoices}
            placeholder={t('productionMaterials.placeholders.workOrder')}
            onChange={(value) => {
              setTouched(true);
              setValues((old) => ({
                ...old,
                workOrderId: value,
                workOrderLabel: workOrderChoices.find((choice) => choice.value === value)?.label ?? '',
                lines: [],
              }));
            }}
          />
          <SelectField
            id={`${formId}-warehouseId`}
            label={t('productionMaterials.fields.warehouse')}
            required
            error={errors.warehouseId}
            value={effectiveWarehouse}
            options={warehouseChoices}
            placeholder={t('productionMaterials.placeholders.warehouse')}
            onChange={(value) => {
              setTouched(true);
              setValues((old) => ({ ...old, warehouseId: value }));
            }}
          />
          <PageField id={`${formId}-issue-date`} label={t('productionMaterials.fields.issueDate')}>
            <DateField
              id={`${formId}-issue-date`}
              ariaLabel={t('productionMaterials.fields.issueDate')}
              value={values.issueDate}
              onChange={(value) => {
                setTouched(true);
                setValues((old) => ({ ...old, issueDate: value }));
              }}
            />
          </PageField>
          <PageField
            id={`${formId}-taker-department`}
            label={t('productionMaterials.fields.takerDepartment')}
            hint={t('productionMaterials.hints.takerDepartment')}
          >
            <Input id={`${formId}-taker-department`} aria-label={t('productionMaterials.fields.takerDepartment')} disabled value={t('productionMaterials.hints.takerDepartment')} />
          </PageField>
        </div>

        <section className='flex flex-col gap-4'>
          <h3 className='text-sm font-semibold'>{t('productionMaterials.sections.lines')}</h3>
          <p role='status' className='text-sm text-muted-foreground' data-testid='issue-lines-summary'>
            {t('productionMaterials.hints.issueLines', { count: values.lines.length })}
          </p>
          {errors.lines ? <p role='alert' className='text-sm text-destructive'>{errors.lines}</p> : null}
          {values.lines.map((line, index) => {
            const over = isOverIssued(line);
            return (
              <div key={line.key} className='flex flex-col gap-3 rounded-lg border p-4'>
                <div className='flex flex-wrap items-center gap-2 text-sm'>
                  <span className='font-medium'>{index + 1}.</span>
                  <span className='font-medium'>{line.itemLabel || t('productionMaterials.placeholders.item')}</span>
                </div>
                <div className='grid gap-3 sm:grid-cols-2'>
                  <SelectField
                    id={`${formId}-item-${line.key}`}
                    label={t('productionMaterials.fields.item')}
                    error={errors[`item-${line.key}`]}
                    value={line.itemId}
                    options={itemChoices}
                    onChange={(value) => {
                      const item = items.items?.find((entry) => entry.id === value);
                      setLine(line.key, {
                        itemId: value,
                        itemLabel: item ? `${item.code} ${item.name}` : '',
                      });
                    }}
                  />
                  <CellField
                    invalid={errors[`qty-${line.key}`] !== undefined}
                    error={errors[`qty-${line.key}`]}
                  >
                    <NumberField
                      id={`${formId}-qty-${line.key}`}
                      label={t('productionMaterials.fields.thisQty')}
                      min={0}
                      step={1}
                      value={line.qty}
                      onChange={(value) => setLine(line.key, { qty: value })}
                    />
                  </CellField>
                  <PageField id={`${formId}-issued-${line.key}`} label={t('productionMaterials.fields.issuedQty')}>
                    <span id={`${formId}-issued-${line.key}`} className='tabular-nums'>
                      {line.issuedQty.toFixed(2)}
                    </span>
                  </PageField>
                  <PageField id={`${formId}-planned-${line.key}`} label={t('productionMaterials.fields.plannedQty')}>
                    <span id={`${formId}-planned-${line.key}`} className='tabular-nums'>
                      {line.plannedQty.toFixed(2)}
                    </span>
                  </PageField>
                </div>
                {over ? (
                  <p
                    role='status'
                    className='text-sm text-muted-foreground'
                    data-testid={`issue-over-${line.key}`}
                  >
                    {t('productionMaterials.hints.overIssue')}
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
          <Button
            type='button'
            variant='outline'
            onClick={() => {
              setTouched(true);
              setValues((old) => ({
                ...old,
                lines: [...old.lines, {
                  key: `line-${old.lines.length}-${Date.now()}`,
                  itemId: '', itemLabel: '', plannedQty: 0, bomNodeId: '', issuedQty: 0,
                  warehouseId: '', batchNo: '', qty: '', note: '',
                }],
              }));
            }}
          >
            {t('productionMaterials.actions.addLine')}
          </Button>
        </section>

        <PageField id={`${formId}-remark`} label={t('productionMaterials.fields.remark')} error={errors.remark}>
          <Textarea
            id={`${formId}-remark`}
            aria-label={t('productionMaterials.fields.remark')}
            value={values.remark}
            onChange={(event) => {
              setTouched(true);
              setValues((old) => ({ ...old, remark: event.target.value }));
            }}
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
