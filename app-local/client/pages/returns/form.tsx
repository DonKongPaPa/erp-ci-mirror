import {
  ApiClientError,
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate, useParams, useResolvedPath } from 'react-router';

import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { DetailSection } from '#components/erp/detail';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { useValidationFocus } from '#components/erp/use-validation-focus';
import { LinesTable } from '#components/erp/document';
import { errorText } from '#components/erp/messages';
import { PersonSelectField } from '#components/erp/page-fields';
import { FeedbackForm } from '#components/feedback-form';
import { NumberField } from '#components/erp/number-field';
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
import { useReferencePage, type WarehouseOption } from '../orders/reference.js';
import { ReturnsClient, type OrderSourceOption, type ReturnDoc } from './client.js';
import { CellField, Dash, PageField, SelectField } from './fields.js';
import {
  createInputOf,
  emptyReturnForm,
  errorHint,
  isNotDraft,
  returnFormOf,
  returnInputOf,
  validateReturnForm,
  type LineDraft,
  type ReturnFormValues,
} from './model.js';
import { RETURN_LIST_KEYS, returnResource, type ReturnKindDef } from './page-id.js';
import { useReturnDoc } from './record.js';
import { linesFromSourceOption } from './picked-lines.js';
import { SourcePickerDialog, type PickedSource } from './SourcePickerDialog.js';

/** 新建与编辑退货单：先选来源（出入库单或订单），带出仓库与批次，只填退货数量。 */
export default function ReturnFormPage({
  def,
  editing,
}: {
  readonly def: ReturnKindDef;
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const params = useParams();
  const location = useLocation();
  const id = editing ? (params.returnId ?? '') : '';
  const client = useMemo(() => new ReturnsClient(api, def), [api, def]);
  const resource = returnResource(def);
  const view = useCan({ resource, action: 'view' });
  const postView = useCan({ resource, action: 'postView' });
  const create = useCan({ resource, action: 'create' });
  const update = useCan({ resource, action: 'update' });
  const optionsView = useCan({ resource: { type: 'composite', id: 'bizOptions' }, action: 'view' });
  const warehouseView = useCan({ resource: { type: 'composite', id: 'inventory' }, action: 'warehouseView' });
  const allowed = editing ? update.can : create.can;
  const record = useReturnDoc(client, id, editing && (view.can || postView.can));
  // R-021 条目 11：详情页「退货」按钮带 `?sourceType=order&sourceId=<订单 id>` 进来。
  // 从订单发起退货是既有形状（R-020）：读原单，把已收 / 已发数量当快照带出明细行。
  // 没有参数或不是订单来源时，保持原新建页行为（从来源选择器挑）。
  const search = new URLSearchParams(location.search);
  const prefillSourceType = editing ? null : search.get('sourceType');
  const prefillSourceId = editing ? '' : (search.get('sourceId') ?? '');
  const orderPrefill = prefillSourceType === 'order' && prefillSourceId !== '';
  // 仓库只在选来源后填明细行时才用得到；新建时不放在首屏的关键路径上。
  // 订单预填直接带出明细行、不经过来源选择器，所以也要启用取数；形状与订单、出库页一致，只取在用仓库。
  const [needWarehouses, setNeedWarehouses] = useState(false);
  const warehouses = useReferencePage<WarehouseOption>(
    'warehouses?status=active',
    warehouseView.can && (editing || needWarehouses || orderPrefill),
  );
  const doc = record.data;
  const [pickerOpen, setPickerOpen] = useState(false);
  const openPicker = (): void => { setNeedWarehouses(true); setPickerOpen(true); };

  // 订单预填与来源弹窗共用服务端的订单来源选项：数量口径（扣草稿后的尚可退）与服务端校验一致。
  const [prefillState, setPrefillState] = useState<{ readonly id: string; readonly option?: OrderSourceOption }>();
  const canPrefill = orderPrefill && view.can;
  useEffect(() => {
    if (!canPrefill) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const page = await client.orderOptions({
          orderId: prefillSourceId,
          pageSize: 1,
        });
        if (!controller.signal.aborted) {
          setPrefillState({ id: prefillSourceId, option: page.items[0] });
        }
      } catch {
        if (!controller.signal.aborted) setPrefillState({ id: prefillSourceId });
      }
    })();
    return () => controller.abort();
  }, [canPrefill, client, prefillSourceId]);
  const prefillDone = prefillState?.id === prefillSourceId;
  const prefillOption = prefillDone ? prefillState?.option : undefined;
  const pending = editing
    ? update.isPending || view.isPending || postView.isPending
    : create.isPending ||
      (orderPrefill && (view.isPending || (canPrefill && !prefillDone)));

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  const listLevel = {
    label: t(`navigation.${def.kind === 'purchase' ? 'purchaseReturns' : 'salesReturns'}`),
    to: { pathname: owner, search: useAncestorSearch(owner, RETURN_LIST_KEYS) },
  };
  const title = editing ? t('returns.editTitle') : t('returns.newTitle');
  const description = editing
    ? t('returns.editDescription', { docNo: doc?.docNo ?? '' })
    : t('returns.newDescription');
  usePageBreadcrumb(
    editing
      ? [listLevel, { label: doc?.docNo ?? t('returns.detailTitle') }, { label: title }]
      : [listLevel, { label: title }],
  );

  if (pending)
    return <FormShell title={title} description={description}>{t('status.loading')}</FormShell>;
  if (!allowed)
    return <FormShell title={title} description={description}>{t('erp.form.noWrite')}</FormShell>;
  if (editing && doc === undefined)
    return (
      <FormShell title={title} description={description}>
        {!view.can && !postView.can ? (
          <p role='alert'>{t('erp.errors.denied')}</p>
        ) : record.error !== undefined ? (
          <Alert variant='destructive'><AlertDescription>{errorText(record.error, t)}</AlertDescription></Alert>
        ) : (
          t('status.loading')
        )}
      </FormShell>
    );
  if (editing && doc?.status !== 'draft')
    return (
      <FormShell title={title} description={description}>
        <Alert><AlertDescription>{t('returns.form.notEditable')}</AlertDescription></Alert>
      </FormShell>
    );

  return (
    <ReturnForm
      key={doc?.updatedAt ?? prefillOption?.updatedAt}
      client={client}
      def={def}
      editing={editing}
      record={doc}
      personOptionsEnabled={optionsView.can}
      initial={
        doc
          ? returnFormOf(doc)
          : prefillOption
            ? {
                ...emptyReturnForm(),
                sourceType: 'order',
                sourceId: prefillOption.id,
                sourceLabel: prefillOption.orderNo,
                lines: linesFromSourceOption(prefillOption),
              }
            : emptyReturnForm()
      }
      warehouses={warehouses.items ?? []}
      pickerOpen={pickerOpen}
      setPickerOpen={setPickerOpen}
      openPicker={openPicker}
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

/**
 * 明细格子里的控件（选仓库、填数量、写备注）定义在模块这一层、身份不变，
 * 最新的值与回调从上下文里取。写在渲染函数里的格子每次表单重渲染都会换一个组件，
 * 控件被重装：输入框丢焦点，下拉第一次点击也会落空（订单预填一进来就是明细行）。
 */
interface ReturnLinesContextValue {
  readonly formId: string;
  readonly errors: FieldErrors;
  readonly busy: boolean;
  readonly editing: boolean;
  readonly warehouseOpts: readonly {
    readonly value: string;
    readonly label: string;
    readonly disabled?: boolean;
  }[];
  readonly setLine: (key: string, patch: Partial<LineDraft>) => void;
  readonly removeLine: (key: string) => void;
}

const ReturnLinesContext = createContext<ReturnLinesContextValue | null>(null);

function useReturnLines(): ReturnLinesContextValue {
  const value = useContext(ReturnLinesContext);
  if (value === null)
    throw new Error('Return line cells must be rendered inside ReturnLinesContext.');
  return value;
}

function IndexLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  return <span className='text-muted-foreground tabular-nums'>{row.index + 1}</span>;
}

function ItemLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  return <span className='font-medium'>{row.original.itemLabel}</span>;
}

function WarehouseLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  const { t } = useTranslation();
  const { formId, errors, busy, editing, warehouseOpts, setLine } = useReturnLines();
  const line = row.original;
  const error = errors[`warehouse-${line.key}`];
  return (
    <CellField invalid={Boolean(error)} error={error}>
      <SelectField
        id={`${formId}-warehouse-${line.key}`}
        label={t('returns.fields.warehouseLine', { n: row.index + 1 })}
        value={line.warehouseId}
        onChange={(value) => setLine(line.key, { warehouseId: value })}
        options={warehouseOpts}
        placeholder={t('returns.form.choose')}
        disabled={busy || editing}
      />
    </CellField>
  );
}

function BatchNoLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  return <>{row.original.batchNo || <Dash />}</>;
}

function SourceQtyLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  return <span className='tabular-nums'>{row.original.qty}</span>;
}

function RemainQtyLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  return <span className='tabular-nums'>{row.original.remainQty}</span>;
}

function ReturnQtyLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  const { t } = useTranslation();
  const { formId, errors, busy, setLine } = useReturnLines();
  const line = row.original;
  const error = errors[`return-${line.key}`];
  return (
    <CellField invalid={Boolean(error)} error={error}>
      <NumberField
        id={`${formId}-return-${line.key}`}
        label={t('returns.fields.returnQtyLine', { n: row.index + 1 })}
        value={line.returnQty}
        onChange={(value) => setLine(line.key, { returnQty: value })}
        min={0}
        step={1}
        unit={line.unitCode || undefined}
        disabled={busy}
      />
    </CellField>
  );
}

function NoteLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  const { t } = useTranslation();
  const { formId, errors, busy, setLine } = useReturnLines();
  const line = row.original;
  const error = errors[`note-${line.key}`];
  return (
    <CellField invalid={Boolean(error)} error={error}>
      <Input
        id={`${formId}-note-${line.key}`}
        aria-label={t('returns.fields.noteLine', { n: row.index + 1 })}
        value={line.note}
        disabled={busy}
        onChange={(event) => setLine(line.key, { note: event.target.value })}
      />
    </CellField>
  );
}

function RemoveLineCell({ row }: CellContext<LineDraft, unknown>): ReactElement {
  const { t } = useTranslation();
  const { busy, editing, removeLine } = useReturnLines();
  return (
    <Button type='button' variant='ghost' size='sm' disabled={busy || editing} onClick={() => removeLine(row.original.key)}>
      {t('returns.actions.removeLine')}
    </Button>
  );
}

function RemoveLineHeader(): ReactElement {
  const { t } = useTranslation();
  return <span className='sr-only'>{t('erp.fields.actions')}</span>;
}

interface ReturnFormProps {
  readonly client: ReturnsClient;
  readonly def: ReturnKindDef;
  readonly editing: boolean;
  readonly record: ReturnDoc | undefined;
  readonly initial: ReturnFormValues;
  readonly warehouses: readonly WarehouseOption[];
  readonly personOptionsEnabled: boolean;
  readonly pickerOpen: boolean;
  readonly setPickerOpen: (open: boolean) => void;
  readonly openPicker: () => void;
  readonly onNotEditable: () => void;
}

