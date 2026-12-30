import {
  ApiClientError,
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  useLocation,
  useNavigate,
  useParams,
  useResolvedPath,
} from 'react-router';

import { AmountField } from '#components/erp/amount-field';
import { ContinueCreate } from '#components/erp/continue-create';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { DateField } from '#components/erp/date-field';
import { DetailSection } from '#components/erp/detail';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { errorText } from '#components/erp/messages';
import {
  dictChoices,
  partnerChoiceFrom,
  useDictEntries,
  withKnownChoices,
  type DictEntry,
} from '#components/erp/options';
import { PersonSelect } from '#components/erp/person-select';
import { personSelectLabels } from '#components/erp/select-labels';
import { useRecord } from '#components/erp/record';
import { ScanField } from '#components/erp/scan-field';
import { FeedbackForm } from '#components/feedback-form';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { RouteChildPage } from '#components/route-child-page';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { FieldGroup } from '#components/ui/field';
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
import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { formatAmount } from '../orders/model.js';
import {
  FinanceClient,
  type FinanceRecord,
  type PayableOrder,
  type PayableReconOption,
  type SaleOrderOption,
  type SupplierOption,
} from './client.js';
import type { FinanceKind } from './kinds.js';
import {
  emptyForm,
  fieldErrors,
  formOf,
  inputOf,
  validate,
  type FinanceFormValues,
  type FinanceLineDraft,
} from './model.js';
import { PayablePicker } from './payable-picker.js';
import { FINANCE_LIST_KEYS } from './list-keys.js';
import { FinanceField } from './fields.js';

/**
 * 新建、编辑支出记录与到票记录（`/expenses/new`、`/invoice-receipts/:id/edit`）。
 * 建单默认是草稿；有登记动作时可以直接「保存并登记」（请求体带 `confirm: true`）。
 * 明细选的是财务专用的待付款采购订单窄形状：没有明细、单价、备注、经办人。
 */
