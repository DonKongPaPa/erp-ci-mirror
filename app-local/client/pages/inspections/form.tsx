import {
  ApiClientError,
  createUuid,
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { XIcon } from 'lucide-react';
import {
  useCallback,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

import { useLocation, useNavigate, useParams, useResolvedPath } from 'react-router';

import { ConfirmDialog } from '#components/erp/confirm';
import { DateField } from '#components/erp/date-field';
import { NumberField } from '#components/erp/number-field';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { FeedbackForm } from '#components/feedback-form';
import { LinesTable } from '#components/erp/document';
import { DetailSection } from '#components/erp/detail';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { useValidationFocus } from '#components/erp/use-validation-focus';
import { errorText } from '#components/erp/messages';
import { PersonSelectField } from '#components/erp/page-fields';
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
import { ItemSearchSelect } from '#components/erp/item-search-select';
import { useOptionPage } from '#components/erp/options';
import { archiveSelectLabels } from '#components/erp/select-labels';
import { useListData } from '#hooks/use-list-data';

import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { useAncestorSearch } from '../../routing/route-context.js';
import type { Choice } from '../orders/reference.js';
import {
  InspectionsClient,
  type InspectionOrder,
  type InspectionScene,
  type OrderOption,
} from './client.js';
import {
  CellField,
  Dash,
  PageField,
  SelectField,
} from './fields.js';
import {
  createInputOf,
  derivedOf,
  emptyInspectionForm,
  INSPECTION_SCENES,
  inspectionFieldErrors,
  inspectionFormFromOrder,
  inspectionFormOf,
  lineFromOrder,
  qualifiedQtyError,
  SOURCE_SCENES,
  validateInspectionForm,
  type InspectionFormValues,
  type LineDraft,
} from './model.js';
import {
  INSPECTIONS_LIST_KEYS,
  INSPECTIONS_RESOURCE,
} from './page-id.js';
import { InspectionOrderPickerDialog } from './order-picker.js';
import {
  InspectionSourcePickerDialog,
  type SourcePick,
  type SourcePickKind,
} from './source-picker.js';
import { useInspection } from './record.js';

/** 焦点必须看得见：这一组页面统一用可读的轮廓，不依赖外壳的浅色阴影。 */
const focusRing = [
  '[&_button:focus-visible]:outline-2',
  '[&_button:focus-visible]:outline-offset-2',
  '[&_button:focus-visible]:outline-ring',
  '[&_input:focus-visible]:outline-2',
  '[&_input:focus-visible]:outline-offset-2',
  '[&_input:focus-visible]:outline-ring',
  '[&_[role=combobox]:focus-visible]:outline-2',
  '[&_[role=combobox]:focus-visible]:outline-offset-2',
  '[&_[role=combobox]:focus-visible]:outline-ring',
].join(' ');

/**
 * 新建与编辑检验单（`/inspections/new`、`/inspections/:id/edit`）。
 * 从采购订单选行，填收货、检验、合格与抽检数量；采购数量与三个算列只读回显，
 * 提交体只带原始输入。只有 `pending` 能改，动作权限按资源判定。
 */
export default function InspectionFormPage({
  editing,
}: {
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const params = useParams();
  const location = useLocation();
  const id = editing ? (params.inspectionId ?? '') : '';
  const client = useMemo(() => new InspectionsClient(api), [api]);
  const view = useCan({ resource: INSPECTIONS_RESOURCE, action: 'view' });
  const create = useCan({ resource: INSPECTIONS_RESOURCE, action: 'create' });
  const update = useCan({ resource: INSPECTIONS_RESOURCE, action: 'update' });
  const optionsView = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const allowed = editing ? update.can : create.can;
  const record = useInspection(id, editing && view.can);
  const inspection = record.data;
  // R-021 条目 11：详情页「检验」按钮带 `?purchaseOrderId=` 进来。
  // 没有参数或不持检验订单读时什么都不取，保持原新建页行为。
  const prefillOrderId = editing
    ? ''
    : (new URLSearchParams(location.search).get('purchaseOrderId') ?? '');
  // R-117：?scene=free / ?scene=oqc 预选场景；非法值回落 IQC，与后端白名单同口径。
  const sceneParam = editing ? '' : (new URLSearchParams(location.search).get('scene') ?? '');
  const prefillScene: InspectionScene = INSPECTION_SCENES.find(
    (scene) => scene === sceneParam,
  ) ?? 'iqc';
  const prefillOrder = useListData<{
    items: readonly OrderOption[];
    total: number;
  }>(
    prefillOrderId === ''
      ? ''
      : `inspections/order-options?purchaseOrderId=${encodeURIComponent(prefillOrderId)}&pageSize=1`,
    { active: prefillOrderId !== '' && view.can, keepPreviousData: false },
  );
  const prefillOrderOption = prefillOrder.data?.items[0];
  const pending = editing
    ? update.isPending || view.isPending
    : create.isPending ||
      (prefillOrderId !== '' && (view.isPending || prefillOrder.loading));

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  const listLevel = {
    label: t('navigation.inspections'),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, INSPECTIONS_LIST_KEYS),
    },
  };
  const title = editing
    ? t('inspections.editTitle')
    : t('inspections.newTitle');
  usePageBreadcrumb(
    editing
      ? [listLevel, { label: inspection?.docNo ?? t('inspections.detailTitle') }, { label: title }]
      : [
          listLevel,
          ...(prefillScene === 'iqc'
            ? []
            : [{ label: t(`inspections.scene.${prefillScene}`) }]),
          { label: title },
        ],
  );

  if (pending)
    return (
      <FormShell title={title}>
        <p role='status' className='text-sm text-muted-foreground'>
          {t('status.loading')}
        </p>
      </FormShell>
    );
  if (!allowed)
    return (
      <FormShell title={title}>
        <p role='status' className='text-sm text-muted-foreground'>
          {t('erp.form.noWrite')}
        </p>
      </FormShell>
    );
  if (editing && inspection === undefined)
    return (
      <FormShell title={title}>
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
  if (inspection && inspection.status !== 'pending')
    return (
      <FormShell title={title}>
        <Alert>
          <AlertDescription>{t('inspections.form.notEditable')}</AlertDescription>
        </Alert>
      </FormShell>
    );
  return (
    <InspectionForm
      key={inspection?.updatedAt ?? prefillOrderOption?.id ?? prefillScene}
      client={client}
      editing={editing}
      initial={
        inspection
          ? inspectionFormOf(inspection)
          : prefillOrderOption
            ? inspectionFormFromOrder(prefillOrderOption)
            : emptyInspectionForm(prefillScene)
      }
      inspection={inspection}
      personOptionsEnabled={optionsView.can}
      onNotEditable={record.reload}
    />
  );
}

function FormShell({
  title,
  children,
}: {
  readonly title: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader title={title} />
        {children}
      </PageContainer>
    </RouteChildPage>
  );
}

interface InspectionFormProps {
  readonly client: InspectionsClient;
  readonly editing: boolean;
  readonly initial: InspectionFormValues;
  readonly inspection: InspectionOrder | undefined;
  readonly personOptionsEnabled: boolean;
  readonly onNotEditable: () => void;
}

function InspectionForm({
  client,
  editing,
  initial,
  inspection,
  personOptionsEnabled,
  onNotEditable,
}: InspectionFormProps): ReactElement {
  const { t } = useTranslation();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const formId = useId();
  const [values, setValues] = useState<InspectionFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 失焦即校验：与对话框表单共用一份逻辑；提交仍走 onSubmit 的全量校验。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) => validateInspectionForm(current, t),
    setErrors,
    skipComboboxBlur: true,
  });

  // R-117：非 IQC 场景没有采购单带出明细，用户自己选物料加行。
  const itemOptions = useOptionPage<{
    readonly id: string; readonly code: string; readonly name: string; readonly unit: string;
  }>('items/options', values.scene !== 'iqc' && !editing);
  const [newItemId, setNewItemId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { focusErrors } = useValidationFocus(formId);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [picking, setPicking] = useState(false);
  const [sourcePicking, setSourcePicking] = useState(false);
  const [sourceKind, setSourceKind] = useState<SourcePickKind | ''>(
    editing && inspection?.stockDoc
      ? 'production_receipt'
      : editing && inspection?.workOrder
        ? 'work_order'
        : '',
  );
  const [confirmLeave, setConfirmLeave] = useState(false);
  const leave = usePageLeave(touched && !saved, busy);
  const doLeave = (): void => {
    leave.allow();
    leavePage();
  };

  const set = <K extends keyof InspectionFormValues>(
    key: K,
    value: InspectionFormValues[K],
  ): void => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => (old[key] === undefined ? old : { ...old, [key]: undefined }));
  };
  const setLine = useCallback((key: string, patch: Partial<LineDraft>): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    }));
    // 改动后收回这一行过期的提示；合格数/检验数的交叉校验由渲染时的即时提示接上。
    setErrors((old) => {
      const next = { ...old };
      for (const field of Object.keys(patch)) delete next[`${field}-${key}`];
      delete next[`inspectionQty-${key}`];
      delete next[`qualifiedQty-${key}`];
      return next;
    });
  }, []);
  const removeLine = useCallback((key: string): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.filter((line) => line.key !== key),
    }));
    setErrors((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([errorKey]) => !errorKey.endsWith(`-${key}`)),
      ),
    );
  }, []);
  const applyOrder = (order: OrderOption): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      purchaseOrderId: order.id,
      purchaseOrderLabel: order.orderNo,
      lines: order.lines
        .filter((line) => line.receivedRemainQty > 0)
        .map((line) => lineFromOrder(order.id, line)),
    }));
    setErrors((old) => ({ ...old, purchaseOrderId: undefined, lines: undefined }));
  };

  // 与采购订单同形：只存 id，单号放进 sourceLabel 回显；详情编辑回显已有单号。
  const applySource = (source: SourcePick): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      sourceId: source.id,
      sourceLabel: source.docNo,
    }));
    setSourceKind(source.kind ?? '');
    setErrors((old) => ({ ...old, sourceId: undefined }));
  };

  const addLine = (): void => {
    const item = itemOptions.items?.find((row) => row.id === newItemId);
    if (item === undefined) return;
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: [...old.lines, {
        key: `manual-${createUuid()}`,
        itemId: item.id,
        itemLabel: `${item.code} ${item.name}`,
        unitCode: item.unit ?? '',
        purchaseQty: '0',
        inspectionTypeCode: 'full',
        receivedQty: '',
        inspectionQty: '',
        qualifiedQty: '',
        samplingQty: '0',
        samplingQualifiedQty: '0',
        lossQty: '0',
        retainedQty: '0',
        note: '',
      }],
    }));
    setErrors((old) => ({ ...old, lines: undefined }));
    setNewItemId('');
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = validateInspectionForm(values, t);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      focusErrors(found);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const input = createInputOf(values);
      const savedRecord = editing && inspection
        ? await client.update(inspection.id, {
          inspectionDate: input.inspectionDate,
          inspectorUserId: input.inspectorUserId,
          remark: input.remark,
          fileIds: input.fileIds,
          lines: input.lines,
        })
        : await client.create(input);
      toaster.show({
        type: 'success',
        title: editing
          ? t('inspections.toasts.saved', { name: savedRecord.docNo })
          : t('inspections.toasts.created', { name: savedRecord.docNo }),
      });
      setSaved(true);
      leave.allow();
      await navigate(
        {
          pathname: `/inspections/${encodeURIComponent(savedRecord.id)}`,
          search: location.search,
        },
        { replace: true },
      );
    } catch (next) {
      setError(errorText(next, t));
      const fieldErrors = inspectionFieldErrors(next, values.lines, t);
      setErrors(fieldErrors);
      focusErrors(fieldErrors);
      if (
        next instanceof ApiClientError &&
        next.reason === 'IQC_NOT_PENDING'
      )
        onNotEditable();
    } finally {
      setBusy(false);
    }
  };

  const leavePage = (): void => {
    void navigate(
      {
        pathname: editing && inspection ? `/inspections/${inspection.id}` : '/inspections',
        search: location.search,
      },
      { replace: true },
    );
  };

  const sceneChoices: Choice[] = INSPECTION_SCENES.map((code) => ({
    value: code,
    label: t(`inspections.scene.${code}`),
  }));
  const sourceFieldLabel = values.scene === 'ipqc'
    ? t('inspections.fields.workOrder')
    : values.scene === 'fqc'
      ? sourceKind === 'production_receipt' || (editing && inspection?.stockDoc)
        ? t('inspections.fields.stockDoc')
        : sourceKind === 'work_order' || (editing && inspection?.workOrder)
          ? t('inspections.fields.workOrder')
          : t('inspections.fields.source')
      : t('inspections.fields.salesOut');
  const typeChoices: Choice[] = ['full', 'sampling', 'exempt'].map((code) => ({
    value: code,
    label: t(`inspections.inspectionType.${code}`),
  }));

  const columns = useMemo<ColumnDef<LineDraft>[]>(
    () => [
      {
        id: 'index',
        header: '#',
        cell: ({ row }) => (
          <span className='text-muted-foreground tabular-nums'>{row.index + 1}</span>
        ),
      },
      {
        id: 'item',
        header: t('inspections.fields.item'),
        cell: ({ row }) => (
          <span className='wrap-anywhere tabular-nums'>{row.original.itemLabel}</span>
        ),
      },
      {
        id: 'inspectionTypeCode',
        header: t('inspections.fields.inspectionType'),
        cell: ({ row }) => {
          const line = row.original;
          const label = t('inspections.fields.inspectionTypeLine', { n: row.index + 1 });
          return (
            <CellField
              invalid={Boolean(errors[`inspectionTypeCode-${line.key}`])}
              error={errors[`inspectionTypeCode-${line.key}`]}
              controlId={`${formId}-inspectionTypeCode-${line.key}`}
            >
              <Select
                items={typeChoices}
                value={line.inspectionTypeCode || null}
                onValueChange={(value) =>
                  setLine(line.key, { inspectionTypeCode: value ?? 'full' })
                }
                disabled={busy}
              >
                <SelectTrigger
                  id={`${formId}-inspectionTypeCode-${line.key}`}
                  aria-label={label}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {typeChoices.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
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
        id: 'purchaseQty',
        header: t('inspections.fields.purchaseQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => <span className='tabular-nums'>{row.original.purchaseQty || <Dash />}</span>,
      },
      {
        id: 'receivedQty',
        header: t('inspections.fields.receivedQty'),
        cell: ({ row }) => {
          const line = row.original;
          const suffix = `receivedQty-${line.key}`;
          return (
            <CellField invalid={Boolean(errors[suffix])} error={errors[suffix]}>
              <NumberField
                id={`${formId}-receivedQty-${line.key}`}
                label={t('inspections.fields.receivedQtyLine', { n: row.index + 1 })}
                value={line.receivedQty}
                onChange={(value) => setLine(line.key, { receivedQty: value })}
                min={0}
                step={1}
                unit={line.unitCode || undefined}
                disabled={busy}
              />
            </CellField>
          );
        },
      },
      {
        id: 'inspectionQty',
        header: t('inspections.fields.inspectionQty'),
        cell: ({ row }) => {
          const line = row.original;
          const suffix = `inspectionQty-${line.key}`;
          return (
            <CellField invalid={Boolean(errors[suffix])} error={errors[suffix]}>
              <NumberField
                id={`${formId}-inspectionQty-${line.key}`}
                label={t('inspections.fields.inspectionQtyLine', { n: row.index + 1 })}
                value={line.inspectionQty}
                onChange={(value) => setLine(line.key, { inspectionQty: value })}
                min={0}
                step={1}
                unit={line.unitCode || undefined}
                className='min-w-6'
                disabled={busy}
              />
            </CellField>
          );
        },
      },
      {
        id: 'qualifiedQty',
        header: t('inspections.fields.qualifiedQty'),
        cell: ({ row }) => {
          const line = row.original;
          const suffix = `qualifiedQty-${line.key}`;
          const message = errors[suffix] ?? qualifiedQtyError(line, t);
          return (
            <CellField invalid={Boolean(message)} error={message}>
              <NumberField
                id={`${formId}-qualifiedQty-${line.key}`}
                label={t('inspections.fields.qualifiedQtyLine', { n: row.index + 1 })}
                value={line.qualifiedQty}
                onChange={(value) => setLine(line.key, { qualifiedQty: value })}
                min={0}
                step={1}
                unit={line.unitCode || undefined}
                className='min-w-6'
                disabled={busy}
              />
            </CellField>
          );
        },
      },
      {
        id: 'samplingQty',
        header: t('inspections.fields.samplingQty'),
        cell: ({ row }) => {
          const line = row.original;
          const suffix = `samplingQty-${line.key}`;
          return (
            <CellField invalid={Boolean(errors[suffix])} error={errors[suffix]}>
              <NumberField
                id={`${formId}-samplingQty-${line.key}`}
                label={t('inspections.fields.samplingQtyLine', { n: row.index + 1 })}
                value={line.samplingQty}
                onChange={(value) => setLine(line.key, { samplingQty: value })}
                min={0}
                step={1}
                unit={line.unitCode || undefined}
                disabled={busy}
              />
            </CellField>
          );
        },
      },
      {
        id: 'samplingQualifiedQty',
        header: t('inspections.fields.samplingQualifiedQty'),
        cell: ({ row }) => {
          const line = row.original;
          const suffix = `samplingQualifiedQty-${line.key}`;
          return (
            <CellField invalid={Boolean(errors[suffix])} error={errors[suffix]}>
              <NumberField
                id={`${formId}-samplingQualifiedQty-${line.key}`}
                label={t('inspections.fields.samplingQualifiedQtyLine', { n: row.index + 1 })}
                value={line.samplingQualifiedQty}
                onChange={(value) => setLine(line.key, { samplingQualifiedQty: value })}
                min={0}
                step={1}
                unit={line.unitCode || undefined}
                disabled={busy}
              />
            </CellField>
          );
        },
      },
      {
        id: 'lossQty',
        header: t('inspections.fields.lossQty'),
        cell: ({ row }) => {
          const line = row.original;
          const suffix = `lossQty-${line.key}`;
          return (
            <CellField invalid={Boolean(errors[suffix])} error={errors[suffix]}>
              <NumberField
                id={`${formId}-lossQty-${line.key}`}
                label={t('inspections.fields.lossQtyLine', { n: row.index + 1 })}
                value={line.lossQty}
                onChange={(value) => setLine(line.key, { lossQty: value })}
                min={0}
                step={1}
                unit={line.unitCode || undefined}
                disabled={busy}
              />
            </CellField>
          );
        },
      },
      {
        id: 'retainedQty',
        header: t('inspections.fields.retainedQty'),
        cell: ({ row }) => {
          const line = row.original;
          const suffix = `retainedQty-${line.key}`;
          return (
            <CellField invalid={Boolean(errors[suffix])} error={errors[suffix]}>
              <NumberField
                id={`${formId}-retainedQty-${line.key}`}
                label={t('inspections.fields.retainedQtyLine', { n: row.index + 1 })}
                value={line.retainedQty}
                onChange={(value) => setLine(line.key, { retainedQty: value })}
                min={0}
                step={1}
                unit={line.unitCode || undefined}
                disabled={busy}
              />
            </CellField>
          );
        },
      },
      {
        id: 'unqualifiedQty',
        header: t('inspections.fields.unqualifiedQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => (
          <span data-testid={`unqualified-${row.index}`} className='tabular-nums'>
            {derivedOf(row.original).unqualified}
          </span>
        ),
      },
      {
        id: 'releasableQty',
        header: t('inspections.fields.releasableQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => (
          <span data-testid={`releasable-${row.index}`} className='tabular-nums'>
            {derivedOf(row.original).releasable}
          </span>
        ),
      },
      {
        id: 'returnQty',
        header: t('inspections.fields.returnQty'),
        meta: { card: 'keep' as const },
        cell: ({ row }) => (
          <span data-testid={`return-${row.index}`} className='tabular-nums'>
            {derivedOf(row.original).return}
          </span>
        ),
      },
      {
        id: 'note',
        header: t('erp.fields.note'),
        cell: ({ row }) => {
          const line = row.original;
          const suffix = `note-${line.key}`;
          return (
            <CellField invalid={Boolean(errors[suffix])} error={errors[suffix]}>
              <Input
                id={`${formId}-note-${line.key}`}
                aria-label={t('inspections.fields.noteLine', { n: row.index + 1 })}
                disabled={busy}
                value={line.note}
                onChange={(event) => setLine(line.key, { note: event.target.value })}
              />
            </CellField>
          );
        },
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
            {t('inspections.actions.removeLine')}
          </Button>
        ),
      },
    ] as ColumnDef<LineDraft>[],
    [t, busy, errors, formId, setLine, typeChoices, removeLine],
  );

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={editing ? t('inspections.editTitle') : t('inspections.newTitle')}
          description={editing
            ? t('inspections.editDescription', { docNo: inspection?.docNo ?? '' })
            : t('inspections.newDescription')}
          actions={
            <>
              <Button
                variant='outline'
                disabled={busy}
                onClick={() => (touched && !saved ? setConfirmLeave(true) : doLeave())}
              >
                <XIcon data-icon='inline-start' aria-hidden='true' />
                {t('actions.cancel')}
              </Button>
              <PendingButton type='submit' form={formId} busy={busy} action='save'>
                {t('inspections.actions.save')}
              </PendingButton>
            </>
          }
        />
        <div className={`w-full max-w-3xl ${focusRing}`}>
        <FeedbackForm
          onBlur={onBlur}
          id={formId}
          onSubmit={(event) => void onSubmit(event)}
          values={() => values}
          savedValues={initial}
          className='flex flex-col gap-6'
        >
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DetailSection title={t('inspections.form.header')}>
            <FieldGroup className='gap-x-4 sm:grid sm:grid-cols-2'>
              <SelectField
                id={`${formId}-scene`}
                label={t('inspections.fields.scene')}
                value={values.scene}
                onChange={(value) => {
                  set('scene', (value ?? 'iqc') as InspectionScene);
                  setSourceKind('');
                }}
                options={sceneChoices}
                placeholder={t('inspections.form.chooseScene')}
                disabled={busy || editing}
              />
              <PageField id={`${formId}-inspectionDate`} label={t('inspections.fields.inspectionDate')} required error={errors.inspectionDate}>
                <DateField
                  id={`${formId}-inspectionDate`}
                  ariaLabel={t('inspections.fields.inspectionDate')}
                  invalid={Boolean(errors.inspectionDate)}
                  disabled={busy}
                  value={values.inspectionDate}
                  onChange={(next) => set('inspectionDate', next)}
                />
              </PageField>
              {values.scene === 'iqc' ? (
                <PageField id={`${formId}-purchaseOrderId`} label={t('inspections.fields.purchaseOrder')} required error={errors.purchaseOrderId}>
                  <div className='flex items-center gap-2'>
                    <Input
                      id={`${formId}-purchaseOrderId`}
                      readOnly
                      value={values.purchaseOrderLabel}
                      placeholder={t('inspections.form.chooseOrder')}
                    />
                    <Button
                      type='button'
                      variant='outline'
                      disabled={busy}
                      onClick={() => setPicking(true)}
                    >
                      {t('inspections.actions.pickOrder')}
                    </Button>
                  </div>
                </PageField>
              ) : null}
              {SOURCE_SCENES.includes(values.scene) ? (
                <PageField id={`${formId}-sourceId`} label={sourceFieldLabel} required error={errors.sourceId}>
                  <div className='flex items-center gap-2'>
                    <Input
                      id={`${formId}-sourceId`}
                      readOnly
                      value={values.sourceLabel}
                      placeholder={t('inspections.form.chooseSource', { scene: sourceFieldLabel })}
                    />
                    <Button
                      type='button'
                      variant='outline'
                      disabled={busy || editing}
                      onClick={() => setSourcePicking(true)}
                    >
                      {t('inspections.actions.pickSource')}
                    </Button>
                  </div>
                </PageField>
              ) : null}
              {personOptionsEnabled ? (
                <PersonSelectField
                  id={`${formId}-inspectorUserId`}
                  label={t('inspections.fields.inspector')}
                  error={errors.inspectorUserId}
                  value={values.inspectorUserId}
                  onChange={(value) => set('inspectorUserId', value)}
                  selected={inspection?.inspector ?? null}
                  enabled
                  disabled={busy}
                />
              ) : null}
              <PageField id={`${formId}-remark`} label={t('erp.fields.note')} className='sm:col-span-2'>
                <Textarea
                  id={`${formId}-remark`}
                  maxLength={1000}
                  disabled={busy}
                  value={values.remark}
                  onChange={(event) => set('remark', event.target.value)}
                />
              </PageField>
            </FieldGroup>
          </DetailSection>
          <DetailSection title={t('inspections.fields.lines')}>
            {errors.lines ? (
              <p id={`${formId}-lines-error`} tabIndex={-1} role='alert' className='text-sm text-destructive'>{errors.lines}</p>
            ) : null}
            {values.scene === 'iqc' ? (
              <p data-testid='received-qty-hint' className='text-xs text-muted-foreground'>
                {t('inspections.form.receivedQtyHint')}
              </p>
            ) : null}
            {values.scene !== 'iqc' && !editing ? (
              <div className='flex flex-wrap items-end gap-2'>
                <ItemSearchSelect
                  id={`${formId}-newLineItem`}
                  value={newItemId}
                  onChange={setNewItemId}
                  labels={archiveSelectLabels(t, t('inspections.fields.item'))}
                  disabled={busy}
                />
                <Button
                  type='button'
                  variant='outline'
                  disabled={busy || newItemId === ''}
                  onClick={addLine}
                >
                  {t('inspections.actions.addLine')}
                </Button>
              </div>
            ) : null}
            <LinesTable<LineDraft>
              columns={columns}
              rows={values.lines}
              getRowId={(line) => line.key}
              emptyMessage={values.scene === 'iqc'
                ? t('inspections.form.linesEmpty')
                : t('inspections.form.linesEmptyManual')}
            />
          </DetailSection>
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel
              files={inspection?.files ?? []}
              ids={values.fileIds}
              disabled={busy}
              onChange={(ids) => set('fileIds', [...ids])}
            />
          </DetailSection>
        </FeedbackForm>
        </div>
      </PageContainer>
      <InspectionOrderPickerDialog
        open={picking}
        onOpenChange={setPicking}
        onPick={applyOrder}
      />
      {SOURCE_SCENES.includes(values.scene) ? (
        <InspectionSourcePickerDialog
          scene={values.scene as 'ipqc' | 'fqc' | 'oqc'}
          open={sourcePicking}
          onOpenChange={setSourcePicking}
          onPick={applySource}
        />
      ) : null}
      <ConfirmDialog
        open={confirmLeave}
        title={t('inspections.discardTitle', {
          name: inspection?.docNo ?? t('inspections.newTitle'),
        })}
        description={t('inspections.discardDescription')}
        confirmLabel={t('inspections.actions.discard')}
        busy={false}
        onCancel={() => setConfirmLeave(false)}
        onConfirm={() => {
          setConfirmLeave(false);
          doLeave();
        }}
      />
      {leave.dialog}
    </RouteChildPage>
  );
}