function ReturnForm({
  client,
  def,
  editing,
  record,
  personOptionsEnabled,
  initial,
  warehouses,
  pickerOpen,
  setPickerOpen,
  openPicker,
  onNotEditable,
}: ReturnFormProps): ReactElement {
  const { t } = useTranslation();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<ReturnFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validateReturnForm(current, t, def.kind),
    setErrors,
    skipComboboxBlur: true,
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { focusErrors } = useValidationFocus(formId);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const leave = usePageLeave(touched && !saved, busy);

  const set = <K extends keyof ReturnFormValues>(key: K, value: ReturnFormValues[K]): void => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => (old[key] === undefined ? old : { ...old, [key]: undefined }));
    setError(undefined);
  };
  const setLine = useCallback((key: string, patch: Partial<LineDraft>): void => {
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
          field === 'warehouseId' ? `warehouse-${key}`
            : field === 'returnQty' ? `return-${key}`
              : field === 'note' ? `note-${key}`
                : field === 'sourceLineId' ? `source-${key}`
                  : undefined;
        if (errorKey !== undefined && next[errorKey] !== undefined) {
          delete next[errorKey];
          changed = true;
        }
      }
      return changed ? next : old;
    });
    setError(undefined);
  }, []);
  const removeLine = useCallback((key: string): void => {
    setTouched(true);
    setValues((old) => ({ ...old, lines: old.lines.filter((line) => line.key !== key) }));
    setErrors((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([errorKey]) => !errorKey.endsWith(`-${key}`)),
      ),
    );
    setError(undefined);
  }, []);

  const onPick = (picked: PickedSource): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      sourceType: picked.sourceType,
      sourceId: picked.sourceId,
      sourceLabel: picked.sourceLabel,
      lines: [...old.lines, ...picked.lines],
    }));
    setErrors({});
    setError(undefined);
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = validateReturnForm(values, t, def.kind);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      focusErrors(found);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const saved = editing && record
        ? await (async () => {
            const { sourceType: _type, sourceId: _id, ...rest } = returnInputOf(values);
            return await client.update(record.id, rest);
          })()
        : await client.create(createInputOf(values));
      toaster.show({
        type: 'success',
        title: editing
          ? t('returns.toasts.saved', { docNo: saved.docNo })
          : t('returns.toasts.created', { docNo: saved.docNo }),
      });
      setSaved(true);
      leave.allow();
      await navigate(
        {
          pathname: `${def.basePath}/${encodeURIComponent(saved.id)}`,
          search: location.search,
        },
        { replace: true },
      );
    } catch (cause) {
      setError(errorHint(cause, t));
      const fieldErrors = cause instanceof ApiClientError && cause.reason === 'RETURN_NOT_DRAFT'
        ? { lines: errorHint(cause, t) }
        : {};
      setErrors(fieldErrors);
      focusErrors(fieldErrors);
      if (isNotDraft(cause)) onNotEditable();
    } finally {
      setBusy(false);
    }
  };

  const leavePage = (): void => {
    void navigate(
      {
        pathname: editing && record ? `${def.basePath}/${record.id}` : def.basePath,
        search: location.search,
      },
      { replace: true },
    );
  };

  const warehouseOpts = useMemo(
    () =>
      warehouses.map((one) => ({
        value: one.id,
        label: one.name,
        disabled: one.status !== 'active',
      })),
    [warehouses],
  );

  const columns = useMemo<ColumnDef<LineDraft>[]>(
    () => [
      { id: 'index', header: '#', cell: IndexLineCell },
      { id: 'item', header: t('returns.fields.item'), cell: ItemLineCell },
      { id: 'warehouse', header: t('returns.fields.warehouse'), cell: WarehouseLineCell },
      { id: 'batchNo', header: t('returns.fields.batchNo'), cell: BatchNoLineCell, meta: { card: 'keep' as const } },
      // 手机卡片上这两列是带列名的字段（与桌面表头一致），不要被默认卡片当成无列名的关键数。
      {
        id: 'qty',
        header: t('returns.fields.qty'),
        cell: SourceQtyLineCell,
        meta: { card: 'keep' as const },
      },
      {
        id: 'remainQty',
        header: t('returns.fields.remainQty'),
        cell: RemainQtyLineCell,
        meta: { card: 'keep' as const },
      },
      { id: 'returnQty', header: t('returns.fields.returnQty'), cell: ReturnQtyLineCell },
      { id: 'note', header: t('returns.fields.note'), cell: NoteLineCell, meta: { card: 'keep' as const } },
      { id: 'remove', header: RemoveLineHeader, cell: RemoveLineCell },
    ],
    [t],
  );

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={editing ? t('returns.editTitle') : t('returns.newTitle')}
          description={editing ? t('returns.editDescription', { docNo: record?.docNo ?? '' }) : t('returns.newDescription')}
          actions={
            <>
              <Button variant='outline' disabled={busy} onClick={leavePage}>{t('actions.cancel')}</Button>
              <PendingButton type='submit' form={formId} busy={busy} action='save'>{t('returns.actions.save')}</PendingButton>
            </>
          }
        />
        <FeedbackForm
          onBlur={onBlur}
          id={formId}
          onSubmit={(event) => void onSubmit(event)}
          values={() => values}
          savedValues={initial}
          className='flex w-full max-w-3xl flex-col gap-6'
        >
          {leave.dialog}
          {error ? <Alert variant='destructive'><AlertDescription>{error}</AlertDescription></Alert> : null}
          <DetailSection title={t('returns.form.header')}>
            <FieldGroup className='grid gap-4 sm:grid-cols-2'>
              <PageField id={`${formId}-sourceId`} label={t('returns.fields.source')} required error={errors.sourceId}>
                <div id={`${formId}-sourceId`} tabIndex={-1} className='flex items-center gap-2'>
                  <span className='min-w-0 truncate text-sm'>{values.sourceLabel || t('returns.form.sourceEmpty')}</span>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    disabled={busy || editing}
                    onClick={openPicker}
                  >
                    {t('returns.actions.pickSource')}
                  </Button>
                </div>
              </PageField>
              <PersonSelectField
                id={`${formId}-handler`}
                label={t('returns.fields.handler')}
                value={values.handlerUserId}
                onChange={(value) => set('handlerUserId', value)}
                selected={
                  record?.handler === null || record?.handler === undefined
                    ? null
                    : { userId: record.handler.userId, name: record.handler.name }
                }
                enabled={personOptionsEnabled}
                disabled={busy}
              />
              <PageField id={`${formId}-remark`} label={t('returns.fields.remark')} className='sm:col-span-2'>
                <Textarea
                  id={`${formId}-remark`}
                  autoComplete='off'
                  disabled={busy}
                  value={values.remark}
                  onChange={(event) => set('remark', event.target.value)}
                />
              </PageField>
            </FieldGroup>
          </DetailSection>
          <DetailSection title={t('returns.fields.lines')}>
            {errors.lines ? <p id={`${formId}-lines-error`} tabIndex={-1} role='alert' className='text-sm text-destructive'>{errors.lines}</p> : null}
            <ReturnLinesContext.Provider
              value={{ formId, errors, busy, editing, warehouseOpts, setLine, removeLine }}
            >
              <LinesTable
                columns={columns}
                rows={values.lines}
                getRowId={(line) => line.key}
                emptyMessage={t('returns.form.linesEmpty')}
              />
            </ReturnLinesContext.Provider>
          </DetailSection>
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel
              files={record?.files ?? []}
              ids={values.fileIds}
              disabled={busy}
              onChange={(ids) => set('fileIds', [...ids])}
            />
          </DetailSection>
        </FeedbackForm>
      </PageContainer>
      <SourcePickerDialog
        def={def}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onPick={onPick}
      />
    </RouteChildPage>
  );
}