export function FinanceFormPage({
  kind,
  editing,
}: {
  readonly kind: FinanceKind;
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const params = useParams();
  const location = useLocation();
  const id = editing ? (params[kind.param] ?? '') : '';
  const client = useMemo(() => new FinanceClient(api), [api]);
  const view = useCan({ resource: kind.resource, action: 'view' });
  const create = useCan({ resource: kind.resource, action: 'create' });
  const update = useCan({ resource: kind.resource, action: 'update' });
  const confirm = useCan({ resource: kind.resource, action: 'confirm' });
  const dictView = useCan({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'view',
  });
  const optionsView = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const allowed = editing ? update.can : create.can;
  const pending = editing ? update.isPending || view.isPending : create.isPending;
  const record = useRecord<FinanceRecord>(
    `${kind.api}/${encodeURIComponent(id)}`,
    editing && view.can,
  );
  const types = useDictEntries(kind.typeDict, dictView.can);
  const funds = useDictEntries('fund_account', dictView.can);
  const projects = useDictEntries('project', dictView.can);
  const [payable, setPayable] = useState<readonly PayableOrder[]>([]);
  const [recons, setRecons] = useState<readonly PayableReconOption[]>([]);
  // RS-FIN-004：销售订单的可选项，只在支出新建时用，复用财务窄读端点。
  const [saleOrders, setSaleOrders] = useState<readonly SaleOrderOption[]>([]);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    if (!view.can) return;
    const controller = new AbortController();
    void client
      .payable({ pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) setPayable(page.items);
      })
      .catch(() => undefined);
    void client
      .payableReconOptions()
      .then((page) => {
        if (!controller.signal.aborted) setRecons(page.items);
      })
      .catch(() => undefined);
    void client
      .saleOrderOptions()
      .then((page) => {
        if (!controller.signal.aborted) setSaleOrders(page.items);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [client, view.can]);

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  const listLevel = {
    label: t(`navigation.${kind.l}`),
    to: { pathname: owner, search: useAncestorSearch(owner, FINANCE_LIST_KEYS) },
  };
  // RS-PUR-009（R-015 第三批）：供应商详情「付款」带 supplierId 跳进来；
  // 只在支出新建时读这个参数：预选供应商，绑定方式默认「不绑定单据」。
  const prefillSupplierId = !editing && kind.id === 'expense'
    ? (new URLSearchParams(location.search).get('supplierId') ?? '')
    : '';
  // R-021 条目 11：采购订单详情的「到票 / 付款」按钮带
  // `?purchaseOrderId=&supplierId=&amount=` 进新建页。三者都只作预填：
  // 上游订单填进第一行、供应商填进表头、金额填进第一行；用户可以改。
  // 有订单参数时两种单（到票 / 付款）都读 supplierId；只带 supplierId 的
  // 供应商详情「付款」仍走上面那条、保持「不绑定单据」的默认。
  const prefillSearch = new URLSearchParams(location.search);
  const prefillOrderId = editing ? '' : (prefillSearch.get('purchaseOrderId') ?? '');
  const prefillAmount = editing ? '' : (prefillSearch.get('amount') ?? '');
  const orderSupplierId =
    prefillOrderId === '' || editing
      ? ''
      : (prefillSearch.get('supplierId') ?? '');
  // RS-SAL-021：销售订单详情「支出」按钮带 `?salesOrderId=&customerId=` 进来。
  // 与采购侧 `purchaseOrderId` 同形：订单填进第一行、绑定方式预置为「销售订单」，
  // 两者都只是预填，用户随时可改。客户没有单独字段，也不需要新列：选中订单后
  // 由下面 saleOrderChoices 的「单号 · 客户名」标签把客户带出来。
  const salesPrefill = !editing && kind.id === 'expense';
  const prefillSaleOrderId = salesPrefill
    ? (prefillSearch.get('salesOrderId') ?? '')
    : '';
  const prefillCustomerId = salesPrefill
    ? (prefillSearch.get('customerId') ?? '')
    : '';
  const prefilled = (): FinanceFormValues => {
    if (prefillOrderId === '' && prefillAmount === '' && prefillSaleOrderId === '')
      return prefillSupplierId
        ? { ...emptyForm(), supplierId: prefillSupplierId, bindMode: 'none' as const }
        : emptyForm();
    const base = emptyForm();
    if (prefillSaleOrderId !== '')
      return {
        ...base,
        bindMode: 'sale_order' as const,
        lines: base.lines.map((line, index) =>
          index === 0
            ? { ...line, salesOrderId: prefillSaleOrderId, amount: prefillAmount }
            : line,
        ),
      };
    return {
      ...base,
      supplierId: orderSupplierId,
      lines: base.lines.map((line, index) =>
        index === 0
          ? {
              ...line,
              purchaseOrderId: prefillOrderId,
              amount: prefillAmount,
            }
          : line,
      ),
    };
  };
  const initialValues = record.data ? formOf(record.data) : prefilled();
  const title = editing ? t(`${kind.l}.editTitle`) : t(`${kind.l}.newTitle`);
  usePageBreadcrumb(
    editing
      ? [
          listLevel,
          { label: record.data?.docNo ?? t(`${kind.l}.detailTitle`) },
          { label: title },
        ]
      : [listLevel, { label: title }],
  );
  const description = editing
    ? t(`${kind.l}.editDescription`, { docNo: record.data?.docNo ?? '' })
    : t(`${kind.l}.newDescription`);

  const shell = (children: ReactNode): ReactElement => (
    <RouteChildPage>
      <PageContainer>
        <PageHeader title={title} description={description} />
        {children}
      </PageContainer>
    </RouteChildPage>
  );
  if (pending)
    return shell(<p role='status'>{t('status.loading')}</p>);
  if (!allowed) return shell(<p role='status'>{t('erp.form.noWrite')}</p>);
  if (editing && record.data === undefined)
    return shell(
      !view.can ? (
        <p role='alert'>{t('erp.errors.denied')}</p>
      ) : record.error !== undefined ? (
        <Alert variant='destructive'>
          <AlertDescription>{errorText(record.error, t)}</AlertDescription>
        </Alert>
      ) : (
        <p role='status'>{t('status.loading')}</p>
      ),
    );
  if (record.data && record.data.status !== 'draft')
    return shell(<Alert><AlertDescription>{t('finance.notDraft')}</AlertDescription></Alert>);

  return (
    <FinanceForm
      key={record.data?.updatedAt}
      kind={kind}
      client={client}
      initial={initialValues}
      record={record.data}
      types={types.items}
      funds={funds.items}
      projects={projects.items}
      personOptionsEnabled={optionsView.can}
      payable={payable}
      recons={recons}
      saleOrders={saleOrders}
      prefillSaleOrderId={prefillSaleOrderId}
      prefillCustomerId={prefillCustomerId}
      canConfirm={confirm.can}
      picking={picking}
      setPicking={setPicking}
    />
  );
}

/** RS-FIN-003 口径①：供应商档案带出的四个字段；用户改过的不再被档案覆盖。 */
const BANK_FIELDS = [
  'payeeName',
  'payeeAccountNo',
  'payeeBankName',
  'payeeBankCode',
] as const;
type BankField = (typeof BANK_FIELDS)[number];

/** 供应商档案 → 收款四列的补丁；用户改过的字段不出现在补丁里。 */
function bankPatchOf(
  supplier: SupplierOption,
  touched: ReadonlySet<BankField>,
): Partial<Record<BankField, string>> {
  const archive: Record<BankField, string> = {
    payeeName: supplier.name,
    payeeAccountNo: supplier.payeeAccountNo ?? '',
    payeeBankName: supplier.payeeBankName ?? '',
    payeeBankCode: supplier.payeeBankCode ?? '',
  };
  const patch: Partial<Record<BankField, string>> = {};
  for (const field of BANK_FIELDS) {
    if (!touched.has(field)) patch[field] = archive[field];
  }
  return patch;
}

interface FinanceFormProps {
  readonly kind: FinanceKind;
  readonly client: FinanceClient;
  readonly initial: FinanceFormValues;
  readonly record: FinanceRecord | undefined;
  readonly types: readonly DictEntry[] | undefined;
  readonly funds: readonly DictEntry[] | undefined;
  readonly projects: readonly DictEntry[] | undefined;
  readonly personOptionsEnabled: boolean;
  readonly payable: readonly PayableOrder[] | undefined;
  readonly recons: readonly PayableReconOption[];
  readonly saleOrders: readonly SaleOrderOption[];
  readonly prefillSaleOrderId: string;
  readonly prefillCustomerId: string;
  readonly canConfirm: boolean;
  readonly picking: boolean;
  readonly setPicking: (open: boolean) => void;
}

function FinanceForm({
  kind,
  client,
  initial,
  record,
  types,
  funds,
  projects,
  personOptionsEnabled,
  canConfirm,
  picking,
  setPicking,
  payable,
  recons,
  saleOrders,
  prefillSaleOrderId,
  prefillCustomerId,
}: FinanceFormProps): ReactElement {
  const safePayable = payable ?? [];
  const { t } = useTranslation();
  const { locale } = useLocale();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<FinanceFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validate(current, t),
    setErrors,
    skipComboboxBlur: true,
  });

  const [busy, setBusy] = useState(false);
  // RS-FIN-007：支出新建默认不勾「连续新建」（R-065:741 待确认 4 的建议）。
  const [continueCreate, setContinueCreate] = useState(false);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const [focus, setFocus] = useState<string>();
  const leave = usePageLeave(touched && !saved, busy);
  // RS-FIN-003 口径①：供应商档案的收款四列在这里取，因为新建页要以它为预填源。
  const [suppliers, setSuppliers] = useState<readonly SupplierOption[]>([]);
  // 供应商标识与用户改过的字段放进 ref：供应商选项在异步回调里落定时按它们判断，
  // 不在 effect 体内同步 setState（会撞 react-hooks/set-state-in-effect）。
  const supplierIdRef = useRef(initial.supplierId);
  const bankTouchedRef = useRef<Set<BankField>>(new Set());

  const set = <K extends keyof FinanceFormValues>(
    key: K,
    value: FinanceFormValues[K],
  ): void => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) =>
      old[key] === undefined ? old : { ...old, [key]: undefined },
    );
  };
  const setBank = (field: BankField, value: string): void => {
    bankTouchedRef.current.add(field);
    set(field, value);
  };
  /**
   * 选定供应商时从档案带出收款方与收款三列（R-065 补记待确认 1 甲 / 3 乙）。
   * 用户改过的字段保留；没有选供应商（含选「无」）时不动已有值。
   */
  const applySupplierBanks = (supplierId: string): void => {
    const picked = supplierId === ''
      ? undefined
      : suppliers.find((one) => one.id === supplierId);
    if (!picked) return;
    const patch = bankPatchOf(picked, bankTouchedRef.current);
    if (Object.keys(patch).length === 0) return;
    setValues((old) => ({ ...old, ...patch }));
  };

  // 新建页带 ?supplierId= 预填时，供应商选项是异步取的：取回后带出收款信息。
  // 编辑页打开时只显示单据快照（不自动用供应商档案覆盖历史值）。
  useEffect(() => {
    const controller = new AbortController();
    void client
      .supplierOptions()
      .then((page) => {
        if (controller.signal.aborted) return;
        setSuppliers(page.items);
        if (record !== undefined) return;
        const picked = page.items.find((one) => one.id === supplierIdRef.current);
        if (!picked) return;
        const patch = bankPatchOf(picked, bankTouchedRef.current);
        if (Object.keys(patch).length === 0) return;
        setValues((old) => ({ ...old, ...patch }));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [client, record]);

  const setLine = (key: string, patch: Partial<FinanceLineDraft>): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) =>
        line.key === key ? { ...line, ...patch } : line,
      ),
    }));
  };
  const addEmptyLine = (): void => {
    setTouched(true);
    setValues((old) => ({ ...old, lines: [...old.lines, { key: `new-${Date.now()}-${Math.random()}`, purchaseOrderId: '', payableReconId: '', salesOrderId: '', amount: '', note: '' }] }));
  };
  const removeLine = (key: string): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.filter((line) => line.key !== key),
    }));
  };

  useEffect(() => {
    if (!focus) return;
    document.getElementById(`${formId}-${focus}`)?.focus();
  }, [focus, formId]);

  const doSubmit = async (register: boolean): Promise<void> => {
    if (busy) return;
    const found = validate(values, t);
    setErrors(found);
    const first = Object.entries(found).find(([, message]) => message)?.[0];
    if (first) {
      setFocus(first);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      // R-152：编辑已有草稿时「保存并登记」先 PATCH 存草稿、再 POST confirm；
      // 服务端 update 不处理 confirm，只有新建才一次 POST 带 confirm: true。
      const input = inputOf(values, kind, !record && register);
      let result: FinanceRecord = record
        ? await client.update(kind.api, record.id, input)
        : await client.create(kind.api, input);
      if (record && register) {
        try {
          result = await client.confirm(kind.api, result.id);
        } catch (cause) {
          setError(
            t('finance.saveDraftRegisterFailed', {
              reason: errorText(cause, t),
            }),
          );
          return;
        }
      }
      toaster.show({
        type: 'success',
        title: register
          ? t(`${kind.l}.registeredToast`, { docNo: result.docNo })
          : record
            ? t(`${kind.l}.savedToast`, { docNo: result.docNo })
            : t(`${kind.l}.createdToast`, { docNo: result.docNo }),
      });
      setSaved(true);
      // RS-FIN-007：新建勾着「连续新建」时留在本页，保留日期、类型、资金账户、
      // 经办人、项目；明细与金额从头填，不带着上一张的单据引用。
      if (!record && continueCreate) {
        setValues((old) => ({
          ...emptyForm(),
          date: old.date,
          typeCode: old.typeCode,
          fundAccountCode: old.fundAccountCode,
          handlerUserId: old.handlerUserId,
          projectCode: old.projectCode,
        }));
        // 新单据重新开始：供应商与「用户改过的收款字段」不带到下一张。
        supplierIdRef.current = '';
        bankTouchedRef.current.clear();
        setErrors({});
        setTouched(false);
        setSaved(false);
        return;
      }
      leave.allow();
      // R-065:762 / 2026-12-13 主会话裁决：不勾「连续新建」保存后回列表；
      // 勾选时已在上面留在本页。编辑草稿仍回上一页（详情）。
      await navigate(
        record
          ? { pathname: '..', search: location.search }
          : { pathname: kind.base, search: location.search },
        { replace: true },
      );
    } catch (cause) {
      setError(errorText(cause, t));
      setErrors(fieldErrors(cause, values.lines, t));
      if (cause instanceof ApiClientError && cause.reason === 'FINANCE_NOT_DRAFT')
        void navigate({ pathname: '..', search: location.search }, { replace: true });
    } finally {
      setBusy(false);
    }
  };

  const typeChoices = dictChoices(types);
  const fundChoices = dictChoices(funds);
  const projectChoices = dictChoices(projects);
  // 选项端点只回在职员工与在用供应商；已停用对象在老单据/待付款订单上仍要按标识显示名称。
  const supplierChoices = withKnownChoices(
    (suppliers ?? []).map((one) => ({
      value: one.id,
      label: `${one.code} ${one.name}`,
    })),
    [
      partnerChoiceFrom(record?.supplier),
      partnerChoiceFrom(
        (payable ?? []).find((one) => one.supplier?.id === values.supplierId)?.supplier,
      ),
    ],
  );
  // RS-PUR-009：从供应商详情带 supplierId 跳进来时 bindMode 由代码预置为 none；
  // 与对账单表单同形给 items，Base UI 才能把预置值显示成「不绑定单据」而不是原始码。
  const bindChoices = [
    { value: 'purchase_order', label: t('finance.bindPurchaseOrder') },
    { value: 'sale_order', label: t('finance.bindSalesOrder') },
    { value: 'payable_recon', label: t('finance.bindPayableRecon') },
    { value: 'none', label: t('finance.bindNone') },
  ];
  const reconChoices = recons.map((one) => ({ value: one.id, label: `${one.docNo} (${one.reconDate})` }));
  const orderChoices = (payable ?? []).map((one) => ({
    value: one.id,
    label: `${one.orderNo} · ${one.supplier?.name ?? ''}`,
  }));
  // 订单窄读是异步取的；取回前用链接带来的标识占位，预填值不会显示成空白。
  // customerId 只作为「确实来自客户订单」的标记：表单没有客户字段，
  // 客户名一律由取回的订单摘要提供，不落一个不存在的客户列。
  const saleOrderFallback = prefillSaleOrderId && prefillCustomerId
    ? { value: prefillSaleOrderId, label: t('status.loading') }
    : null;
  const saleOrderChoices = withKnownChoices(
    saleOrders.map((one) => ({
      value: one.id,
      label: `${one.orderNo} · ${one.customer?.name ?? ''}`,
    })),
    [saleOrderFallback],
  );
  // RS-FIN-003：系统供应商只读——绑销售订单时没有供应商，取表单上选中的供应商；
  // 绑采购订单时取第一行的订单供应商（与详情同样的窄形状）。
  const systemSupplierName =
    values.bindMode === 'purchase_order'
      ? (payable ?? []).find((one) => one.id === values.lines[0]?.purchaseOrderId)?.supplier?.name ?? ''
      : (suppliers ?? []).find((one) => one.id === values.supplierId)?.name ?? '';

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={record ? t(`${kind.l}.editTitle`) : t(`${kind.l}.newTitle`)}
          description={
            record
              ? t(`${kind.l}.editDescription`, { docNo: record.docNo })
              : t(`${kind.l}.newDescription`)
          }
          actions={
            <>
              {!record ? (
                <ContinueCreate
                  checked={continueCreate}
                  onChange={setContinueCreate}
                  defaultChecked={false}
                  label={t('erp.continueCreate')}
                />
              ) : null}
              <Button variant='outline' disabled={busy} onClick={() => void navigate({ pathname: '..', search: location.search }, { replace: true })}>
                {t('actions.cancel')}
              </Button>
              {canConfirm ? (
                <PendingButton type='button' lockGroup={formId} busy={busy} action='post' onClick={() => void doSubmit(true)}>
                  {t('finance.saveAndRegister')}
                </PendingButton>
              ) : null}
              <PendingButton type='submit' form={formId} lockGroup={formId} busy={busy} action='save'>
                {t('finance.saveDraft')}
              </PendingButton>
            </>
          }
        />
        <FeedbackForm
          onBlur={onBlur}
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            void doSubmit(false);
          }}
          submitting={busy}
          values={() => values}
          savedValues={initial}
          className='flex flex-col gap-6'
        >
          {error ? <Alert variant='destructive'><AlertDescription>{error}</AlertDescription></Alert> : null}
          <DetailSection title={t('finance.header')}>
            <FieldGroup className='gap-x-4 sm:grid sm:grid-cols-2'>
              <FinanceField id={`${formId}-date`} label={t(kind.id === 'expense' ? 'finance.expenseDate' : 'finance.invoiceDate')} required error={errors.date}>
                <DateField
                  id={`${formId}-date`}
                  invalid={Boolean(errors.date)}
                  value={values.date}
                  onChange={(next) => set('date', next)}
                />
              </FinanceField>
              <FinanceField id={`${formId}-typeCode`} label={t(kind.id === 'expense' ? 'finance.expenseType' : 'finance.invoiceType')} error={errors.typeCode}>
                <Select items={typeChoices} value={values.typeCode || null} onValueChange={(next) => set('typeCode', next ?? '')}>
                  <SelectTrigger id={`${formId}-typeCode`} className='w-full'><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                  <SelectContent>{typeChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
              </FinanceField>
              {kind.id === 'expense' ? (
                <FinanceField id={`${formId}-fundAccountCode`} label={t('finance.fundAccount')} error={errors.fundAccountCode}>
                  <Select items={fundChoices} value={values.fundAccountCode || null} onValueChange={(next) => set('fundAccountCode', next ?? '')}>
                    <SelectTrigger id={`${formId}-fundAccountCode`} className='w-full'><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                    <SelectContent>{fundChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                  </Select>
                </FinanceField>
              ) : null}
              {kind.id === 'invoice' ? (
                <>
                  <FinanceField id={`${formId}-issuerName`} label={t('finance.issuerName')}>
                    <Input id={`${formId}-issuerName`} value={values.issuerName} onChange={(event) => set('issuerName', event.target.value)} />
                  </FinanceField>
                  <FinanceField id={`${formId}-invoiceNo`} label={t('finance.invoiceNo')}>
                    <ScanField
                      label={t('finance.invoiceNo')}
                      placeholder={t('stockDocs.productUnits.placeholder')}
                      actionLabel={t('erp.actions.add')}
                      onCode={(code) => set('invoiceNo', code)}
                    />
                  </FinanceField>
                </>
              ) : null}
              <FinanceField id={`${formId}-bindMode`} label={t('finance.bindMode')}>
                <Select items={bindChoices} value={values.bindMode} onValueChange={(next) => set('bindMode', (next ?? 'none'))}>
                  <SelectTrigger id={`${formId}-bindMode`} className='w-full'><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value='purchase_order'>{t('finance.bindPurchaseOrder')}</SelectItem>
                    <SelectItem value='sale_order'>{t('finance.bindSalesOrder')}</SelectItem>
                    <SelectItem value='payable_recon'>{t('finance.bindPayableRecon')}</SelectItem>
                    <SelectItem value='none'>{t('finance.bindNone')}</SelectItem>
                  </SelectContent>
                </Select>
              </FinanceField>
              {kind.id === 'expense' ? (
                <>
                  {/* RS-FIN-003：两个只读框，值从表头与行上的标识派生，不新增字段、不可编辑。 */}
                  <FinanceField id={`${formId}-systemSupplier`} label={t('finance.systemSupplier')}>
                    <Input id={`${formId}-systemSupplier`} readOnly value={systemSupplierName} />
                  </FinanceField>
                  <FinanceField id={`${formId}-sourceRequestDocNo`} label={t('finance.sourceRequestDocNo')}>
                    <Input id={`${formId}-sourceRequestDocNo`} readOnly value={values.sourceRequestDocNo} />
                  </FinanceField>
                </>
              ) : null}
              <FinanceField id={`${formId}-supplierId`} label={t('finance.supplier')} error={errors.supplierId}>
                <Select
                  items={supplierChoices}
                  value={values.supplierId || null}
                  onValueChange={(next) => {
                    const supplierId = next ?? '';
                    supplierIdRef.current = supplierId;
                    set('supplierId', supplierId);
                    applySupplierBanks(supplierId);
                  }}
                >
                  <SelectTrigger id={`${formId}-supplierId`} className='w-full'><SelectValue placeholder={t('erp.partyPick.supplier')} /></SelectTrigger>
                  <SelectContent>{supplierChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
              </FinanceField>
              <FinanceField id={`${formId}-payeeName`} label={t('finance.payeeName')}>
                <Input id={`${formId}-payeeName`} value={values.payeeName} onChange={(event) => setBank('payeeName', event.target.value)} />
              </FinanceField>
              {kind.id === 'expense' ? (
                <>
                  {/* RS-FIN-003 口径①：收款账户 / 开户行 / 联行号，选填，保存时为空即清空。 */}
                  <FinanceField id={`${formId}-payeeAccountNo`} label={t('finance.payeeAccountNo')}>
                    <Input id={`${formId}-payeeAccountNo`} value={values.payeeAccountNo} onChange={(event) => setBank('payeeAccountNo', event.target.value)} />
                  </FinanceField>
                  <FinanceField id={`${formId}-payeeBankName`} label={t('finance.payeeBankName')}>
                    <Input id={`${formId}-payeeBankName`} value={values.payeeBankName} onChange={(event) => setBank('payeeBankName', event.target.value)} />
                  </FinanceField>
                  <FinanceField id={`${formId}-payeeBankCode`} label={t('finance.payeeBankCode')}>
                    <Input id={`${formId}-payeeBankCode`} value={values.payeeBankCode} onChange={(event) => setBank('payeeBankCode', event.target.value)} />
                  </FinanceField>
                </>
              ) : null}
              <FinanceField id={`${formId}-projectCode`} label={t('finance.project')} error={errors.projectCode}>
                <Select items={projectChoices} value={values.projectCode || null} onValueChange={(next) => set('projectCode', next ?? '')}>
                  <SelectTrigger id={`${formId}-projectCode`} className='w-full'><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                  <SelectContent>{projectChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
              </FinanceField>
              <FinanceField id={`${formId}-handlerUserId`} label={t('finance.handler')} error={errors.handlerUserId}>
                <PersonSelect
                  id={`${formId}-handlerUserId`}
                  value={values.handlerUserId}
                  onChange={(value) => set('handlerUserId', value)}
                  selected={record?.handler ?? null}
                  enabled={personOptionsEnabled}
                  labels={personSelectLabels(t, t('finance.handler'))}
                />
              </FinanceField>
              <FinanceField id={`${formId}-remark`} label={t('erp.fields.note')} className='sm:col-span-2'>
                <Textarea id={`${formId}-remark`} rows={2} value={values.remark} onChange={(event) => set('remark', event.target.value)} />
              </FinanceField>
            </FieldGroup>
          </DetailSection>
          {values.bindMode !== 'none' ? (
            <DetailSection
              title={t('finance.lines')}
              actions={values.bindMode === 'purchase_order'
                ? <Button type='button' size='sm' variant='outline' onClick={() => setPicking(true)}>{t('finance.pickOrderTitle')}</Button>
                : undefined}
            >
              <p className='text-sm text-muted-foreground'>{t(kind.id === 'expense' ? 'finance.linesHintExpense' : 'finance.linesHintInvoiceReceipt')}</p>
              {errors.lines ? <p role='alert' className='text-sm text-destructive'>{errors.lines}</p> : null}
              {values.lines.map((line, index) => (
                <FieldGroup key={line.key} className='grid gap-3 border-t pt-3 sm:grid-cols-3'>
                  {values.bindMode === 'payable_recon' ? (
                    <FinanceField id={`${formId}-line.${index}.payableReconId`} label={t('finance.bindPayableRecon')} required error={errors[`line.${index}.payableReconId`]}>
                      <Select items={reconChoices} value={line.payableReconId || null} onValueChange={(next) => setLine(line.key, { payableReconId: next ?? '' })}>
                        <SelectTrigger id={`${formId}-line.${index}.payableReconId`} aria-label={t('finance.bindPayableRecon')} className='w-full'><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                        <SelectContent>{reconChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                      </Select>
                    </FinanceField>
                  ) : values.bindMode === 'sale_order' ? (
                    <FinanceField id={`${formId}-line.${index}.salesOrderId`} label={t('finance.bindSalesOrder')} required error={errors[`line.${index}.salesOrderId`]}>
                      <Select items={saleOrderChoices} value={line.salesOrderId || null} onValueChange={(next) => setLine(line.key, { salesOrderId: next ?? '' })}>
                        <SelectTrigger id={`${formId}-line.${index}.salesOrderId`} className='w-full'><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                        <SelectContent>{saleOrderChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                      </Select>
                    </FinanceField>
                  ) : (
                    <FinanceField id={`${formId}-line.${index}.purchaseOrderId`} label={t('finance.upstreamOrder')} required error={errors[`line.${index}.purchaseOrderId`]}>
                      <Select items={orderChoices} value={line.purchaseOrderId || null} onValueChange={(next) => setLine(line.key, { purchaseOrderId: next ?? '' })}>
                        <SelectTrigger id={`${formId}-line.${index}.purchaseOrderId`} className='w-full'><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                        <SelectContent>{orderChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                      </Select>
                    </FinanceField>
                  )}
                  <FinanceField id={`${formId}-line.${index}.amount`} label={t(kind.id === 'expense' ? 'finance.expenseAmount' : 'finance.invoiceAmount')} required error={errors[`line.${index}.amount`]}>
                    <AmountField id={`${formId}-line.${index}.amount`} label={t(kind.id === 'expense' ? 'finance.expenseAmount' : 'finance.invoiceAmount')} value={line.amount} onChange={(value) => setLine(line.key, { amount: value })} min={0} disabled={busy} />
                  </FinanceField>
                  {values.bindMode === 'purchase_order' && safePayable.some((one) => one.id === line.purchaseOrderId) ? (
                    <p className='text-xs text-muted-foreground'>
                      {t('finance.orderPayable')}: {formatAmount(safePayable.find((one) => one.id === line.purchaseOrderId)?.payableTotal ?? 0, locale)}
                      {' · '}{t(kind.id === 'expense' ? 'finance.paidBefore' : 'finance.invoicedBefore')}: {formatAmount(kind.id === 'expense'
                        ? safePayable.find((one) => one.id === line.purchaseOrderId)?.paidAmount ?? 0
                        : safePayable.find((one) => one.id === line.purchaseOrderId)?.invoicedAmount ?? 0, locale)}
                    </p>
                  ) : null}
                  <FinanceField id={`${formId}-line.${index}.note`} label={t('erp.fields.note')}>
                    <Input id={`${formId}-line.${index}.note`} value={line.note} onChange={(event) => setLine(line.key, { note: event.target.value })} />
                  </FinanceField>
                  <Button type='button' variant='ghost' size='sm' onClick={() => removeLine(line.key)}>{t('finance.removeLine')}</Button>
                </FieldGroup>
              ))}
              <Button type='button' variant='outline' size='sm' onClick={addEmptyLine}>{t('finance.addLine')}</Button>
            </DetailSection>
          ) : (
            <DetailSection title={t('finance.lines')}>
              <FinanceField id={`${formId}-amount`} label={t('finance.totalAmount')} required error={errors.amount}>
                <AmountField id={`${formId}-amount`} label={t('finance.totalAmount')} value={values.amount} onChange={(value) => set('amount', value)} min={0} disabled={busy} />
              </FinanceField>
            </DetailSection>
          )}
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel files={record?.files ?? []} ids={values.fileIds} disabled={busy} onChange={(ids) => set('fileIds', [...ids])} />
          </DetailSection>
          <PayablePicker
            open={picking}
            onOpenChange={setPicking}
            onPick={(order) => {
              setPicking(false);
              // 选中的订单 id 直接填到第一行（空行则新建），金额仍由财务填。
              // 订单带供应商时表单供应商随之变化；只有「确实变了」才带出收款信息 ——
              // 编辑页上供应商没变时四列是单据快照，不能被档案现值悄悄覆盖。
              const previousSupplierId = supplierIdRef.current;
              const pickedSupplierId = order.supplier?.id ?? previousSupplierId;
              supplierIdRef.current = pickedSupplierId;
              setValues((old) => {
                const first = old.lines[0];
                const line = {
                  key: first?.key ?? `new-${Date.now()}`,
                  purchaseOrderId: order.id,
                  payableReconId: '',
                  salesOrderId: '',
                  amount: first?.amount ?? '',
                  note: first?.note ?? '',
                };
                return { ...old, lines: first ? [line, ...old.lines.slice(1)] : [line], supplierId: pickedSupplierId };
              });
              if (pickedSupplierId !== previousSupplierId) applySupplierBanks(pickedSupplierId);
              setTouched(true);
            }}
          />
          {leave.dialog}
        </FeedbackForm>
      </PageContainer>
    </RouteChildPage>
  );
}
