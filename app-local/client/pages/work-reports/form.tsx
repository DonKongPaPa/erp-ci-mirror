import { useApiClient, useToaster } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useId, useMemo, useState, type ReactElement } from 'react';
import { Link } from 'react-router';

import { PendingButton } from '#components/pending-button';
import { ScanField } from '#components/erp/scan-field';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from '#components/ui/empty';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { WORK_ORDERS_PATH } from '../work-orders/page-id.js';
import { ProductUnitsClient } from '../product-units/client.js';
import { PRODUCT_UNITS_RESOURCE } from '../product-units/page-id.js';
import {
  WorkReportsClient,
  type DefectRow,
  type EmployeeOption,
  type ShiftRow,
  type WorkOrderDetail,
  type WorkOrderOperationRow,
  type WorkOrderRow,
  type WorkReportRow,
} from './client.js';
import { workReportErrorText } from './errors.js';
import { operationOptionText } from './model.js';

const SELECT_CONTENT_CLASS =
  'w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal';

/** 新建与草稿编辑共用的一张报工单。请求体的键、类型与服务端 schema 逐字段对齐。 */
export function WorkReportForm({
  mode,
  initial,
  onDone,
}: {
  readonly mode: 'create' | 'edit';
  readonly initial?: WorkReportRow;
  readonly onDone?: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const { session } = useAuthentication();
  const root = useCan('unrestricted');
  const orderList = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'view',
  });
  const client = useMemo(() => new WorkReportsClient(api), [api]);
  const units = useMemo(() => new ProductUnitsClient(api), [api]);
  const lockGroupId = useId();
  // R-092：窄读动作决定扫码块显隐；没有 lookup 的请求体与旧路径逐字节一致。
  const unitLookup = useCan({
    resource: PRODUCT_UNITS_RESOURCE,
    action: 'lookup',
  });

  const [orders, setOrders] = useState<readonly WorkOrderRow[]>([]);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [orderId, setOrderId] = useState(initial?.workOrderId ?? '');
  const [detail, setDetail] = useState<WorkOrderDetail>();
  const [operationId, setOperationId] = useState(
    initial?.workOrderOperationId ?? '',
  );
  const [shifts, setShifts] = useState<readonly ShiftRow[]>([]);
  const [shiftId, setShiftId] = useState(initial?.shiftId ?? '');
  const [defects, setDefects] = useState<readonly DefectRow[]>([]);
  const [defectItemId, setDefectItemId] = useState(initial?.defectItemId ?? '');
  const [employees, setEmployees] = useState<readonly EmployeeOption[]>([]);
  const [employeeId, setEmployeeId] = useState(initial?.employee.userId ?? '');
  const [goodQty, setGoodQty] = useState(
    initial ? String(initial.goodQty) : '',
  );
  const [badQty, setBadQty] = useState(initial ? String(initial.badQty) : '');
  const [simultaneousComplete, setSimultaneousComplete] = useState(
    initial?.simultaneousComplete ?? false,
  );
  // RS-MFG-013：设备与备注随记录保存，草稿可改；良品率仍由服务端读时算。
  const [equipment, setEquipment] = useState(initial?.equipment ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [productUnitCode, setProductUnitCode] = useState('');
  const [unitFound, setUnitFound] = useState(false);

  const sessionUserId = String(session?.user?.id ?? '');
  // 会话只带账号标识与显示名；不为了显示一个人名去给别的角色加 employees.view。
  const linkedSelf = employees.find((person) => person.userId === sessionUserId);
  const selfLabel =
    linkedSelf?.name?.trim() ||
    session?.user?.name?.trim() ||
    t('workReports.employee.unlinked');
  const optionLabel = (person: EmployeeOption): string =>
    person.name?.trim() || t('workReports.employee.unlinked');
  // 管理员默认报工人可能没有员工档案：补一条同 id 的选项，让下拉显示名字而不是 UUID。
  const extraOptions: EmployeeOption[] = [];
  if (sessionUserId) extraOptions.push({ userId: sessionUserId, name: selfLabel });
  if (initial && !extraOptions.some((option) => option.userId === initial.employee.userId))
    extraOptions.push(initial.employee);
  const employeeOptions = [
    ...extraOptions,
    ...employees.filter(
      (person) => !extraOptions.some((option) => option.userId === person.userId),
    ),
  ];
  // 代报只认会话身份：非 root 的请求体一律写自己，界面也不给换人的入口。
  const reporter = root.can ? employeeId : sessionUserId;

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [orderPage, shiftPage, defectPage] = await Promise.all([
          client.reportableWorkOrders(),
          client.shifts(),
          client.defectItems(),
        ]);
        if (!alive) return;
        setOrders(orderPage.items);
        setOrdersLoaded(true);
        setShifts(shiftPage.items.filter((shift) => shift.active));
        setDefects(defectPage.items.filter((defect) => defect.active));
      } catch (next) {
        if (alive) setError(workReportErrorText(next, t));
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, t]);

  // 只有不受限权限集的指派人能换员工，这份名单也只在这时才取。
  useEffect(() => {
    if (root.isPending || !root.can) return;
    let alive = true;
    void (async () => {
      try {
        const result = await client.employees();
        if (!alive) return;
        setEmployees(result.data);
        setEmployeeId((old) => (old ? old : sessionUserId));
      } catch (next) {
        if (alive) setError(workReportErrorText(next, t));
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, root.can, root.isPending, sessionUserId, t]);

  // 编辑时回填那张报工所属工单的工序行；新建时由用户选工单后触发。
  useEffect(() => {
    if (mode !== 'edit' || !orderId) return;
    let alive = true;
    void (async () => {
      try {
        const result = await client.workOrder(orderId);
        if (alive) setDetail(result);
      } catch (next) {
        if (alive) setError(workReportErrorText(next, t));
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, mode, orderId, t]);

  const pickOrder = async (id: string): Promise<void> => {
    setOrderId(id);
    setDetail(undefined);
    setOperationId('');
    // 换工单就丢掉上一次定位到的码，避免把别的工单的码提交上去。
    setProductUnitCode('');
    setUnitFound(false);
    if (!id) return;
    try {
      setDetail(await client.workOrder(id));
    } catch (next) {
      setError(workReportErrorText(next, t));
    }
  };

  /** 两条解码路径都打同一个 lookup；工序列表直接取该码所属工单返回的工序。 */
  const applyUnit = async (code: string): Promise<void> => {
    try {
      const found = await units.lookup(code);
      setProductUnitCode(found.unitCode);
      setUnitFound(true);
      setError(undefined);
      setOperationId('');
      setOrderId(found.workOrderId);
      setDetail({
        id: found.workOrderId,
        docNo: found.workOrderNo ?? found.workOrderId,
        planQty: 0,
        status: '',
        operations: found.operations.map((operation) => ({
          id: operation.workOrderOperationId,
          operationId: operation.workOrderOperationId,
          operation: { code: '', name: operation.operationName ?? '' },
          stepNo: operation.stepNo,
          planQty: 0,
          goodQty: 0,
          badQty: 0,
          status: operation.status,
        })),
      });
      setOrders((old) =>
        old.some((order) => order.id === found.workOrderId)
          ? old
          : [
              ...old,
              {
                id: found.workOrderId,
                docNo: found.workOrderNo ?? found.workOrderId,
                planQty: 0,
                status: '',
              },
            ],
      );
    } catch (next) {
      setError(workReportErrorText(next, t));
    }
  };

  const good = Number(goodQty);
  const bad = Number(badQty);
  const operations: readonly WorkOrderOperationRow[] = detail?.operations ?? [];

  const submit = async (status: 'draft' | 'posted'): Promise<void> => {
    if (!operationId || !shiftId || !reporter) {
      setError(t('workReports.errors.required'));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      if (mode === 'create') {
        await client.create({
          workOrderOperationId: operationId,
          shiftId,
          employeeUserId: reporter,
          goodQty: good,
          badQty: bad,
          defectItemId: bad > 0 ? defectItemId || null : null,
          simultaneousComplete,
          equipment: equipment.trim() === '' ? null : equipment.trim(),
          note: note.trim() === '' ? null : note.trim(),
          status,
          ...(unitLookup.can && productUnitCode !== ''
            ? { productUnitCode }
            : {}),
        });
      } else {
        await client.update(String(initial?.id ?? ''), {
          shiftId,
          employeeUserId: reporter,
          goodQty: good,
          badQty: bad,
          defectItemId: bad > 0 ? defectItemId || null : null,
          simultaneousComplete,
          equipment: equipment.trim() === '' ? null : equipment.trim(),
          note: note.trim() === '' ? null : note.trim(),
        });
      }
      toaster.show({
        type: 'success',
        title: t(
          status === 'posted'
            ? 'workReports.toasts.posted'
            : 'workReports.toasts.saved',
        ),
      });
      onDone?.();
    } catch (next) {
      setError(workReportErrorText(next, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className='flex max-w-3xl flex-col gap-6'>
      {mode === 'create' && ordersLoaded && orders.length === 0 ? (
        <Empty className='border border-dashed'>
          <EmptyHeader>
            <EmptyTitle>{t('workReports.noOnlineOrders')}</EmptyTitle>
          </EmptyHeader>
          {orderList.can ? (
            <EmptyContent>
              <Button
                size='sm'
                nativeButton={false}
                render={<Link to={WORK_ORDERS_PATH} />}
              >
                {t('workReports.actions.goToWorkOrders')}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : null}
      {mode === 'create' && unitLookup.can ? (
        <div className='flex flex-col gap-2 rounded-lg border border-border p-4'>
          <h2 className='text-sm font-medium'>
            {t('workReports.productUnits.title')}
          </h2>
          <p className='text-sm text-muted-foreground'>
            {t('workReports.productUnits.hint')}
          </p>
          <ScanField
            label={t('workReports.productUnits.scanLabel')}
            placeholder={t('workReports.productUnits.placeholder')}
            actionLabel={t('workReports.productUnits.action')}
            disabled={busy}
            onCode={(code) => void applyUnit(code)}
          />
          {unitFound ? (
            <p role='status' className='text-sm text-muted-foreground'>
              {t('workReports.productUnits.found')}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className='grid gap-4 sm:grid-cols-2'>
        <label className='flex flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('workReports.fields.workOrder')}
          </span>
          <Select
            items={orders.map((order) => ({
              value: order.id,
              label: `${order.docNo} ${order.product?.name ?? ''}`.trim(),
            }))}
            value={orderId}
            onValueChange={(next) => void pickOrder(String(next))}
          >
            <SelectTrigger className='w-full' aria-label={t('workReports.fields.workOrder')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {orders.map((order) => (
                <SelectItem key={order.id} value={order.id}>
                  {`${order.docNo} ${order.product?.name ?? ''}`.trim()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <label className='flex flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('workReports.fields.operation')}
          </span>
          <Select
            items={operations.map((option) => ({
              value: option.id,
              label: operationOptionText(t, option),
            }))}
            value={operationId}
            onValueChange={(next) => setOperationId(String(next))}
          >
            <SelectTrigger className='w-full' aria-label={t('workReports.fields.operation')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {operations.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {operationOptionText(t, option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <label className='flex flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('workReports.fields.shift')}
          </span>
          <Select
            items={shifts.map((shift) => ({
              value: shift.id,
              label: shift.title,
            }))}
            value={shiftId}
            onValueChange={(next) => setShiftId(String(next))}
          >
            <SelectTrigger className='w-full' aria-label={t('workReports.fields.shift')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {shifts.map((shift) => (
                <SelectItem key={shift.id} value={shift.id}>
                  {shift.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        {root.can ? (
          <label className='flex flex-col gap-1.5'>
            <span className='text-sm font-medium'>
              {t('workReports.fields.employee')}
            </span>
            <Select
              items={employeeOptions.map((person) => ({
                value: person.userId,
                label: optionLabel(person),
              }))}
              value={employeeId}
              onValueChange={(next) => setEmployeeId(String(next))}
            >
              <SelectTrigger className='w-full' aria-label={t('workReports.fields.employee')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {employeeOptions.map((person) => (
                  <SelectItem key={person.userId} value={person.userId}>
                    {optionLabel(person)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        ) : (
          <div className='flex flex-col gap-1.5'>
            <span className='text-sm font-medium'>
              {t('workReports.fields.employeeReadOnly')}
            </span>
            <span className='text-sm'>{selfLabel}</span>
            <span className='text-xs text-muted-foreground'>
              {t('workReports.employee.selfHint')}
            </span>
          </div>
        )}

        <label className='flex flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('workReports.fields.goodQty')}
          </span>
          <Input
            type='number'
            min={0}
            step={1}
            aria-label={t('workReports.fields.goodQty')}
            value={goodQty}
            onChange={(event) => setGoodQty(event.target.value)}
          />
        </label>

        <label className='flex flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('workReports.fields.badQty')}
          </span>
          <Input
            type='number'
            min={0}
            step={1}
            aria-label={t('workReports.fields.badQty')}
            value={badQty}
            onChange={(event) => setBadQty(event.target.value)}
          />
        </label>

        {/* RS-MFG-013：设备与备注随记录保存；可空。 */}
        <label className='flex flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('workReports.fields.equipment')}
          </span>
          <Input
            aria-label={t('workReports.fields.equipment')}
            value={equipment}
            onChange={(event) => setEquipment(event.target.value)}
          />
        </label>
      </div>

      <label className='flex max-w-3xl flex-col gap-1.5'>
        <span className='text-sm font-medium'>
          {t('workReports.fields.note')}
        </span>
        <Textarea
          aria-label={t('workReports.fields.note')}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>

      {bad > 0 ? (
        <label className='flex max-w-sm flex-col gap-1.5'>
          <span className='text-sm font-medium'>
            {t('workReports.fields.defectItem')}
          </span>
          <Select
            items={defects.map((defect) => ({
              value: defect.id,
              label: `${defect.code ?? ''} ${defect.name}`.trim(),
            }))}
            value={defectItemId}
            onValueChange={(next) => setDefectItemId(String(next))}
          >
            <SelectTrigger
              className='w-full'
              aria-label={t('workReports.fields.defectItem')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {defects.map((defect) => (
                <SelectItem key={defect.id} value={defect.id}>
                  {`${defect.code ?? ''} ${defect.name}`.trim()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      ) : null}

      <label className='flex items-center gap-2 text-sm'>
        <Checkbox
          checked={simultaneousComplete}
          onCheckedChange={(next) => setSimultaneousComplete(next === true)}
        />
        {t('workReports.fields.simultaneousComplete')}
      </label>

      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : null}

      <div className='flex flex-wrap gap-3'>
        <PendingButton
          type='button'
          lockGroup={lockGroupId}
          busy={busy}
          action='save'
          onClick={() => void submit('draft')}
        >
          {t('workReports.actions.saveDraft')}
        </PendingButton>
        {mode === 'create' ? (
          <PendingButton
            type='button'
            variant='outline'
            lockGroup={lockGroupId}
            busy={busy}
            action='post'
            onClick={() => void submit('posted')}
          >
            {t('workReports.actions.post')}
          </PendingButton>
        ) : null}
      </div>
    </div>
  );
}
