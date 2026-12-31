import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

import type { FieldErrors, FormApi } from '#components/erp/form-dialog';
import {
  FormDialog,
  FormField,
  FormGrid,
  ReadonlyField,
} from '#components/erp/form-dialog';
import { DateField } from '#components/erp/date-field';
import { PersonSelect } from '#components/erp/person-select';
import { personSelectLabels } from '#components/erp/select-labels';
import { FormRoute } from '#components/erp/form-route';
import { NumberField } from '#components/erp/number-field';
import { useOptionPage } from '#components/erp/options';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { WorkOrdersClient } from './client.js';
import type { CreateWorkOrderInput } from './model.js';

interface SalesOrderRow {
  readonly id: string;
  readonly orderNo: string;
  readonly lines?: readonly {
    readonly id: string;
    readonly itemId: string;
    readonly qty: number;
    readonly remainingQty?: number;
  }[];
}
interface ItemRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}
interface RouteRow {
  readonly id: string;
  readonly docNo: string;
  readonly name: string;
  readonly productId: string;
  readonly active?: boolean;
}
interface StepRow {
  readonly id?: string;
  readonly operationId: string;
  readonly stepNo: number;
}
interface OperationRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active?: boolean;
}

interface WorkOrderFormValues {
  readonly name: string;
  readonly plannedStartAt: string;
  readonly plannedEndAt: string;
  readonly ownerUserId: string;
  readonly priority: string;
  readonly mode: 'sales' | 'manual';
  readonly salesOrderId: string;
  readonly productId: string;
  readonly planQty: string;
  readonly processRouteId: string;
  readonly operationQtys: Readonly<Record<string, string>>;
}

import { dayText } from './dates.js';
const defaultStart = dayText(new Date());
const defaultEnd = dayText(new Date(Date.now() + 24 * 60 * 60 * 1000));

const EMPTY: WorkOrderFormValues = {
  name: '',
  plannedStartAt: defaultStart,
  plannedEndAt: defaultEnd,
  ownerUserId: '',
  priority: 'normal',
  mode: 'sales',
  salesOrderId: '',
  productId: '',
  planQty: '',
  processRouteId: '',
  operationQtys: {},
};

/** 选中销售订单后带出成品与数量；详情端点只回摘要与行，没有金额。 */
function SalesOrderSync({
  api,
  salesOrderId,
  set,
}: {
  readonly api: ReturnType<typeof useApiClient>;
  readonly salesOrderId: string;
  readonly set: FormApi<WorkOrderFormValues>['set'];
}): null {
  useEffect(() => {
    if (!salesOrderId) return;
    let alive = true;
    void api
      .request<SalesOrderRow>({
        path: `sales-orders/${encodeURIComponent(salesOrderId)}`,
      })
      .then((order) => {
        const line = order.lines?.[0];
        if (!alive || line === undefined) return;
        set('productId', line.itemId);
        set('planQty', String(line.remainingQty ?? line.qty));
      })
      .catch(() => {
        // 读不到销售订单时保留手工填写的成品与数量，不让整个表单失效。
      });
    return () => {
      alive = false;
    };
  }, [api, salesOrderId, set]);
  return null;
}

/** 工艺流程带出工序行；每行的计划数量可改，缺省跟工单计划数一致。 */
function RouteStepsSync({
  steps,
  planQty,
  set,
}: {
  readonly steps: readonly StepRow[];
  readonly planQty: string;
  readonly set: FormApi<WorkOrderFormValues>['set'];
}): null {
  useEffect(() => {
    if (steps.length === 0) return;
    const next: Record<string, string> = {};
    for (const step of steps) next[step.operationId] = planQty;
    set('operationQtys', next);
  }, [steps, planQty, set]);
  return null;
}

