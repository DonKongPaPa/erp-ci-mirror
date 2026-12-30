import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import {
  ApiClientError,
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { X as XIcon } from 'lucide-react';
import {
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate, useParams, useResolvedPath } from 'react-router';

import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { DateField } from '#components/erp/date-field';
import { DetailSection } from '#components/erp/detail';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { useValidationFocus } from '#components/erp/use-validation-focus';
import { errorText } from '#components/erp/messages';
import { PersonSelectField } from '#components/erp/page-fields';
import {
  departmentChoices,
  dictChoices,
  useDepartmentOptions,
  useDictEntries,
  type DictEntry,
} from '#components/erp/options';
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

import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { useAncestorSearch } from '../../routing/route-context.js';
import { SALES } from '../orders/kinds.js';
import { useOrder } from '../orders/record.js';
import type { OrderReview } from '../orders/review-client.js';
import {
  itemChoices,
  useReferencePage,
  type Item,
} from '../orders/reference.js';
import { useListData } from '#hooks/use-list-data';
import { LinesTable } from '#components/erp/document';
import { NumberField } from '#components/erp/number-field';
import { PurchaseRequestsClient, type PurchaseRequest } from './client.js';
import { CellField, Dash, PageField, SelectField } from './fields.js';
import {
  emptyRequestForm,
  newLine,
  prefillRequestFromOrder,
  requestFieldErrors,
  requestFormOf,
  requestInputOf,
  validateRequestForm,
  type LineDraft,
  type RequestFormValues,
} from './model.js';
import {
  PURCHASE_REQUESTS_LIST_KEYS,
  PURCHASE_REQUESTS_RESOURCE,
} from './page-id.js';
import { usePurchaseRequest } from './record.js';

/**
 * 新建与编辑请购单（`/purchase-requests/new`、`/purchase-requests/:id/edit`）。
 * 表头字段照旧系统「请购单」新建页的原字；明细录物品、请购数量、预计单价，
 * 预计金额与表尾合计由服务端算，页面只回显，不自己补价也不自己加总。
 * 只有草稿或已驳回能改。
 */
export default function RequestFormPage({
  editing,
}: {
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const params = useParams();
  const location = useLocation();
  const { session } = useAuthentication();
  const id = editing ? (params.purchaseRequestId ?? '') : '';
  const client = useMemo(() => new PurchaseRequestsClient(api), [api]);
  const view = useCan({ resource: PURCHASE_REQUESTS_RESOURCE, action: 'view' });
  const create = useCan({ resource: PURCHASE_REQUESTS_RESOURCE, action: 'create' });
  const update = useCan({ resource: PURCHASE_REQUESTS_RESOURCE, action: 'update' });
  const allowed = editing ? update.can : create.can;
  // R-130 第一片：新建页读 ?sourceType=order&sourceId= 预填；取订单详情要 salesOrders.view。
  const search = new URLSearchParams(location.search);
  const sourceId = search.get('sourceType') === 'order' ? (search.get('sourceId') ?? '') : '';
  const hasSource = !editing && sourceId !== '';
  const salesOrderView = useCan({ resource: SALES.resource, action: 'view' });
  const sourceOrder = useOrder(
    SALES,
    hasSource ? sourceId : '',
    hasSource && salesOrderView.can,
  );
  // R-130 补记：提请购预填需求日期要读订单的已确认评审交期；没有评审读授权时回落最迟到货日。
  const orderReviewsView = useCan({
    resource: { type: 'composite', id: 'orderReviews' },
    action: 'view',
  });
  const reviewsPath = hasSource
    ? `order-reviews?${new URLSearchParams({ salesOrderId: sourceId, pageSize: '100' }).toString()}`
    : '';
  const reviews = useListData<{ items: readonly OrderReview[] }>(reviewsPath, {
    active: hasSource && salesOrderView.can && orderReviewsView.can,
  });
  const reviewsReady = !hasSource || !salesOrderView.can || !orderReviewsView.can
    || reviews.data !== undefined || reviews.error !== undefined;
  const pending = editing
    ? update.isPending || view.isPending
    : create.isPending
      || (hasSource && salesOrderView.isPending)
      || (hasSource && orderReviewsView.isPending)
      || (hasSource && !reviewsReady);
  const itemsView = useCan({
    resource: { type: 'composite', id: 'items' },
    action: 'view',
  });
  const dictView = useCan({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'view',
  });
  const optionsView = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const record = usePurchaseRequest(id, editing && view.can);
  const reviewsReadable = hasSource && salesOrderView.can
    && orderReviewsView.can && reviews.data !== undefined;
  const confirmedReview = reviews.data?.items
    .filter((row) => row.status === 'confirmed')
    .sort((left, right) => String(right.confirmedAt ?? right.reviewedAt)
      .localeCompare(String(left.confirmedAt ?? left.reviewedAt)))[0];
  const confirmedDeliveryDate = confirmedReview?.confirmedDeliveryDate ?? null;
  // 读不到评审时表单留空、提交也不带这个键，让服务端按确认交期 / 最迟到货日算默认值落库。
  const prefillRequiredDate = reviewsReadable
    ? (confirmedDeliveryDate ?? sourceOrder.data?.latestDeliveryDate ?? '')
    : '';
  const prefill = hasSource && sourceOrder.data !== undefined
    ? prefillRequestFromOrder(
        sourceOrder.data,
        { userId: String(session?.user.id ?? '') },
        t,
        prefillRequiredDate,
      )
    : undefined;
  const items = useReferencePage<Item>('items', itemsView.can);
  const departments = useDepartmentOptions(optionsView.can);
  const projects = useDictEntries('project', dictView.can);
  const request = record.data;

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  const listLevel = {
    label: t('navigation.purchaseRequests'),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, PURCHASE_REQUESTS_LIST_KEYS),
    },
  };
  const title = editing
    ? t('purchaseRequests.editTitle')
    : t('purchaseRequests.newTitle');
  const description = editing
    ? t('purchaseRequests.editDescription', { docNo: request?.docNo ?? '' })
    : t('purchaseRequests.newDescription');
  usePageBreadcrumb(
    editing
      ? [listLevel, { label: request?.docNo ?? t('purchaseRequests.detailTitle') }, { label: title }]
      : [listLevel, { label: title }],
  );

  if (pending)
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
  if (hasSource && salesOrderView.can && sourceOrder.data === undefined && sourceOrder.error === undefined)
    return (
      <FormShell title={title} description={description}>
        <p role='status' className='text-sm text-muted-foreground'>
          {t('status.loading')}
        </p>
      </FormShell>
    );
  if (editing && request === undefined)
    return (
      <FormShell title={title} description={description}>
        {!view.can ? (
          <p role='alert' className='text-sm text-muted-foreground'>
            {t('erp.errors.denied')}
          </p>
        ) : record.error !== undefined ? (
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
  if (
    request &&
    request.status !== 'draft' &&
    request.status !== 'rejected'
  )
    return (
      <FormShell title={title} description={description}>
        <Alert>
          <AlertDescription>{t('purchaseRequests.form.notEditable')}</AlertDescription>
        </Alert>
      </FormShell>
    );
  const sourceText = !hasSource
    ? ''
    : sourceOrder.data === undefined
      ? t('purchaseRequests.prefill.sourceUnreadable')
      : t('purchaseRequests.prefill.source', { docNo: sourceOrder.data.orderNo });
  const initial = request
    ? requestFormOf(request)
    : prefill === undefined
      ? hasSource
        ? {
            ...emptyRequestForm(),
            requesterUserId: String(session?.user.id ?? ''),
            salesOrderId: sourceId,
          }
        : emptyRequestForm()
      : prefill.values;
  const requesterSelected = request !== undefined
    ? { userId: request.requester.userId, name: request.requester.name }
    : initial.requesterUserId !== ''
      ? {
          userId: initial.requesterUserId,
          name: session?.user.name ?? initial.requesterUserId,
        }
      : null;
  return (
    <RequestForm
      key={request?.updatedAt ?? (prefill === undefined
        ? (hasSource ? `source-${sourceId}-unreadable` : 'new')
        : `source-${sourceId}-${sourceOrder.data?.updatedAt ?? ''}-${prefillRequiredDate}`)}
      client={client}
      editing={editing}
      initial={initial}
      request={request}
      requesterSelected={requesterSelected}
      sourceText={sourceText}
      sourceNoShortage={prefill?.noShortage ?? false}
      personOptionsEnabled={optionsView.can}
      items={items.items}
      departments={departments.items}
      projects={projects.items}
      onNotEditable={record.reload}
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

interface RequestFormProps {
  readonly client: PurchaseRequestsClient;
  readonly editing: boolean;
  readonly initial: RequestFormValues;
  readonly request: PurchaseRequest | undefined;
  readonly requesterSelected: { readonly userId: string; readonly name: string } | null;
  readonly sourceText: string;
  readonly sourceNoShortage: boolean;
  readonly personOptionsEnabled: boolean;
  readonly items: readonly Item[] | undefined;
  readonly departments: readonly { id: string; name: string }[] | undefined;
  readonly projects: readonly DictEntry[] | undefined;
  readonly onNotEditable: () => void;
}

function RequestForm({
  client,
  editing,
  initial,
  request,
  requesterSelected,
  sourceText,
  sourceNoShortage,
  personOptionsEnabled,
  items,
  departments,
  projects,
  onNotEditable,
}: RequestFormProps): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<RequestFormValues>(initial);
  const [requiredDateTouched, setRequiredDateTouched] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validateRequestForm(current, t),
    setErrors,
    skipComboboxBlur: true,
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { focusErrors } = useValidationFocus(formId);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  // 和订单、出入库表单同一套离开守卫：保存成功后先清未保存状态、放行离开，再导航。
  const leave = usePageLeave(touched && !saved, busy);

  const set = <K extends keyof RequestFormValues>(
    key: K,
    value: RequestFormValues[K],
  ): void => {
    setTouched(true);
    if (key === 'requiredDate') setRequiredDateTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => (old[key] === undefined ? old : { ...old, [key]: undefined }));
  };
  const setLine = (key: string, patch: Partial<LineDraft>): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    }));
    setErrors((old) => {
      const next: Record<string, string | undefined> = { ...old };
      let changed = false;
      for (const field of Object.keys(patch)) {
        const errorKey =
          field === 'itemId' ? `item-${key}`
            : field === 'qty' ? `qty-${key}`
              : field === 'expectedPrice' ? `expectedPrice-${key}`
                : undefined;
        if (errorKey !== undefined && next[errorKey] !== undefined) {
          delete next[errorKey];
          changed = true;
        }
      }
      return changed ? next : old;
    });
  };
  const addLine = (): void => {
    setTouched(true);
    setValues((old) => ({ ...old, lines: [...old.lines, newLine()] }));
    setErrors((old) => old.lines === undefined ? old : { ...old, lines: undefined });
  };
  const removeLine = (key: string): void => {
    setTouched(true);
    setValues((old) => ({ ...old, lines: old.lines.filter((line) => line.key !== key) }));
    setErrors((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([errorKey]) =>
          ![`item-${key}`, `qty-${key}`, `expectedPrice-${key}`].includes(errorKey),
        ),
      ),
    );
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = validateRequestForm(values, t);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      focusErrors(found);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const { header, lines } = requestInputOf(values, { requiredDateTouched });
      const saved = editing && request
        ? await client.update(request.id, header)
        : await client.create(header);
      await client.setLines(saved.id, { lines, replace: true });
      toaster.show({
        type: 'success',
        title: editing
          ? t('purchaseRequests.toasts.saved', { name: saved.docNo })
          : t('purchaseRequests.toasts.created', { name: saved.docNo }),
      });
      setSaved(true);
      // 放行这一次的离开，否则慢请求下「未保存」守卫会把成功后的导航挡住。
      leave.allow();
      await navigate(
        {
          pathname: `/purchase-requests/${encodeURIComponent(saved.id)}`,
          search: location.search,
        },
        { replace: true },
      );
    } catch (next) {
      setError(errorText(next, t));
      const fieldErrors = requestFieldErrors(next, values.lines, t);
      setErrors(fieldErrors);
      focusErrors(fieldErrors);
      if (
        next instanceof ApiClientError &&
        next.reason === 'PURCHASE_REQUEST_NOT_EDITABLE'
      )
        onNotEditable();
    } finally {
      setBusy(false);
    }
  };

  const leavePage = (): void => {
    void navigate(
      {
        pathname: editing && request ? `/purchase-requests/${request.id}` : '/purchase-requests',
        search: location.search,
      },
      { replace: true },
    );
  };

  const itemOpts = itemChoices(items ?? [], t('orderDocs.form.inactiveItem'));
  const deptOpts = departmentChoices(departments);
  const projectOpts = dictChoices(projects);

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={editing ? t('purchaseRequests.editTitle') : t('purchaseRequests.newTitle')}
          description={
            editing
              ? t('purchaseRequests.editDescription', { docNo: request?.docNo ?? '' })
              : t('purchaseRequests.newDescription')
          }
          actions={
            <>
              <Button variant='outline' disabled={busy} onClick={leavePage}>
                <XIcon data-icon='inline-start' aria-hidden='true' />
                {t('actions.cancel')}
              </Button>
              <PendingButton type='submit' form={formId} busy={busy} action='save'>
                {t('purchaseRequests.actions.saveDraft')}
              </PendingButton>
            </>
          }
        />
        <FeedbackForm
          onBlur={onBlur}
          id={formId}
          onSubmit={(event) => void onSubmit(event)}
          values={() => values}
          savedValues={initial}
          className='flex flex-col gap-6'
        >
          {leave.dialog}
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {sourceNoShortage ? (
            <p
              role='status'
              data-testid='source-order-no-shortage'
              className='text-sm text-muted-foreground'
            >
              {t('purchaseRequests.prefill.noShortage')}
            </p>
          ) : null}
          <DetailSection title={t('purchaseRequests.form.header')}>
            {sourceText ? (
              <p className='text-sm text-muted-foreground' data-testid='request-source'>
                {sourceText}
              </p>
            ) : null}
            <FieldGroup className='gap-x-4 sm:grid sm:grid-cols-2'>
              <PageField id={`${formId}-requestDate`} label={t('purchaseRequests.fields.requestDate')} required error={errors.requestDate}>
                <DateField
                  id={`${formId}-requestDate`}
                  invalid={Boolean(errors.requestDate)}
                  disabled={busy}
                  value={values.requestDate}
                  onChange={(next) => set('requestDate', next)}
                />
              </PageField>
              <PageField id={`${formId}-requiredDate`} label={t('purchaseRequests.fields.requiredDate')} error={errors.requiredDate}>
                <DateField
                  id={`${formId}-requiredDate`}
                  invalid={Boolean(errors.requiredDate)}
                  disabled={busy}
                  value={values.requiredDate}
                  onChange={(next) => set('requiredDate', next)}
                />
              </PageField>
              <SelectField
                id={`${formId}-departmentId`}
                label={t('purchaseRequests.fields.department')}
                required
                error={errors.departmentId}
                value={values.departmentId}
                onChange={(value) => set('departmentId', value)}
                options={deptOpts}
                placeholder={t('purchaseRequests.form.choose')}
                disabled={busy}
              />
              <PersonSelectField
                id={`${formId}-requesterUserId`}
                label={t('purchaseRequests.fields.requester')}
                required
                error={errors.requesterUserId}
                value={values.requesterUserId}
                onChange={(value) => set('requesterUserId', value)}
                selected={requesterSelected}
                enabled={personOptionsEnabled}
                disabled={busy}
              />
              <SelectField
                id={`${formId}-projectCode`}
                label={t('purchaseRequests.fields.project')}
                error={errors.projectCode}
                value={values.projectCode}
                onChange={(value) => set('projectCode', value)}
                options={projectOpts}
                placeholder={t('purchaseRequests.form.choose')}
                disabled={busy}
              />
              <PageField id={`${formId}-customText1`} label={t('purchaseRequests.fields.customText1')}>
                <Input
                  id={`${formId}-customText1`}
                  autoComplete='off'
                  disabled={busy}
                  value={values.customText1}
                  onChange={(event) => set('customText1', event.target.value)}
                />
              </PageField>
              <PageField id={`${formId}-customText2`} label={t('purchaseRequests.fields.customText2')}>
                <Input
                  id={`${formId}-customText2`}
                  autoComplete='off'
                  disabled={busy}
                  value={values.customText2}
                  onChange={(event) => set('customText2', event.target.value)}
                />
              </PageField>
              <PageField id={`${formId}-description`} label={t('purchaseRequests.fields.description')} className='sm:col-span-2'>
                <Textarea
                  id={`${formId}-description`}
                  placeholder={t('purchaseRequests.form.descriptionPlaceholder')}
                  disabled={busy}
                  value={values.description}
                  onChange={(event) => set('description', event.target.value)}
                />
              </PageField>
            </FieldGroup>
          </DetailSection>
          <DetailSection title={t('purchaseRequests.fields.lines')}>
            {errors.lines ? (
              <p id={`${formId}-lines-error`} tabIndex={-1} role='alert' className='text-sm text-destructive'>
                {errors.lines}
              </p>
            ) : null}
            <LinesTable
              columns={[
                {
                  id: 'index',
                  header: '#',
                  cell: ({ row }) => (
                    <span className='text-muted-foreground tabular-nums'>
                      {row.index + 1}
                    </span>
                  ),
                },
                {
                  id: 'item',
                  header: t('purchaseRequests.fields.item'),
                  cell: ({ row }) => {
                    const line = row.original;
                    const label = t('purchaseRequests.fields.itemLine', { n: row.index + 1 });
                    return (
                      <CellField
                        invalid={Boolean(errors[`item-${line.key}`])}
                        error={errors[`item-${line.key}`]}
                        controlId={`${formId}-item-${line.key}`}
                      >
                        <Select
                          items={itemOpts}
                          value={line.itemId || null}
                          onValueChange={(value) => setLine(line.key, { itemId: value ?? '' })}
                          disabled={busy}
                        >
                          <SelectTrigger
                            id={`${formId}-item-${line.key}`}
                            aria-label={label}
                          >
                            <SelectValue placeholder={t('purchaseRequests.form.choose')} />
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
                  header: t('purchaseRequests.fields.qty'),
                  cell: ({ row }) => {
                    const line = row.original;
                    const label = t('purchaseRequests.fields.qtyLine', { n: row.index + 1 });
                    return (
                      <CellField invalid={Boolean(errors[`qty-${line.key}`])} error={errors[`qty-${line.key}`]}>
                        <NumberField
                          id={`${formId}-qty-${line.key}`}
                          label={label}
                          value={line.qty}
                          onChange={(value) => setLine(line.key, { qty: value })}
                          min={0}
                          step={1}
                          precision={4}
                          unit={(items ?? []).find((item) => item.id === line.itemId)?.unitCode
                            ? unitName(dictionaries.data, (items ?? []).find((item) => item.id === line.itemId)!.unitCode)
                            : undefined}
                          disabled={busy}
                        />
                      </CellField>
                    );
                  },
                },
                {
                  id: 'expectedPrice',
                  header: t('purchaseRequests.fields.expectedPrice'),
                  cell: ({ row }) => {
                    const line = row.original;
                    const label = t('purchaseRequests.fields.expectedPriceLine', { n: row.index + 1 });
                    return (
                      <CellField invalid={Boolean(errors[`expectedPrice-${line.key}`])} error={errors[`expectedPrice-${line.key}`]}>
                        <NumberField
                          id={`${formId}-expectedPrice-${line.key}`}
                          label={label}
                          value={line.expectedPrice}
                          onChange={(value) => setLine(line.key, { expectedPrice: value })}
                          min={0}
                          step={1}
                          precision={2}
                          unit='¥'
                          disabled={busy}
                        />
                      </CellField>
                    );
                  },
                },
                {
                  id: 'expectedAmount',
                  header: t('purchaseRequests.fields.expectedAmount'),
                  meta: { card: 'keep' as const },
                  // 预计金额由服务端算；表单不推断，没保存的行没有这个值。
                  cell: () => <Dash />,
                },
                {
                  id: 'remove',
                  header: <span className='sr-only'>{t('erp.fields.actions')}</span>,
                  cell: ({ row }) => (
                    <Button
                      type='button'
                      variant='ghost'
                      size='sm'
                      disabled={busy}
                      onClick={() => removeLine(row.original.key)}
                    >
                      {t('purchaseRequests.actions.removeLine')}
                    </Button>
                  ),
                },
              ] as ColumnDef<LineDraft>[]}
              rows={values.lines}
              getRowId={(line) => line.key}
              emptyMessage={t('purchaseRequests.form.linesEmpty')}
            />
            <Button type='button' variant='outline' disabled={busy} onClick={addLine}>
              {t('purchaseRequests.actions.addLine')}
            </Button>
          </DetailSection>
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel
              files={request?.files ?? []}
              ids={values.fileIds}
              disabled={busy}
              onChange={(ids) => set('fileIds', [...ids])}
            />
            {errors.fileIds ? (
              <p id={`${formId}-fileIds-error`} tabIndex={-1} role='alert' className='text-sm text-destructive'>
                {errors.fileIds}
              </p>
            ) : null}
          </DetailSection>
        </FeedbackForm>
      </PageContainer>
    </RouteChildPage>
  );
}
