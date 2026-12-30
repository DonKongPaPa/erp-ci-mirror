import {
  ApiClientError, useApiClient, usePageBreadcrumb, useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { X as XIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams, useResolvedPath, useSearchParams } from 'react-router';

import { AmountField } from '#components/erp/amount-field';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { DateField } from '#components/erp/date-field';
import { DetailSection } from '#components/erp/detail';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { useValidationFocus } from '#components/erp/use-validation-focus';
import {
  dictChoices, useDictEntries, type DictEntry,
} from '#components/erp/options';
import { PersonSelect } from '#components/erp/person-select';
import { personSelectLabels } from '#components/erp/select-labels';
import { useRecord } from '#components/erp/record';
import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { FeedbackForm } from '#components/feedback-form';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { RouteChildPage } from '#components/route-child-page';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { FieldGroup } from '#components/ui/field';
import { Input } from '#components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '#components/ui/input-group';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';
import { parseNumber } from '#lib/number-parse';

import { useAncestorSearch } from '../../routing/route-context.js';
import { formatAmount } from '../orders/model.js';
import { ReconciliationClient, type DocRecord, type PartnerRef, type ReceivableOrder, type ReconOption } from './client.js';
import { Dash, ReconField } from './fields.js';
import type { DocKind } from './kinds.js';
import { RECEIVABLE_RECONS_RESOURCE, RECON_LIST_KEYS } from './page-id.js';
import {
  docFieldErrors, docFormOf, docInputOf, emptyLine, presetDocForm,
  financeErrorText, validateDoc, type DocFormValues, type DocLineDraft,
} from './model.js';
import { PartnerSelect } from './partner-select.js';
import { ReceivableOrderPicker, ReconPicker, SalesReturnPicker } from './pickers.js';

/** 新建、编辑收入记录与销售开票记录。绑销售订单或已确认的对账单，明细逐单填金额。 */
export function DocFormPage({ kind, editing }: {
  readonly kind: DocKind;
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const params = useParams();
  const id = editing ? (params[kind.param] ?? '') : '';
  const client = useMemo(() => new ReconciliationClient(api), [api]);
  const view = useCan({ resource: kind.resource, action: 'view' });
  const create = useCan({ resource: kind.resource, action: 'create' });
  const update = useCan({ resource: kind.resource, action: 'update' });
  const confirm = useCan({ resource: kind.resource, action: 'confirm' });
  const dictView = useCan({ resource: { type: 'composite', id: 'bizDict' }, action: 'view' });
  const optionsView = useCan({ resource: { type: 'composite', id: 'bizOptions' }, action: 'view' });
  const allowed = editing ? update.can : create.can;
  const pending = editing ? update.isPending || view.isPending : create.isPending;
  const record = useRecord<DocRecord>(`${kind.api}/${encodeURIComponent(id)}`, editing && view.can);
  // R-022 第 8 条：新建页的两个可选预填参数（只在新建时读）。
  const [search] = useSearchParams();
  const presetCustomerId = editing ? '' : (search.get('customerId') ?? '');
  const presetOrderId = editing ? '' : (search.get('salesOrderId') ?? '');
  const [orderPreset, setOrderPreset] = useState<DocFormValues | null | undefined>(
    presetOrderId ? undefined : null,
  );
  useEffect(() => {
    if (!presetOrderId) return;
    const controller = new AbortController();
    void api.request<{
      orderNo?: string; customerId?: string | null;
      payableTotal?: number | null; receivedAmount?: number; invoicedAmount?: number;
    }>({
      path: `sales-orders/${encodeURIComponent(presetOrderId)}`, signal: controller.signal,
    })
      .then((order) => {
        if (!controller.signal.aborted) setOrderPreset(presetDocForm({
          customerId: order.customerId ?? presetCustomerId,
          salesOrderId: presetOrderId, upstreamNo: order.orderNo,
          orderPayableAmount: order.payableTotal ?? null,
          beforeAmount: kind.id === 'income' ? order.receivedAmount ?? null : order.invoicedAmount ?? null,
        }));
      })
      // 读不到订单（没有窄读、或订单不存在）就只带订单标识进表单，由表单里按标识补单号。
      .catch(() => {
        if (!controller.signal.aborted) setOrderPreset(presetDocForm({ customerId: presetCustomerId, salesOrderId: presetOrderId }));
      });
    return () => controller.abort();
  }, [api, presetOrderId, presetCustomerId, kind.id]);
  const fresh = useMemo(() => orderPreset === undefined
    ? undefined
    : orderPreset ?? presetDocForm({ customerId: presetCustomerId }), [orderPreset, presetCustomerId]);
  const types = useDictEntries(kind.typeDict, dictView.can);
  const funds = useDictEntries('fund_account', dictView.can);
  const projects = useDictEntries('project', dictView.can);
  const [pickingOrder, setPickingOrder] = useState(false);
  const [pickingRecon, setPickingRecon] = useState(false);

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  const listLevel = {
    label: t(`navigation.${kind.l}`),
    to: { pathname: owner, search: useAncestorSearch(owner, RECON_LIST_KEYS) },
  };
  const title = editing ? t(`${kind.l}.editTitle`) : t(`${kind.l}.newTitle`);
  usePageBreadcrumb(editing
    ? [listLevel, { label: record.data?.docNo ?? t(`${kind.l}.detailTitle`) }, { label: title }]
    : [listLevel, { label: title }]);

  const shell = (children: ReactNode): ReactElement => (
    <RouteChildPage>
      <PageContainer><PageHeader title={title} />{children}</PageContainer>
    </RouteChildPage>
  );
  if (pending || fresh === undefined) return shell(<p role='status'>{t('status.loading')}</p>);
  if (!allowed) return shell(<p role='status'>{t('erp.form.noWrite')}</p>);
  if (editing && record.data === undefined)
    return shell(!view.can ? (
      <p role='alert'>{t('erp.errors.denied')}</p>
    ) : record.error !== undefined ? (
      <Alert variant='destructive'><AlertDescription>{financeErrorText(record.error, t)}</AlertDescription></Alert>
    ) : <p role='status'>{t('status.loading')}</p>);
  if (record.data && record.data.status !== 'draft')
    return shell(<Alert><AlertDescription>{t('reconciliation.notDraft')}</AlertDescription></Alert>);

  return (
    <DocForm
      key={record.data?.updatedAt}
      kind={kind}
      client={client}
      initial={record.data ? docFormOf(record.data) : fresh}
      record={record.data}
      types={types.items}
      funds={funds.items}
      projects={projects.items}
      personOptionsEnabled={optionsView.can}
      canConfirm={confirm.can}
      pickingOrder={pickingOrder}
      setPickingOrder={setPickingOrder}
      pickingRecon={pickingRecon}
      setPickingRecon={setPickingRecon}
    />
  );
}

interface DocFormProps {
  readonly kind: DocKind;
  readonly client: ReconciliationClient;
  readonly initial: DocFormValues;
  readonly record: DocRecord | undefined;
  readonly types: readonly DictEntry[] | undefined;
  readonly funds: readonly DictEntry[] | undefined;
  readonly projects: readonly DictEntry[] | undefined;
  readonly personOptionsEnabled: boolean;
  readonly canConfirm: boolean;
  readonly pickingOrder: boolean;
  readonly setPickingOrder: (open: boolean) => void;
  readonly pickingRecon: boolean;
  readonly setPickingRecon: (open: boolean) => void;
}

function DocForm({
  kind, client, initial, record, types, funds, projects, personOptionsEnabled,
  canConfirm, pickingOrder, setPickingOrder, pickingRecon, setPickingRecon,
}: DocFormProps): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<DocFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validateDoc(current, t, kind),
    setErrors,
    skipComboboxBlur: true,
  });

  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const { focusErrors } = useValidationFocus(formId);
  const [pickingReturn, setPickingReturn] = useState(false);
  // RS-FIN-010：绑了单据后客户由单据带出，只读显示；选中的客户摘要在已加载的下拉里
  // 可能找不到（不在前 100 个），补一条已知选项，避免只显示标识。
  const [pickedPartner, setPickedPartner] = useState<PartnerRef | null>(null);
  const leave = usePageLeave(touched && !saved, busy);

  const set = <K extends keyof DocFormValues>(key: K, value: DocFormValues[K]): void => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => old[key] === undefined ? old : { ...old, [key]: undefined });
  };
  const setLine = (key: string, patch: Partial<DocLineDraft>): void => {
    const index = values.lines.findIndex((line) => line.key === key);
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) => line.key === key ? { ...line, ...patch } : line),
    }));
    if (index < 0) return;
    setErrors((old) => {
      const next: Record<string, string | undefined> = { ...old };
      let changed = false;
      for (const field of Object.keys(patch)) {
        const errorKey =
          field === 'salesOrderId' || field === 'receivableReconId' || field === 'upstreamNo'
            ? `line.${index}.id`
            : `line.${index}.${field}`;
        if (next[errorKey] !== undefined) {
          delete next[errorKey];
          changed = true;
        }
      }
      return changed ? next : old;
    });
  };
  const addEmptyLine = (): void => {
    setTouched(true);
    setValues((old) => ({ ...old, lines: [...old.lines, emptyLine()] }));
    setErrors((old) => old.lines === undefined ? old : { ...old, lines: undefined });
  };
  const removeLine = (key: string): void => {
    setTouched(true);
    setValues((old) => ({ ...old, lines: old.lines.filter((line) => line.key !== key) }));
    setErrors((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([errorKey]) =>
          !errorKey.startsWith('line.') && errorKey !== 'lines',
        ),
      ),
    );
  };

  // 绑定明细只存上游标识；详情端点也不回单号。按标识读上游详情补出单号给只读格显示，
  // 不拉整份名单来对；失败时保留原状，提交体照旧只送标识。
  const api = useApiClient();
  useEffect(() => {
    if (values.bindMode === 'none') return;
    const controller = new AbortController();
    const missing = values.lines.filter(
      (line) =>
        !line.upstreamNo &&
        (values.bindMode === 'sales_order'
          ? line.salesOrderId
          : line.receivableReconId),
    );
    if (missing.length === 0) return;
    void Promise.all(
      missing.map(async (line) => {
        const id =
          values.bindMode === 'sales_order'
            ? line.salesOrderId
            : line.receivableReconId;
        const path =
          values.bindMode === 'sales_order'
            ? `sales-orders/${encodeURIComponent(id)}`
            : `receivable-recons/${encodeURIComponent(id)}`;
        const doc = await api.request<{ orderNo?: string; docNo?: string }>({
          path, signal: controller.signal,
        });
        return { key: line.key, no: doc.orderNo ?? doc.docNo ?? '' };
      }),
    )
      .then((found) => {
        if (controller.signal.aborted) return;
        setValues((old) => ({
          ...old,
          lines: old.lines.map((line) => {
            const hit = found.find((one) => one.key === line.key);
            return hit?.no ? { ...line, upstreamNo: hit.no } : line;
          }),
        }));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, values.bindMode, values.lines]);

  const doSubmit = async (register: boolean): Promise<void> => {
    if (busy) return;
    const found = validateDoc(values, t, kind);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      focusErrors(found);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      // R-152：编辑已有草稿时「保存并登记」先 PATCH 存草稿、再 POST confirm；
      // 服务端 update 不处理 confirm，只有新建才一次 POST 带 confirm: true。
      const input = docInputOf(values, kind, !record && register);
      let result = record
        ? await client.update(kind.api, record.id, input)
        : await client.create(kind.api, input);
      if (record && register) {
        try {
          result = await client.confirm(kind.api, result.id);
        } catch (cause) {
          setError(
            t('reconciliation.saveDraftRegisterFailed', {
              reason: financeErrorText(cause, t),
            }),
          );
          return;
        }
      }
      toaster.show({
        type: 'success',
        title: register ? t('reconciliation.registeredToast', { docNo: result.docNo })
          : t('reconciliation.savedToast', { docNo: result.docNo }),
      });
      setSaved(true);
      leave.allow();
      await navigate(record
        ? { pathname: '..', search: location.search }
        : { pathname: `${kind.base}/${encodeURIComponent(result.id)}`, search: location.search },
      { replace: true });
    } catch (cause) {
      setError(financeErrorText(cause, t));
      const fieldErrors = docFieldErrors(cause, values.lines, t);
      setErrors(fieldErrors);
      focusErrors(fieldErrors);
      if (cause instanceof ApiClientError && cause.reason === 'FINANCE_NOT_DRAFT')
        void navigate({ pathname: '..', search: location.search }, { replace: true });
    } finally {
      setBusy(false);
    }
  };

  const typeChoices = dictChoices(types);
  const fundChoices = dictChoices(funds);
  const projectChoices = dictChoices(projects);
  const bindChoices = [
    { value: 'sales_order', label: t('reconciliation.bindSalesOrder') },
    { value: 'receivable_recon', label: t('reconciliation.bindReceivableRecon') },
    { value: 'none', label: t('reconciliation.bindNone') },
  ];
  const choiceLabel = (
    choices: readonly { readonly value: string; readonly label: string }[],
    value: string,
  ): string | undefined => choices.find((option) => option.value === value)?.label;
  const clearLineErrors = (): void => {
    setErrors((old) => {
      const next: Record<string, string | undefined> = { ...old };
      delete next.lines;
      delete next['line.0.id'];
      delete next.customerId;
      return next;
    });
  };
  const changeBindMode = (next: DocFormValues['bindMode']): void => {
    if (next === values.bindMode) return;
    setTouched(true);
    setValues((old) => ({
      ...old,
      bindMode: next,
      lines: old.lines.map((line) => ({
        ...line,
        salesOrderId: '', receivableReconId: '', upstreamNo: '',
        orderPayableAmount: null, beforeAmount: null, amount: '',
      })),
    }));
    setErrors((old) => {
      const next: Record<string, string | undefined> = { ...old };
      delete next.bindMode;
      delete next.lines;
      for (const key of Object.keys(next)) {
        if (key.startsWith('line.')) delete next[key];
      }
      return next;
    });
  };
  const boundSalesOrder = (order: ReceivableOrder): void => {
    setPickingOrder(false);
    setPickedPartner(order.customer ?? null);
    setValues((old) => {
      const first = old.lines[0];
      const line = {
        key: first?.key ?? `new-${Date.now()}`,
        salesOrderId: order.id, receivableReconId: '', upstreamNo: order.orderNo,
        orderPayableAmount: order.payableTotal ?? null,
        beforeAmount: kind.id === 'income' ? order.receivedAmount : order.invoicedAmount,
        amount: first?.amount ?? '', note: first?.note ?? '',
      };
      return {
        ...old,
        lines: first ? [line, ...old.lines.slice(1)] : [line],
        customerId: order.customerId ?? old.customerId,
      };
    });
    setTouched(true);
    clearLineErrors();
  };
  const boundRecon = (option: ReconOption): void => {
    setPickingRecon(false);
    setPickedPartner(option.customer ?? null);
    setValues((old) => {
      const first = old.lines[0];
      const line = {
        key: first?.key ?? `new-${Date.now()}`,
        salesOrderId: '', receivableReconId: option.id, upstreamNo: option.docNo,
        // 收款绑对账单：带出对账单的应收与已收两个参考数；开票侧保持原样。
        orderPayableAmount: kind.id === 'income' ? option.periodAmount : null,
        beforeAmount: kind.id === 'income' ? option.reconciledIncomeAmount ?? 0 : null,
        amount: first?.amount ?? '', note: first?.note ?? '',
      };
      return {
        ...old,
        lines: first ? [line, ...old.lines.slice(1)] : [line],
        // RS-FIN-010：应收对账单的客户由上游单据带出；没有时清空，交给服务端按单据定。
        customerId: option.customerId ?? '',
      };
    });
    setTouched(true);
    clearLineErrors();
  };

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={record ? t(`${kind.l}.editTitle`) : t(`${kind.l}.newTitle`)}
          actions={
            <>
              <Button variant='outline' disabled={busy} onClick={() => void navigate({ pathname: '..', search: location.search }, { replace: true })}>
                <XIcon data-icon='inline-start' aria-hidden='true' />
                {t('actions.cancel')}
              </Button>
              {canConfirm ? (
                <PendingButton type='button' lockGroup={formId} busy={busy} action='post' onClick={() => void doSubmit(true)}>
                  {t('reconciliation.saveAndRegister')}
                </PendingButton>
              ) : null}
              <PendingButton type='submit' form={formId} lockGroup={formId} busy={busy} action='save'>{t('reconciliation.saveDraft')}</PendingButton>
            </>
          }
        />
        <FeedbackForm
          onBlur={onBlur}
          id={formId}
          onSubmit={(event) => { event.preventDefault(); void doSubmit(false); }}
          submitting={busy}
          values={() => values}
          savedValues={initial}
          className='flex w-full max-w-3xl flex-col gap-6'
        >
          {error ? <Alert variant='destructive'><AlertDescription>{error}</AlertDescription></Alert> : null}
          <DetailSection title={t('reconciliation.header')}>
            <FieldGroup className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
              <ReconField id={`${formId}-date`} label={t(kind.id === 'income' ? 'reconciliation.incomeDate' : 'reconciliation.invoiceDate')} required error={errors.date}>
                <DateField
                  id={`${formId}-date`}
                  invalid={Boolean(errors.date)}
                  value={values.date}
                  onChange={(next) => set('date', next)}
                />
              </ReconField>
              <ReconField id={`${formId}-typeCode`} label={t(kind.id === 'income' ? 'reconciliation.incomeType' : 'reconciliation.invoiceType')} required={kind.id === 'income'} error={errors.typeCode}>
                <Select items={typeChoices} value={values.typeCode || null} onValueChange={(next) => set('typeCode', next ?? '')}>
                  <SelectTrigger id={`${formId}-typeCode`} className='w-full' title={choiceLabel(typeChoices, values.typeCode)}><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                  <SelectContent>{typeChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
              </ReconField>
              {kind.id === 'income' ? (
                <>
                  <ReconField id={`${formId}-isRefund`} label={t('reconciliation.refund')}>
                    <div className='flex items-center gap-2'>
                      <Checkbox
                        id={`${formId}-isRefund`}
                        aria-label={t('reconciliation.refund')}
                        checked={values.isRefund}
                        onCheckedChange={(checked) => {
                          const next = checked === true;
                          setTouched(true);
                          setValues((old) => ({
                            ...old,
                            isRefund: next,
                            ...(next ? {} : { salesReturnId: '', salesReturnNo: '' }),
                          }));
                          setErrors((old) => old.bindMode === undefined ? old : { ...old, bindMode: undefined });
                        }}
                      />
                      <label htmlFor={`${formId}-isRefund`} className='text-sm'>{t('reconciliation.refund')}</label>
                    </div>
                  </ReconField>
                  {values.isRefund ? (
                    <ReconField id={`${formId}-salesReturnId`} label={t('reconciliation.salesReturn')}>
                      <div className='flex flex-wrap items-end gap-2'>
                        <Input
                          id={`${formId}-salesReturnId`}
                          readOnly
                          value={values.salesReturnNo}
                          placeholder={t('reconciliation.salesReturn')}
                        />
                        <Button type='button' size='sm' variant='outline' onClick={() => setPickingReturn(true)}>
                          {t('reconciliation.pickSalesReturn')}
                        </Button>
                      </div>
                    </ReconField>
                  ) : null}
                  <ReconField id={`${formId}-fundAccountCode`} label={t('reconciliation.fundAccount')}>
                    <Select items={fundChoices} value={values.fundAccountCode || null} onValueChange={(next) => set('fundAccountCode', next ?? '')}>
                      <SelectTrigger id={`${formId}-fundAccountCode`} className='w-full' title={choiceLabel(fundChoices, values.fundAccountCode)}><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                      <SelectContent>{fundChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </ReconField>
                  <ReconField id={`${formId}-payerName`} label={t('reconciliation.payerName')}>
                    <Input id={`${formId}-payerName`} value={values.payerName} onChange={(event) => set('payerName', event.target.value)} />
                  </ReconField>
                </>
              ) : (
                <>
                  <ReconField id={`${formId}-invoiceToName`} label={t('reconciliation.invoiceToName')}>
                    <Input id={`${formId}-invoiceToName`} value={values.invoiceToName} onChange={(event) => set('invoiceToName', event.target.value)} />
                  </ReconField>
                  <ReconField id={`${formId}-invoiceNo`} label={t('reconciliation.invoiceNo')}>
                    <Input id={`${formId}-invoiceNo`} value={values.invoiceNo} onChange={(event) => set('invoiceNo', event.target.value)} />
                  </ReconField>
                </>
              )}
              <ReconField id={`${formId}-bindMode`} label={t('reconciliation.bindMode')} error={errors.bindMode}>
                <div className='flex flex-col gap-1'>
                  <Select items={bindChoices} value={values.bindMode} onValueChange={(next) => changeBindMode(next ?? 'none')}>
                    <SelectTrigger id={`${formId}-bindMode`} className='w-full' title={choiceLabel(bindChoices, values.bindMode)}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value='sales_order'>{t('reconciliation.bindSalesOrder')}</SelectItem>
                      <SelectItem value='receivable_recon'>{t('reconciliation.bindReceivableRecon')}</SelectItem>
                      <SelectItem value='none'>{t('reconciliation.bindNone')}</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className='text-sm text-muted-foreground'>{t('reconciliation.bindModeHint')}</p>
                </div>
              </ReconField>
              {/* RS-FIN-010：绑了销售订单或应收对账单时，客户由单据带出并只读；不绑单据才可选。 */}
              <ReconField id={`${formId}-customerId`} label={t('reconciliation.customer')} error={errors.customerId}>
                <PartnerSelect
                  id={`${formId}-customerId`}
                  partnerKind='customer'
                  resourceId={RECEIVABLE_RECONS_RESOURCE.id}
                  value={values.customerId}
                  onChange={(next) => set('customerId', next)}
                  selected={pickedPartner ?? record?.customer ?? null}
                  disabled={values.bindMode !== 'none'}
                  ariaLabel={t('reconciliation.customer')}
                />
              </ReconField>
              <ReconField id={`${formId}-projectCode`} label={t('reconciliation.project')}>
                <Select items={projectChoices} value={values.projectCode || null} onValueChange={(next) => set('projectCode', next ?? '')}>
                  <SelectTrigger id={`${formId}-projectCode`} className='w-full' title={choiceLabel(projectChoices, values.projectCode)}><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                  <SelectContent>{projectChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
              </ReconField>
              <ReconField id={`${formId}-handlerUserId`} label={t('reconciliation.handler')}>
                <PersonSelect
                  id={`${formId}-handlerUserId`}
                  value={values.handlerUserId}
                  onChange={(value) => set('handlerUserId', value)}
                  selected={record?.handler ?? null}
                  enabled={personOptionsEnabled}
                  labels={personSelectLabels(t, t('reconciliation.handler'))}
                />
              </ReconField>
              <ReconField id={`${formId}-remark`} label={t('erp.fields.note')} className='sm:col-span-2'>
                <Textarea id={`${formId}-remark`} rows={2} value={values.remark} onChange={(event) => set('remark', event.target.value)} />
              </ReconField>
            </FieldGroup>
          </DetailSection>
          {values.bindMode === 'none' ? (
            <DetailSection title={t('reconciliation.lines')}>
              {kind.id === 'income' && values.isRefund ? (
                <p className='text-sm text-muted-foreground'>{t('reconciliation.refundHint')}</p>
              ) : null}
              <ReconField id={`${formId}-amount`} label={t('reconciliation.totalAmount')} required error={errors.amount}>
                <AmountField id={`${formId}-amount`} label={t('reconciliation.totalAmount')} value={values.amount} onChange={(value) => set('amount', value)} min={0} />
              </ReconField>
            </DetailSection>
          ) : (
            <DetailSection
              title={t('reconciliation.lines')}
              actions={
                values.bindMode === 'sales_order' ? (
                  <Button type='button' size='sm' variant='outline' onClick={() => setPickingOrder(true)}>
                    {t('reconciliation.pickSalesOrder')}
                  </Button>
                ) : (
                  <Button type='button' size='sm' variant='outline' onClick={() => setPickingRecon(true)}>
                    {t('reconciliation.pickRecon')}
                  </Button>
                )
              }
            >
              {kind.id === 'income' && values.isRefund ? (
                <p className='text-sm text-muted-foreground'>{t('reconciliation.refundHint')}</p>
              ) : null}
              <p className='text-sm text-muted-foreground'>{t(kind.id === 'income' ? 'reconciliation.linesHintIncome' : 'reconciliation.linesHintSaleInvoice')}</p>
              {errors.lines ? <p id={`${formId}-lines-error`} tabIndex={-1} role='alert' className='text-sm text-destructive'>{errors.lines}</p> : null}
              {values.lines.map((line, index) => {
                const reconIncome = values.bindMode === 'receivable_recon' && kind.id === 'income';
                const refund = kind.id === 'income' && values.isRefund;
                const summary = kind.id === 'income' && values.bindMode !== 'none' &&
                  (refund ? line.beforeAmount !== null : line.orderPayableAmount !== null);
                const available = summary
                  ? Math.round(((line.orderPayableAmount ?? 0) - (line.beforeAmount ?? 0)) * 100) / 100
                  : 0;
                const lineAmount = parseNumber(line.amount, { min: 0, decimals: 2 });
                const remaining = summary
                  ? Math.round((available - (lineAmount ?? 0)) * 100) / 100
                  : 0;
                // R-138：退款的可退上限是已收净额（退款之后已收不能为负）。
                const refundable = refund && summary
                  ? Math.round((line.beforeAmount ?? 0) * 100) / 100
                  : 0;
                const overReceived = summary && !refund && lineAmount !== undefined && lineAmount > available;
                const overRefund = refund && summary && lineAmount !== undefined && lineAmount > refundable;
                return (
                <FieldGroup key={line.key} className='grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-5'>
                  <ReconField id={`${formId}-line.${index}.id`} label={t('reconciliation.upstream')} required error={errors[`line.${index}.id`]}>
                    <Input
                      id={`${formId}-line.${index}.id`} readOnly
                      value={line.upstreamNo}
                    />
                  </ReconField>
                  {/* RS-FIN-010/011：只读的两列来自选择器，数值与选择器回的数一致，不随请求体发送。 */}
                  <ReconField id={`${formId}-line.${index}.orderPayableAmount`} label={t(reconIncome ? 'reconciliation.reconReceivableAmount' : 'reconciliation.orderPayable')}>
                    {line.orderPayableAmount === null
                      ? <span className='text-sm text-muted-foreground'><Dash /></span>
                      : <InputGroup>
                          <InputGroupAddon align='inline-start'><InputGroupText>¥</InputGroupText></InputGroupAddon>
                          <InputGroupInput id={`${formId}-line.${index}.orderPayableAmount`} readOnly value={line.orderPayableAmount} className='tabular-nums' />
                        </InputGroup>}
                  </ReconField>
                  <ReconField id={`${formId}-line.${index}.beforeAmount`} label={t(reconIncome ? 'reconciliation.reconReceivedAmount' : (kind.id === 'income' ? 'reconciliation.receivedBefore' : 'reconciliation.invoicedBefore'))}>
                    {line.beforeAmount === null
                      ? <span className='text-sm text-muted-foreground'><Dash /></span>
                      : <InputGroup>
                          <InputGroupAddon align='inline-start'><InputGroupText>¥</InputGroupText></InputGroupAddon>
                          <InputGroupInput id={`${formId}-line.${index}.beforeAmount`} readOnly value={line.beforeAmount} className='tabular-nums' />
                        </InputGroup>}
                  </ReconField>
                  <ReconField id={`${formId}-line.${index}.amount`} label={t(kind.id === 'income' ? 'reconciliation.incomeAmount' : 'reconciliation.invoiceAmount')} required error={errors[`line.${index}.amount`]}>
                    <AmountField id={`${formId}-line.${index}.amount`} label={t(kind.id === 'income' ? 'reconciliation.incomeAmount' : 'reconciliation.invoiceAmount')} value={line.amount} onChange={(value) => setLine(line.key, { amount: value })} min={0} />
                  </ReconField>
                  <div className='flex min-w-0 items-end gap-2 sm:col-start-5'>
                    <ReconField id={`${formId}-line.${index}.note`} label={t('erp.fields.note')} className='min-w-0 flex-1'>
                      <Input id={`${formId}-line.${index}.note`} value={line.note} onChange={(event) => setLine(line.key, { note: event.target.value })} />
                    </ReconField>
                    <Button type='button' variant='ghost' size='sm' onClick={() => removeLine(line.key)}>{t('reconciliation.removeLine')}</Button>
                  </div>
                  {summary ? (
                    <div className='flex flex-col gap-2 sm:col-span-5'>
                      {refund ? (
                        <>
                          <span className='text-sm text-muted-foreground tabular-nums'>
                            {`${t('reconciliation.refundableAmount')} ${formatAmount(refundable, locale)}`}
                          </span>
                          {overRefund ? (
                            <Alert role='status'>
                              <AlertDescription>{t('reconciliation.refundExceedsWarning')}</AlertDescription>
                            </Alert>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <span className='text-sm text-muted-foreground tabular-nums'>
                            {`${t('reconciliation.reconRemainingAmount')} ${formatAmount(remaining, locale)}`}
                          </span>
                          {overReceived ? (
                            <Alert role='status'>
                              <AlertDescription>
                                {t(reconIncome ? 'reconciliation.overReceivedWarning' : 'reconciliation.overReceivedOrderWarning')}
                              </AlertDescription>
                            </Alert>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : null}
                </FieldGroup>
                );
              })}
              <Button type='button' variant='outline' size='sm' onClick={addEmptyLine}>{t('reconciliation.addLine')}</Button>
            </DetailSection>
          )}
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel files={record?.files ?? []} ids={values.fileIds} disabled={busy} onChange={(ids) => set('fileIds', [...ids])} />
          </DetailSection>
          <ReceivableOrderPicker open={pickingOrder} onOpenChange={setPickingOrder} onPick={boundSalesOrder} />
          <ReconPicker apiBase='receivable-recons' resourceId={RECEIVABLE_RECONS_RESOURCE.id} open={pickingRecon} onOpenChange={setPickingRecon} onPick={boundRecon} />
          {kind.id === 'income' ? (
            <SalesReturnPicker
              open={pickingReturn}
              onOpenChange={setPickingReturn}
              customerId={values.customerId || undefined}
              salesOrderId={values.bindMode === 'sales_order'
                ? values.lines.map((line) => line.salesOrderId).find((one) => one !== '') || undefined
                : undefined}
              onPick={(option) => {
                setPickingReturn(false);
                setTouched(true);
                setValues((old) => ({
                  ...old, salesReturnId: option.id, salesReturnNo: option.docNo,
                }));
              }}
            />
          ) : null}
          {leave.dialog}
        </FeedbackForm>
      </PageContainer>
    </RouteChildPage>
  );
}