/** 新建工单：从销售订单选择或手工建单，工序只能由启用的同成品工艺流程带出。 */
export default function WorkOrderNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new WorkOrdersClient(api), [api]);
  const create = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'create',
  });
  const title = t('workOrders.newTitle');
  const sales = useOptionPage<SalesOrderRow>('sales-orders', create.can);
  const items = useOptionPage<ItemRow>('items', create.can);
  const operations = useOptionPage<OperationRow>('operations', create.can);
  const routes = useOptionPage<RouteRow>(
    'process-routes?active=active',
    create.can,
  );
  // 工序按已选流程取；没选流程时端点不发请求。
  const [routeId, setRouteId] = useState('');
  const routeSteps = useOptionPage<StepRow>(
    routeId ? `process-routes/${encodeURIComponent(routeId)}/steps` : 'process-routes/__none__/steps',
    create.can && routeId !== '',
  );

  return (
    <FormRoute title={title} pending={create.isPending} allowed={create.can}>
      <FormDialog<WorkOrderFormValues, { id: string }>
        title={title}
        description={t('workOrders.newDescription')}
        submitLabel={t('erp.actions.save')}
        action='save'
        size='wide'
        initialValues={EMPTY}
        validate={(values): FieldErrors => {
          const errors: Record<string, string | undefined> = {};
          if (!values.productId) errors.productId = t('erp.form.required');
          if (
            values.planQty === '' ||
            !Number.isFinite(Number(values.planQty)) ||
            Number(values.planQty) <= 0
          )
            errors.planQty = t('erp.errors.invalid');
          return errors;
        }}
        save={async (values) => {
          const body: CreateWorkOrderInput = {
            productId: values.productId,
            planQty: Number(values.planQty),
            name: values.name === '' ? null : values.name,
            plannedStartAt: values.plannedStartAt === '' ? null : new Date(`${values.plannedStartAt}T00:00:00.000Z`).toISOString(),
            plannedEndAt: values.plannedEndAt === '' ? null : new Date(`${values.plannedEndAt}T00:00:00.000Z`).toISOString(),
            ownerUserId: values.ownerUserId === '' ? null : values.ownerUserId,
            priority: values.priority,
          };
          if (values.mode === 'sales' && values.salesOrderId)
            body.salesOrderId = values.salesOrderId;
          const steps = routeSteps.items ?? [];
          if (values.processRouteId && steps.length > 0) {
            body.processRouteId = values.processRouteId;
            body.operations = steps.map((step) => ({
              operationId: step.operationId,
              planQty: Number(
                values.operationQtys[step.operationId] ?? values.planQty,
              ),
            }));
          }
          // 带规则码的错误原样交给 FormDialog，由它按码取词条；不能在这里包成普通 Error。
          return client.create(body);
        }}
        onSuccess={() =>
          toaster.show({
            type: 'success',
            title: t('workOrders.toasts.created'),
          })
        }
      >
        {(form) => {
          const values = form.values;
          const set = form.set;
          const selectedSales = values.mode === 'sales';
          // 工艺流程只列启用且成品与当前成品一致的；成品未定时不列。
          const matchedRoutes = (routes.items ?? []).filter(
            (route) =>
              route.active !== false &&
              values.productId !== '' &&
              route.productId === values.productId,
          );
          const steps = routeSteps.items ?? [];
          const selectedItem = (items.items ?? []).find(
            (item) => item.id === values.productId,
          );
          const operationName = (id: string): string => {
            const one = (operations.items ?? []).find((op) => op.id === id);
            return one ? `${one.code} ${one.name}` : id;
          };
          return (
            <>
              <SalesOrderSync
                api={api}
                salesOrderId={selectedSales ? values.salesOrderId : ''}
                set={set}
              />
              <RouteStepsSync
                steps={steps}
                planQty={values.planQty}
                set={set}
              />
              <FormGrid>
                <FormField name='mode' label={t('workOrders.fields.mode')}>
                  {(id) => (
                    <Select
                      value={values.mode}
                      onValueChange={(next) => {
                        set('mode', next as 'sales' | 'manual');
                        set('salesOrderId', '');
                        set('productId', '');
                        set('planQty', '');
                        set('processRouteId', '');
                        set('operationQtys', {});
                        setRouteId('');
                      }}
                    >
                      <SelectTrigger
                        id={id}
                        aria-label={t('workOrders.fields.mode')}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value='sales'>
                          {t('workOrders.mode.sales')}
                        </SelectItem>
                        <SelectItem value='manual'>
                          {t('workOrders.mode.manual')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
                {selectedSales ? (
                  <FormField
                    name='salesOrderId'
                    label={t('workOrders.fields.salesOrder')}
                  >
                    {(id) => (
                      <Select
                        value={values.salesOrderId}
                        onValueChange={(next) => {
                          set('salesOrderId', String(next));
                          set('processRouteId', '');
                          set('operationQtys', {});
                          setRouteId('');
                        }}
                      >
                        <SelectTrigger
                          id={id}
                          aria-label={t('workOrders.fields.salesOrder')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(sales.items ?? []).map((order) => (
                            <SelectItem key={order.id} value={order.id}>
                              {order.orderNo}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </FormField>
                ) : (
                  <FormField
                    name='productId'
                    label={t('workOrders.fields.product')}
                    required
                  >
                    {(id) => (
                      <Select
                        value={values.productId}
                        onValueChange={(next) => {
                          set('productId', String(next));
                          set('processRouteId', '');
                          set('operationQtys', {});
                          setRouteId('');
                        }}
                      >
                        <SelectTrigger
                          id={id}
                          aria-label={t('workOrders.fields.product')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(items.items ?? []).map((item) => (
                            <SelectItem key={item.id} value={item.id}>
                              {item.code} {item.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </FormField>
                )}
                {selectedSales ? (
                  <ReadonlyField
                    label={t('workOrders.fields.product')}
                    value={
                      selectedItem
                        ? `${selectedItem.code} ${selectedItem.name}`
                        : values.productId || '—'
                    }
                  />
                ) : null}
                <FormField
                  name='planQty'
                  label={t('workOrders.fields.planQty')}
                  required
                >
                  {(id) => (
                    <NumberField
                      id={id}
                      label={t('workOrders.fields.planQty')}
                      value={values.planQty}
                      onChange={(value) => set('planQty', value)}
                      min={0}
                      step={1}
                      precision={4}
                      required
                    />
                  )}
                </FormField>
                <FormField
                  name='name'
                  label={t('workOrders.fields.name')}
                >
                  {(id) => (
                    <Input
                      id={id}
                      aria-label={t('workOrders.fields.name')}
                      value={values.name}
                      onChange={(event) => set('name', event.target.value)}
                    />
                  )}
                </FormField>
                <FormField
                  name='plannedStartAt'
                  label={t('workOrders.fields.plannedStartAt')}
                >
                  {(id) => (
                    <DateField
                      id={id}
                      value={values.plannedStartAt}
                      onChange={(value) => set('plannedStartAt', value)}
                      ariaLabel={t('workOrders.fields.plannedStartAt')}
                    />
                  )}
                </FormField>
                <FormField
                  name='plannedEndAt'
                  label={t('workOrders.fields.plannedEndAt')}
                >
                  {(id) => (
                    <DateField
                      id={id}
                      value={values.plannedEndAt}
                      onChange={(value) => set('plannedEndAt', value)}
                      ariaLabel={t('workOrders.fields.plannedEndAt')}
                    />
                  )}
                </FormField>
                <FormField
                  name='ownerUserId'
                  label={t('workOrders.fields.owner')}
                >
                  {(id) => (
                    <PersonSelect
                      id={id}
                      value={values.ownerUserId}
                      onChange={(value) => set('ownerUserId', value)}
                      labels={personSelectLabels(t, t('workOrders.fields.owner'))}
                    />
                  )}
                </FormField>
                <FormField
                  name='priority'
                  label={t('workOrders.fields.priority')}
                >
                  {(id) => (
                    <Select
                      value={values.priority}
                      onValueChange={(next) => set('priority', String(next))}
                    >
                      <SelectTrigger id={id} aria-label={t('workOrders.fields.priority')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value='normal'>
                          {t('workOrders.priority.normal')}
                        </SelectItem>
                        <SelectItem value='urgent'>
                          {t('workOrders.priority.urgent')}
                        </SelectItem>
                        <SelectItem value='top'>
                          {t('workOrders.priority.top')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
                <FormField
                  name='processRouteId'
                  label={t('workOrders.fields.processRoute')}
                >
                  {(id) => (
                    <Select
                      value={values.processRouteId}
                      onValueChange={(next) => {
                        set('processRouteId', String(next));
                        set('operationQtys', {});
                        setRouteId(String(next));
                      }}
                    >
                      <SelectTrigger
                        id={id}
                        aria-label={t('workOrders.fields.processRoute')}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {matchedRoutes.map((route) => (
                          <SelectItem key={route.id} value={route.id}>
                            {route.docNo} {route.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
              </FormGrid>
              {values.productId !== '' &&
              !routes.loading &&
              routes.error === undefined &&
              routes.items !== undefined &&
              matchedRoutes.length === 0 ? (
                <Alert variant='destructive'>
                  <AlertDescription>
                    {t('workOrders.warnings.noMatchingRoute')}
                  </AlertDescription>
                </Alert>
              ) : null}
              {steps.length > 0 ? (
                <div className='flex flex-col gap-3'>
                  <h3 className='text-sm font-medium'>
                    {t('workOrders.fields.operations')}
                  </h3>
                  {steps.map((step) => {
                    const label = `${operationName(step.operationId)}${t('workOrders.fields.planQty')}`;
                    return (
                      <FormField
                        key={step.operationId}
                        name={`operation-${step.operationId}`}
                        label={label}
                      >
                        {(id) => (
                          <Input
                            id={id}
                            type='number'
                            aria-label={label}
                            value={values.operationQtys[step.operationId] ?? ''}
                            onChange={(event) =>
                              set('operationQtys', {
                                ...values.operationQtys,
                                [step.operationId]: event.target.value,
                              })
                            }
                          />
                        )}
                      </FormField>
                    );
                  })}
                </div>
              ) : null}
            </>
          );
        }}
      </FormDialog>
    </FormRoute>
  );
}
