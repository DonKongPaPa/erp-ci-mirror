import {
  ApiClientError,
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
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
import { DateField } from '#components/erp/date-field';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { DetailSection } from '#components/erp/detail';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { errorText } from '#components/erp/messages';
import { PersonSelectField } from '#components/erp/page-fields';
import {
  defaultDictRate,
  dictChoices,
  taxRateChoices,
  useDictEntries,
  usePersonOptions,
  type DictEntry,
  type OptionChoice,
} from '#components/erp/options';
import { useRecord } from '#components/erp/record';
import { partyAutofillOf, partyDetailPath } from '#components/erp/party-detail';
import { FeedbackForm } from '#components/feedback-form';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { RouteChildPage } from '#components/route-child-page';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { FieldGroup } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';

import { useAncestorSearch } from '../../routing/route-context.js';
import { usePageLeave } from '../../routing/route-leave-boundary.js';
import type { LineDraft } from '../orders/model.js';
import { LinesEditor } from '../orders/lines-editor.js';
import { newLine } from '../orders/model.js';
import { PageField, SelectField } from '../orders/fields.js';
import {
  useReferencePage,
  type Choice,
  type Item,
  type PartnerOption,
  type WarehouseOption,
} from '../orders/reference.js';
import { QuotationsClient, type Quotation } from './client.js';
import { QuotationTotals } from './fields.js';
import {
  emptyQuotationForm,
  quotationFieldErrors,
  quotationFormOf,
  quotationInputOf,
  validateQuotationForm,
  type QuotationFormValues,
} from './model.js';
import { QUOTATIONS_LIST_KEYS, QUOTATIONS_RESOURCE } from './page-id.js';

/**
 * 新建与编辑报价单（`/quotations/new`、`/quotations/:id/edit`）：盖在列表上的子页。
 * 表头字段照旧系统「报价单」的原字；明细复用销售订单的编辑器（少「图片」）。
 * 金额与六个合计由服务端算，页面只录原始输入、回显服务端返回的值；只有草稿能改。
 */
export default function QuotationFormPage({
  editing,
}: {
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const { session } = useAuthentication();
  const params = useParams();
  const quotationId = editing ? (params.quotationId ?? '') : '';
  const client = useMemo(() => new QuotationsClient(api), [api]);
  const view = useCan({ resource: QUOTATIONS_RESOURCE, action: 'view' });
  const create = useCan({ resource: QUOTATIONS_RESOURCE, action: 'create' });
  const update = useCan({ resource: QUOTATIONS_RESOURCE, action: 'update' });
  // R-133：只有持 viewCost 的会话才现查并显示单件成本。
  const viewCost = useCan({ resource: QUOTATIONS_RESOURCE, action: 'viewCost' });
  const allowed = editing ? update.can : create.can;
  const pending = editing ? update.isPending || view.isPending : create.isPending;
  const itemsView = useCan({ resource: { type: 'composite', id: 'items' }, action: 'view' });
  const customerView = useCan({ resource: { type: 'composite', id: 'customers' }, action: 'view' });
  const warehouseView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'warehouseView',
  });
  const dictView = useCan({ resource: { type: 'composite', id: 'bizDict' }, action: 'view' });
  const optionsView = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  // 新建时判断当前登录人是不是在职员工：只按自己的姓名发一次带 q 的搜索，
  // 不再为这个默认值拉全量名单。
  const selfSearch = usePersonOptions(
    optionsView.can && !editing && (session?.user?.name ?? '').trim() !== '',
    session?.user?.name ?? '',
  );
  const request = useRecord<Quotation>(
    quotationId ? `quotations/${encodeURIComponent(quotationId)}` : '',
    editing && view.can,
  );
  const quotation = request.data;
  const items = useReferencePage<Item>('items', itemsView.can);
  const customers = useReferencePage<PartnerOption>(
    'customers/options',
    customerView.can,
  );
  const warehouses = useReferencePage<WarehouseOption>(
    'warehouses?status=active',
    warehouseView.can,
  );
  const settlements = useDictEntries('settlement', dictView.can);
  const projects = useDictEntries('project', dictView.can);
  const taxRates = useDictEntries('tax_rate', dictView.can);
  const defaultTaxRate = defaultDictRate(taxRates.items);

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  const listLevel = {
    label: t('navigation.quotations'),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, QUOTATIONS_LIST_KEYS),
    },
  };
  const title = editing ? t('quotations.editTitle') : t('quotations.newTitle');
  usePageBreadcrumb(
    editing
      ? [
          listLevel,
          { label: quotation?.docNo ?? t('quotations.detailTitle') },
          { label: title },
        ]
      : [listLevel, { label: title }],
  );
  const description = editing
    ? t('quotations.editDescription', { docNo: quotation?.docNo ?? '' })
    : t('quotations.newDescription');

  // 新建时要先看人员在不在在职选项里，再决定销售员默认值；否则会把 root 的裸 id 预填进去。
  if (pending || (!editing && selfSearch.loading))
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
  if (editing && quotation === undefined)
    return (
      <FormShell title={title} description={description}>
        {!view.can ? (
          <p role='alert' className='text-sm text-muted-foreground'>
            {t('erp.errors.denied')}
          </p>
        ) : request.error !== undefined ? (
          <Alert variant='destructive'>
            <AlertDescription>{errorText(request.error, t)}</AlertDescription>
          </Alert>
        ) : (
          <p role='status' className='text-sm text-muted-foreground'>
            {t('status.loading')}
          </p>
        )}
      </FormShell>
    );
  if (quotation && quotation.status !== 'draft')
    return (
      <FormShell title={title} description={description}>
        <Alert>
          <AlertDescription>{t('quotations.form.notDraft')}</AlertDescription>
        </Alert>
      </FormShell>
    );
  const selfIsEmployee =
    session?.user.id !== undefined &&
    selfSearch.items?.some((person) => person.userId === session.user.id) === true;
  const initialValues = quotation
    ? quotationFormOf(quotation)
    : emptyQuotationForm(selfIsEmployee ? session?.user.id : '');
  // 新单默认销售员不是单据行上的历史值，标签用会话里的姓名补上，不另发请求。
  const selectedHandler =
    quotation?.handler ??
    (selfIsEmployee
      ? { userId: String(session?.user.id), name: session?.user.name ?? null }
      : null);
  return (
    <QuotationForm
      // 默认销售员要等会话与「当前人是否在职」的搜索落定；落定后换 key 重挂一次，
      // 让 initial 真正带进表单（用户还没开始填，重挂不丢输入）。
      key={`${quotation?.updatedAt ?? 'new'}:${initialValues.handlerUserId}`}
      client={client}
      initial={initialValues}
      quotation={quotation}
      selectedHandler={selectedHandler}
      personOptionsEnabled={optionsView.can}
      items={items.items}
      customers={customers.items}
      warehouses={warehouses.items}
      settlements={settlements.items}
      projects={projects.items}
      defaultTaxRate={defaultTaxRate}
      taxRateChoices={taxRateChoices(taxRates.items)}
      showUnitCost={viewCost.can}
      onNotDraft={request.reload}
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

interface FormProps {
  readonly client: QuotationsClient;
  readonly initial: QuotationFormValues;
  /** 传了就是编辑。 */
  readonly quotation: Quotation | undefined;
  readonly selectedHandler: { readonly userId: string; readonly name: string | null } | null;
  readonly items: readonly Item[] | undefined;
  readonly customers: readonly PartnerOption[] | undefined;
  readonly warehouses: readonly WarehouseOption[] | undefined;
  readonly settlements: readonly DictEntry[] | undefined;
  readonly projects: readonly DictEntry[] | undefined;
  readonly personOptionsEnabled: boolean;
  readonly defaultTaxRate: string;
  /** 明细税率的档位：value 是字典 rate、label 是名称。 */
  readonly taxRateChoices: readonly OptionChoice[];
  /** R-133：持有 quotations.viewCost 时在明细里显示单件估算成本。 */
  readonly showUnitCost: boolean;
  readonly onNotDraft: () => void;
}

function QuotationForm({
  client,
  initial,
  quotation,
  selectedHandler,
  items,
  customers,
  warehouses,
  settlements,
  projects,
  personOptionsEnabled,
  defaultTaxRate,
  taxRateChoices,
  showUnitCost,
  onNotDraft,
}: FormProps): ReactElement {
  const { t } = useTranslation();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<QuotationFormValues>(initial);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validateQuotationForm(current, t),
    setErrors,
    skipComboboxBlur: true,
  });

  const [error, setError] = useState<string>();
  const [focus, setFocus] = useState<{ readonly key: string; readonly at: number }>();
  const leave = usePageLeave(touched && !saved, busy);

  // 与订单同一条规则：选客户后带出档案里本来就存在报价单上的三列，用户改过的不动。
  const api = useApiClient();
  const autofilledRef = useRef({
    contactName: false,
    contactPhone: false,
    deliveryAddress: false,
  });
  const [autofillPartnerId, setAutofillPartnerId] = useState('');
  useEffect(() => {
    if (!autofillPartnerId) return;
    const controller = new AbortController();
    void api
      .request<Parameters<typeof partyAutofillOf>[0]>({
        path: partyDetailPath('customer', autofillPartnerId),
        signal: controller.signal,
      })
      .then((detail) => {
        if (controller.signal.aborted) return;
        setTouched(true);
        setValues((old) => {
          const fill = partyAutofillOf(detail);
          const defaults = {
            contactName: fill.contactName ?? '',
            contactPhone: fill.phone ?? '',
            deliveryAddress: fill.address ?? '',
          };
          const next = { ...old };
          for (const key of ['contactName', 'contactPhone', 'deliveryAddress'] as const) {
            if (!defaults[key]) continue;
            if (autofilledRef.current[key] || !old[key].trim()) {
              next[key] = defaults[key];
              autofilledRef.current[key] = true;
            }
          }
          return next;
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, autofillPartnerId]);

  const set = <K extends keyof QuotationFormValues>(
    key: K,
    value: QuotationFormValues[K],
  ): void => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => (old[key] === undefined ? old : { ...old, [key]: undefined }));
  };
  const setLine = (key: string, patch: Readonly<Partial<LineDraft>>): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    }));
  };
  const addLine = (): void => {
    setTouched(true);
    setErrors((old) => (old.lines === undefined ? old : { ...old, lines: undefined }));
    setValues((old) => ({
      ...old,
      lines: [...old.lines, { ...newLine(defaultTaxRate), pendingItemName: '' }],
    }));
  };
  /** 删的是没保存的行，不是删单据。 */
  const removeLine = (key: string): void => {
    setTouched(true);
    setValues((old) => ({ ...old, lines: old.lines.filter((line) => line.key !== key) }));
    setErrors((old) =>
      Object.fromEntries(Object.entries(old).filter(([name]) => !name.endsWith(`-${key}`))),
    );
  };

  useEffect(() => {
    if (!focus) return;
    document.getElementById(`${formId}-${focus.key}`)?.focus();
  }, [focus, formId]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = validateQuotationForm(values, t);
    setErrors(() => found);
    const first = Object.entries(found).find(([, message]) => message)?.[0];
    if (first !== undefined) {
      setFocus({ key: first, at: Date.now() });
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const input = quotationInputOf(values);
      const result = quotation
        ? await client.update(quotation.id, input)
        : await client.create(input);
      toaster.show({
        type: 'success',
        title: quotation
          ? t('quotations.toasts.saved', { name: result.docNo })
          : t('quotations.toasts.created', { name: result.docNo }),
      });
      setSaved(true);
      leave.allow();
      await navigate(
        {
          pathname: `/quotations/${encodeURIComponent(result.id)}`,
          search: location.search,
        },
        { replace: true },
      );
    } catch (next) {
      setError(errorText(next, t));
      setErrors(quotationFieldErrors(next));
      if (next instanceof ApiClientError && next.reason === 'QUOTATION_NOT_DRAFT')
        onNotDraft();
    } finally {
      setBusy(false);
    }
  };

  const leavePage = (): void => {
    void navigate({ pathname: '/quotations', search: location.search }, { replace: true });
  };

  const customerChoices: Choice[] = (customers ?? []).map((customer) => ({
    value: customer.id,
    label: `${customer.code} ${customer.name}`,
  }));
  const choices = (entries: readonly DictEntry[] | undefined): Choice[] => dictChoices(entries);
  const warehouseChoices: Choice[] = (warehouses ?? []).map((one) => ({
    value: one.id,
    label: `${one.code} ${one.name}`,
    disabled: one.status !== 'active',
  }));
  const quoteDateError = errors.quoteDate;
  const validUntilError = errors.validUntil;
  const discountError = errors.discountAmount;

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={quotation ? t('quotations.editTitle') : t('quotations.newTitle')}
          description={
            quotation
              ? t('quotations.editDescription', { docNo: quotation.docNo })
              : t('quotations.newDescription')
          }
          actions={
            <>
              <Button variant='outline' disabled={busy} onClick={leavePage}>
                {t('actions.cancel')}
              </Button>
              <PendingButton type='submit' form={formId} busy={busy} action='save'>
                {t('quotations.actions.saveDraft')}
              </PendingButton>
            </>
          }
        />
        <FeedbackForm
          onBlur={onBlur}
          id={formId}
          onSubmit={(event) => void onSubmit(event)}
          submitting={busy}
          className='flex flex-col gap-6'
        >
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DetailSection title={t('quotations.form.header')}>
            <FieldGroup className='gap-x-4 sm:grid sm:grid-cols-2'>
              <SelectField
                id={`${formId}-customerId`}
                label={t('quotations.fields.customer')}
                error={errors.customerId}
                value={values.customerId}
                onChange={(customerId) => {
                  set('customerId', customerId);
                  setAutofillPartnerId(customerId);
                }}
                options={customerChoices}
                placeholder={t('erp.partyPick.customer')}
                disabled={busy}
              />
              <PageField
                id={`${formId}-quoteDate`}
                label={t('quotations.fields.quoteDate')}
                required
                error={quoteDateError}
              >
                <DateField
                  id={`${formId}-quoteDate`}
                  invalid={Boolean(quoteDateError)}
                  disabled={busy}
                  value={values.quoteDate}
                  onChange={(next) => set('quoteDate', next)}
                />
              </PageField>
              <PageField
                id={`${formId}-validUntil`}
                label={t('quotations.fields.validUntil')}
                error={validUntilError}
              >
                <DateField
                  id={`${formId}-validUntil`}
                  invalid={Boolean(validUntilError)}
                  disabled={busy}
                  value={values.validUntil}
                  onChange={(next) => set('validUntil', next)}
                />
              </PageField>
              <SelectField
                id={`${formId}-warehouseId`}
                label={t('quotations.fields.warehouse')}
                error={errors.warehouseId}
                value={values.warehouseId}
                onChange={(warehouseId) => set('warehouseId', warehouseId)}
                options={warehouseChoices}
                placeholder={t('quotations.form.choose')}
                disabled={busy}
              />
              <SelectField
                id={`${formId}-settlementCode`}
                label={t('quotations.fields.settlement')}
                error={errors.settlementCode}
                value={values.settlementCode}
                onChange={(settlementCode) => set('settlementCode', settlementCode)}
                options={choices(settlements)}
                placeholder={t('quotations.form.choose')}
                disabled={busy}
              />
              <SelectField
                id={`${formId}-projectCode`}
                label={t('quotations.fields.project')}
                error={errors.projectCode}
                value={values.projectCode}
                onChange={(projectCode) => set('projectCode', projectCode)}
                options={choices(projects)}
                placeholder={t('quotations.form.choose')}
                disabled={busy}
              />
              <PersonSelectField
                id={`${formId}-handlerUserId`}
                label={t('quotations.fields.handler')}
                error={errors.handlerUserId}
                value={values.handlerUserId}
                onChange={(handlerUserId) => set('handlerUserId', handlerUserId)}
                selected={selectedHandler}
                enabled={personOptionsEnabled}
                disabled={busy}
              />
              <PageField id={`${formId}-customerOrderNo`} label={t('quotations.fields.customerOrderNo')}>
                <Input
                  id={`${formId}-customerOrderNo`}
                  autoComplete='off'
                  maxLength={64}
                  disabled={busy}
                  value={values.customerOrderNo}
                  onChange={(event) => set('customerOrderNo', event.target.value)}
                />
              </PageField>
              <PageField id={`${formId}-remark`} label={t('quotations.fields.remark')}>
                <Textarea
                  id={`${formId}-remark`}
                  rows={2}
                  maxLength={1000}
                  disabled={busy}
                  value={values.remark}
                  onChange={(event) => set('remark', event.target.value)}
                />
              </PageField>
              <PageField id={`${formId}-contactName`} label={t('quotations.fields.contactName')}>
                <Input
                  id={`${formId}-contactName`}
                  autoComplete='off'
                  maxLength={128}
                  disabled={busy}
                  value={values.contactName}
                  onChange={(event) => {
                    autofilledRef.current.contactName = false;
                    set('contactName', event.target.value);
                  }}
                />
              </PageField>
              <PageField id={`${formId}-contactPhone`} label={t('quotations.fields.contactPhone')}>
                <Input
                  id={`${formId}-contactPhone`}
                  autoComplete='off'
                  maxLength={64}
                  disabled={busy}
                  value={values.contactPhone}
                  onChange={(event) => {
                    autofilledRef.current.contactPhone = false;
                    set('contactPhone', event.target.value);
                  }}
                />
              </PageField>
              <PageField
                id={`${formId}-deliveryAddress`}
                label={t('quotations.fields.deliveryAddress')}
                className='sm:col-span-2'
              >
                <Input
                  id={`${formId}-deliveryAddress`}
                  autoComplete='off'
                  maxLength={512}
                  disabled={busy}
                  value={values.deliveryAddress}
                  onChange={(event) => {
                    autofilledRef.current.deliveryAddress = false;
                    set('deliveryAddress', event.target.value);
                  }}
                />
              </PageField>
              <PageField
                id={`${formId}-discountAmount`}
                label={t('quotations.fields.discountAmount')}
                error={discountError}
              >
                <AmountField
                  id={`${formId}-discountAmount`}
                  label={t('quotations.fields.discountAmount')}
                  value={values.discountAmount}
                  onChange={(value) => set('discountAmount', value)}
                  min={0}
                  precision={4}
                  disabled={busy}
                />
              </PageField>
            </FieldGroup>
          </DetailSection>
          <LinesEditor
            formId={formId}
            lines={values.lines}
            errors={errors}
            items={items}
            taxRateChoices={taxRateChoices}
            disabled={busy}
            // RS-SAL-029：报价明细没有图片列（R-022 验收 7、复刻功能语义清单 :103）。
            showImageColumn={false}
            // R-135：报价单允许先记需求——明细行可以不选物料，只填品名说明。
            allowPendingItem
            // R-133：报价单打开单件估算成本列，按报价日期现查。
            showUnitCost={showUnitCost}
            unitCostDate={values.quoteDate}
            // 报价单仍用待定行：LinesEditor 在 allowPendingItem 下回调空数组表示「加一行空行」。
            onAddItems={(items) => {
              if (items.length === 0) addLine();
            }}
            onChange={setLine}
            onRemove={removeLine}
          />
          <DetailSection title={t('quotations.totals')}>
            <QuotationTotals quotation={quotation ?? null} />
          </DetailSection>
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel
              files={quotation?.files ?? []}
              ids={values.fileIds}
              disabled={busy}
              onChange={(fileIds) => set('fileIds', [...fileIds])}
            />
          </DetailSection>
          {leave.dialog}
        </FeedbackForm>
      </PageContainer>
    </RouteChildPage>
  );
}
