import {
  ApiClientError, useApiClient, usePageBreadcrumb, useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams, useResolvedPath } from 'react-router';

import { AmountField } from '#components/erp/amount-field';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { DateField } from '#components/erp/date-field';
import { DetailSection } from '#components/erp/detail';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { useValidationFocus } from '#components/erp/use-validation-focus';
import { LinkedFieldError } from '#components/erp/page-fields';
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
import { FieldGroup } from '#components/ui/field';
import { Input } from '#components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';

import { useAncestorSearch } from '../../routing/route-context.js';
import { ReconciliationClient, type ReconRecord } from './client.js';
import { ReconField } from './fields.js';
import type { ReconKind } from './kinds.js';
import { RECON_LIST_KEYS } from './page-id.js';
import { formatAmount } from '../orders/model.js';
import type { SourceDoc } from './client.js';
import {
  emptyReconForm, financeErrorText, netPeriodOf, reconFieldErrors, reconFormOf, reconInputOf,
  validateRecon, type ReconFormValues, type SourceMeta,
} from './model.js';
import { PartnerSelect } from './partner-select.js';
import { SourceDocPicker } from './pickers.js';

/** 新建、编辑应收与应付对账单。明细是勾选已过账单据后由服务摊开的只读快照。 */
export function ReconFormPage({ kind, editing }: {
  readonly kind: ReconKind;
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
  const record = useRecord<ReconRecord>(`${kind.api}/${encodeURIComponent(id)}`, editing && view.can);
  const projects = useDictEntries('project', dictView.can);
  const invoiceTypes = useDictEntries('invoice_type', dictView.can);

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
  if (pending) return shell(<p role='status'>{t('status.loading')}</p>);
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
    <ReconFormView
      key={record.data?.updatedAt}
      kind={kind}
      client={client}
      initial={record.data ? reconFormOf(record.data, kind) : emptyReconForm()}
      record={record.data}
      projects={projects.items}
      invoiceTypes={invoiceTypes.items}
      canConfirm={confirm.can}
      optionsView={optionsView.can}
    />
  );
}

interface ReconFormViewProps {
  readonly kind: ReconKind;
  readonly client: ReconciliationClient;
  readonly initial: ReconFormValues;
  readonly record: ReconRecord | undefined;
  readonly projects: readonly DictEntry[] | undefined;
  readonly invoiceTypes: readonly DictEntry[] | undefined;
  readonly canConfirm: boolean;
  readonly optionsView: boolean;
}

function ReconFormView({
  kind, client, initial, record, projects, invoiceTypes, canConfirm, optionsView,
}: ReconFormViewProps): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<ReconFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validateRecon(current, t),
    setErrors,
    skipComboboxBlur: true,
  });

  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const { focusErrors } = useValidationFocus(formId);
  const [picking, setPicking] = useState(false);
  const [pickingReturn, setPickingReturn] = useState(false);
  const leave = usePageLeave(touched && !saved, busy);

  const set = <K extends keyof ReconFormValues>(key: K, value: ReconFormValues[K]): void => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => old[key] === undefined ? old : { ...old, [key]: undefined });
  };
  const applySources = (
    sourceIds: readonly string[],
    returnDocIds: readonly string[],
    meta: Readonly<Record<string, SourceMeta>>,
  ): void => {
    const nextMeta: Record<string, SourceMeta> = {};
    for (const id of [...sourceIds, ...returnDocIds]) {
      const entry = meta[id];
      if (entry !== undefined) nextMeta[id] = entry;
    }
    const net = netPeriodOf(sourceIds, returnDocIds, meta);
    setTouched(true);
    setValues((old) => ({
      ...old,
      sourceIds,
      returnDocIds,
      sourceMeta: nextMeta,
      ...(net === undefined ? {} : { periodAmount: net }),
    }));
    setErrors((old) => {
      const next: Record<string, string | undefined> = { ...old };
      delete next.sourceIds;
      if (net !== undefined) delete next.periodAmount;
      return next;
    });
  };
  const pickSources = (
    pickerSide: 'out' | 'in' | 'return',
    ids: readonly string[],
    docs: readonly SourceDoc[],
  ): void => {
    const meta: Record<string, SourceMeta> = { ...values.sourceMeta };
    for (const doc of docs) {
      meta[doc.id] = {
        docNo: doc.docNo,
        amount: typeof doc.amount === 'number' ? doc.amount : null,
        side: pickerSide,
      };
    }
    if (pickerSide === 'return') applySources(values.sourceIds, [...ids], meta);
    else applySources([...ids], values.returnDocIds, meta);
  };
  const removeSource = (id: string): void => {
    const meta: Record<string, SourceMeta> = { ...values.sourceMeta };
    delete meta[id];
    applySources(values.sourceIds.filter((one) => one !== id), values.returnDocIds, meta);
    setErrors((old) => old[`settled-${id}`] === undefined ? old : { ...old, [`settled-${id}`]: undefined });
  };
  const removeReturn = (id: string): void => {
    const meta: Record<string, SourceMeta> = { ...values.sourceMeta };
    delete meta[id];
    applySources(values.sourceIds, values.returnDocIds.filter((one) => one !== id), meta);
    setErrors((old) => old[`settled-${id}`] === undefined ? old : { ...old, [`settled-${id}`]: undefined });
  };
  const setSettledAmount = (id: string, value: string): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      settledAmounts: { ...old.settledAmounts, [id]: value },
    }));
    setErrors((old) => old[`settled-${id}`] === undefined ? old : { ...old, [`settled-${id}`]: undefined });
  };

  const doSubmit = async (register: boolean): Promise<void> => {
    if (busy) return;
    const found = validateRecon(values, t);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      focusErrors(found);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const input = reconInputOf(values, kind);
      let result = record
        ? await client.update(kind.api, record.id, input)
        : await client.create(kind.api, input);
      if (register) {
        try {
          result = await client.confirm(kind.api, result.id);
        } catch (cause) {
          // R-152：PATCH/新建成功但登记失败时，单据仍是草稿；如实说清已存草稿与失败原因。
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
        title: register
          ? t('reconciliation.registeredToast', { docNo: result.docNo })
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
      const fieldErrors = reconFieldErrors(cause);
      setErrors(fieldErrors);
      focusErrors(fieldErrors);
      if (cause instanceof ApiClientError && cause.reason === 'RECON_NOT_DRAFT')
        void navigate({ pathname: '..', search: location.search }, { replace: true });
    } finally {
      setBusy(false);
    }
  };

  const projectChoices = dictChoices(projects);
  const typeChoices = dictChoices(invoiceTypes);
  const choiceLabel = (
    choices: readonly { readonly value: string; readonly label: string }[],
    value: string,
  ): string | undefined => choices.find((option) => option.value === value)?.label;
  const sourceLabelOf = (id: string): string => {
    const docNo = values.sourceMeta[id]?.docNo.trim() ?? '';
    return docNo === '' ? id : docNo;
  };

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={record ? t(`${kind.l}.editTitle`) : t(`${kind.l}.newTitle`)}
          actions={
            <>
              <Button variant='outline' disabled={busy} onClick={() => void navigate({ pathname: '..', search: location.search }, { replace: true })}>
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
          onBlur={(event) => {
            // 来源按钮只是打开选单弹窗的触发器，不是待填字段；聚焦到弹窗时不能触发主表单校验。
            if ((event.target as HTMLElement).id === `${formId}-sourceIds`) return;
            onBlur(event);
          }}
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
              <ReconField id={`${formId}-reconDate`} label={t('reconciliation.reconDate')} required error={errors.reconDate}>
                <DateField
                  id={`${formId}-reconDate`}
                  invalid={Boolean(errors.reconDate)}
                  value={values.reconDate}
                  onChange={(next) => set('reconDate', next)}
                />
              </ReconField>
              <ReconField id={`${formId}-partnerId`} label={t(kind.partnerKind === 'customer' ? 'reconciliation.customer' : 'reconciliation.supplier')} required error={errors.partnerId}>
                <PartnerSelect
                  id={`${formId}-partnerId`}
                  partnerKind={kind.partnerKind}
                  resourceId={kind.resource.id}
                  value={values.partnerId}
                  onChange={(next) => set('partnerId', next)}
                  selected={kind.partnerKind === 'customer' ? record?.customer ?? null : record?.supplier ?? null}
                  required
                  ariaLabel={t(kind.partnerKind === 'customer' ? 'reconciliation.customer' : 'reconciliation.supplier')}
                />
              </ReconField>
              <ReconField id={`${formId}-periodAmount`} label={t('reconciliation.periodAmount')} required error={errors.periodAmount}>
                <AmountField id={`${formId}-periodAmount`} label={t('reconciliation.periodAmount')} value={values.periodAmount} onChange={(value) => set('periodAmount', value)} min={0} />
              </ReconField>
              <ReconField id={`${formId}-expectedPayDate`} label={t('reconciliation.expectedPayDate')}>
                <DateField
                  id={`${formId}-expectedPayDate`}
                  value={values.expectedPayDate}
                  onChange={(next) => set('expectedPayDate', next)}
                />
              </ReconField>
              <ReconField id={`${formId}-contactName`} label={t('reconciliation.contactName')}>
                <Input id={`${formId}-contactName`} value={values.contactName} onChange={(event) => set('contactName', event.target.value)} />
              </ReconField>
              <ReconField id={`${formId}-phone`} label={t('reconciliation.phone')}>
                <Input id={`${formId}-phone`} value={values.phone} onChange={(event) => set('phone', event.target.value)} />
              </ReconField>
              {kind.typeDict === 'invoice_type' ? (
                <ReconField id={`${formId}-invoiceTypeCode`} label={t('reconciliation.invoiceType')} error={errors.invoiceTypeCode}>
                  <Select items={typeChoices} value={values.invoiceTypeCode || null} onValueChange={(next) => set('invoiceTypeCode', next ?? '')}>
                    <SelectTrigger id={`${formId}-invoiceTypeCode`} className='w-full' title={choiceLabel(typeChoices, values.invoiceTypeCode)}><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                    <SelectContent>{typeChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                  </Select>
                </ReconField>
              ) : null}
              <ReconField id={`${formId}-projectCode`} label={t('reconciliation.project')}>
                <Select items={projectChoices} value={values.projectCode || null} onValueChange={(next) => set('projectCode', next ?? '')}>
                  <SelectTrigger id={`${formId}-projectCode`} className='w-full' title={choiceLabel(projectChoices, values.projectCode)}><SelectValue placeholder={t('orderDocs.form.choose')} /></SelectTrigger>
                  <SelectContent>{projectChoices.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
              </ReconField>
              <ReconField id={`${formId}-handlerUserId`} label={t('reconciliation.handler')} error={errors.handlerUserId}>
                <PersonSelect
                  id={`${formId}-handlerUserId`}
                  value={values.handlerUserId}
                  onChange={(value) => set('handlerUserId', value)}
                  selected={record?.handler ?? null}
                  enabled={optionsView}
                  labels={personSelectLabels(t, t('reconciliation.handler'))}
                />
              </ReconField>
              <ReconField id={`${formId}-remark`} label={t('erp.fields.note')} className='sm:col-span-2'>
                <Textarea id={`${formId}-remark`} rows={2} value={values.remark} onChange={(event) => set('remark', event.target.value)} />
              </ReconField>
            </FieldGroup>
          </DetailSection>
          <DetailSection
            title={t('reconciliation.snapshotLines')}
            actions={
              <div className='flex flex-wrap gap-2'>
                <Button
                  id={`${formId}-sourceIds`}
                  type='button'
                  size='sm'
                  variant='outline'
                  aria-invalid={errors.sourceIds ? true : undefined}
                  aria-describedby={errors.sourceIds ? `${formId}-sourceIds-error` : undefined}
                  onClick={() => setPicking(true)}
                >
                  {t(kind.sourceKind === 'out' ? 'reconciliation.pickOutbound' : 'reconciliation.pickInbound')}
                </Button>
                {kind.id === 'receivable' ? (
                  <Button type='button' size='sm' variant='outline' onClick={() => setPickingReturn(true)}>
                    {t('reconciliation.pickSalesReturnDoc')}
                  </Button>
                ) : null}
              </div>
            }
          >
            <p className='text-sm text-muted-foreground'>{t('reconciliation.snapshotHint')}</p>
            <p className='text-sm text-muted-foreground'>{t('reconciliation.settledAmountHint')}</p>
            {errors.sourceIds ? (
              <p id={`${formId}-sourceIds-error`} tabIndex={-1} role='alert' className='text-sm text-destructive'>
                {errors.sourceIds}
              </p>
            ) : null}
            <ul className='divide-y'>
              {values.sourceIds.map((id) => {
                const label = sourceLabelOf(id);
                return (
                  <li key={id} className='flex flex-wrap items-center gap-2 py-2 text-sm'>
                    <span className='tabular-nums' title={label}>{label}</span>
                    <AmountField
                      id={`${formId}-settled-${id}`}
                      label={`${t('reconciliation.settledAmount')} ${label}`}
                      value={values.settledAmounts[id] ?? ''}
                      onChange={(value) => setSettledAmount(id, value)}
                      min={0}
                      className='w-40'
                    />
                    {errors[`settled-${id}`]
                      ? (
                        <LinkedFieldError controlId={`${formId}-settled-${id}`}>
                          {errors[`settled-${id}`]}
                        </LinkedFieldError>
                      )
                      : null}
                    <Button type='button' variant='ghost' size='sm' onClick={() => removeSource(id)}>
                      {t('reconciliation.removeSource')}
                    </Button>
                  </li>
                );
              })}
            </ul>
            {kind.id === 'receivable' ? (
              <div className='flex flex-col gap-2'>
                <p className='text-sm font-medium'>{t('reconciliation.returnDocs')}</p>
                <ul className='divide-y'>
                  {values.returnDocIds.map((id) => {
                    const meta = values.sourceMeta[id];
                    const label = sourceLabelOf(id);
                    return (
                      <li key={id} className='flex flex-wrap items-center gap-2 py-2 text-sm'>
                        <span className='tabular-nums' title={label}>{label}</span>
                        {typeof meta?.amount === 'number' ? (
                          <span className='tabular-nums text-muted-foreground'>
                            {formatAmount(meta.amount, locale)}
                          </span>
                        ) : null}
                        <Button type='button' variant='ghost' size='sm' onClick={() => removeReturn(id)}>
                          {t('reconciliation.removeSource')}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </DetailSection>
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel files={record?.files ?? []} ids={values.fileIds} disabled={busy} onChange={(ids) => set('fileIds', [...ids])} />
          </DetailSection>
          <SourceDocPicker
            kind={kind} open={picking} onOpenChange={setPicking}
            partnerId={values.partnerId || undefined}
            selected={values.sourceIds}
            onPick={(ids, docs) => pickSources(kind.sourceKind, ids, docs)}
          />
          {kind.id === 'receivable' ? (
            <SourceDocPicker
              kind={kind} sourceKind='return' open={pickingReturn} onOpenChange={setPickingReturn}
              partnerId={values.partnerId || undefined}
              selected={values.returnDocIds}
              onPick={(ids, docs) => pickSources('return', ids, docs)}
            />
          ) : null}
          {optionsView ? null : null}
          {leave.dialog}
        </FeedbackForm>
      </PageContainer>
    </RouteChildPage>
  );
}
