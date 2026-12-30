import { createUuid, useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { PlusIcon, XIcon } from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';

import { ConfirmDialog } from '#components/erp/confirm';
import { DateField } from '#components/erp/date-field';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { NumberField } from '#components/erp/number-field';
import { errorText, serverMessage } from '#components/erp/messages';
import { FormRoute } from '#components/erp/form-route';
import { useOptionPage } from '#components/erp/options';
import { PersonSelect } from '#components/erp/person-select';
import { personSelectLabels } from '#components/erp/select-labels';
import { FeedbackForm } from '#components/feedback-form';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { RouteChildPage } from '#components/route-child-page';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import {
  BomsClient,
  type Bom,
  type BomFile,
  type BomLineInput,
  type BomOperation,
  type BomOperationInput,
} from './client.js';
import { BIZ_DICT_RESOURCE } from '../biz-dict/page-id.js';
import { itemChoices, useReferencePage, type Item } from '../orders/reference.js';
import { BOMS_RESOURCE } from './page-id.js';
import { usePageLeave } from '../../routing/route-leave-boundary.js';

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

interface LineDraft {
  readonly key: string;
  itemId: string;
  qty: string;
  lossRate: string;
  childBomId: string;
  note: string;
}

const newLine = (key: string): LineDraft => ({
  key, itemId: '', qty: '', lossRate: '0', childBomId: '', note: '',
});

/** RS-ITM-024：Radix Select 不用空串做选项值，不分组时收 `null`、界面上用这个哨兵。 */
const NO_GROUP = '__none__';

interface OperationDraft {
  readonly key: string;
  stepNo: string;
  operationId: string;
  operationCode: string;
  name: string;
  unitWorkload: string;
  workCenterId: string;
  ownerUserId: string;
  /** 单据行自带的姓名，用于编辑时回显；用户改选后清空。 */
  ownerName: string | null;
  unitPrice: string;
  note: string;
  sourceKey: string;
  fileIds: readonly string[];
  files: readonly BomFile[];
}

const newOperation = (stepNo: number): OperationDraft => ({
  key: createUuid(),
  stepNo: String(stepNo),
  operationId: '',
  operationCode: '',
  name: '',
  unitWorkload: '',
  workCenterId: '',
  ownerUserId: '',
  ownerName: null,
  unitPrice: '',
  note: '',
  sourceKey: '',
  fileIds: [],
  files: [],
});

const operationDraft = (operation: BomOperation): OperationDraft => ({
  key: operation.id,
  stepNo: String(operation.stepNo),
  operationId: operation.operationId ?? '',
  operationCode: operation.operationCode,
  name: operation.name,
  unitWorkload: operation.unitWorkload === null ? '' : String(operation.unitWorkload),
  workCenterId: operation.workCenterId ?? '',
  ownerUserId: operation.owner?.userId ?? '',
  ownerName: operation.owner?.name ?? null,
  unitPrice: operation.unitPrice === null ? '' : String(operation.unitPrice),
  note: operation.note ?? '',
  sourceKey: operation.sourceKey ?? '',
  fileIds: operation.files.map((file) => file.id),
  files: operation.files,
});

function Field({
  label,
  children,
  className = '',
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactElement {
  return (
    <div className={`flex w-full flex-col gap-1.5 ${className}`}>
      <Label>{label}</Label>
      {children}
    </div>
  );
}

/**
 * 新建与编辑共用的表单：表头 + 配件行（行可挂子 BOM）。
 * docNo、状态、建单人由服务端决定，请求体里只放手填的字段；明细整单替换。
 */
export default function BomFormPage({ editing }: { readonly editing: boolean }): ReactElement {
  const isDefaultFieldId = useId();
  const { t } = useTranslation();
  const api = useApiClient();
  const navigate = useNavigate();
  const id = useParams().bomId ?? '';
  const [searchParams] = useSearchParams();
  const client = useMemo(() => new BomsClient(api), [api]);
  const permission = useCan({
    resource: BOMS_RESOURCE,
    action: editing ? 'update' : 'create',
  });
  const items = useReferencePage<Item>('items', permission.can);
  const boms = useReferencePage<{ id: string; docNo: string }>('boms', permission.can);
  // RS-ITM-024：分组来自既有的 bom_group 字典；没有字典读动作就不发这次请求。
  const dictView = useCan({ resource: BIZ_DICT_RESOURCE, action: 'view' });
  const groups = useOptionPage<{ code: string; name: string; status: string }>(
    'biz-dict/entries?dictType=bom_group', dictView.can,
  );

  const [version, setVersion] = useState('');
  const [productId, setProductId] = useState(searchParams.get('productId') ?? '');
  const [groupCode, setGroupCode] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [effectiveTo, setEffectiveTo] = useState('');
  const [dailyOutput, setDailyOutput] = useState('');
  const [remark, setRemark] = useState('');
  const [lines, setLines] = useState<readonly LineDraft[]>([]);
  const [operations, setOperations] = useState<readonly OperationDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [loaded, setLoaded] = useState(!editing);
  const [docNo, setDocNo] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);

  const current = {
    version, productId, isDefault, effectiveFrom, effectiveTo,
    dailyOutput, groupCode, remark, lines, operations,
  };
  const [saved, setSaved] = useState(current);
  const dirty = JSON.stringify(current) !== JSON.stringify(saved);
  const leave = usePageLeave(dirty, busy);
  const leavePage = (): void => {
    leave.allow();
    void navigate('/boms');
  };

  useEffect(() => {
    if (!editing || !permission.can) return;
    let live = true;
    void client.detail(id).then(
      (bom: Bom) => {
        if (!live) return;
        const restored = {
          version: bom.version,
          productId: bom.product.id,
          isDefault: bom.isDefault,
          effectiveFrom: bom.effectiveFrom,
          effectiveTo: bom.effectiveTo ?? '',
          dailyOutput: bom.dailyOutput === null ? '' : String(bom.dailyOutput),
          groupCode: bom.groupCode ?? '',
          remark: bom.remark,
          lines: bom.lines.map((line, index) => ({
            key: String(index + 1),
            itemId: line.itemId,
            qty: String(line.qty),
            lossRate: String(line.lossRate),
            childBomId: line.childBomId ?? '',
            note: line.note ?? '',
          })),
          operations: bom.operations.map(operationDraft),
        };
        setSaved(restored);
        setDocNo(bom.docNo);
        setVersion(restored.version);
        setProductId(restored.productId);
        setIsDefault(restored.isDefault);
        setEffectiveFrom(restored.effectiveFrom);
        setEffectiveTo(restored.effectiveTo);
        setDailyOutput(restored.dailyOutput);
        setGroupCode(restored.groupCode);
        setRemark(restored.remark);
        setLines(restored.lines);
        setOperations(restored.operations);
        setLoaded(true);
      },
      (cause: unknown) => {
        if (live) setError(errorText(cause, t));
      },
    );
    return () => {
      live = false;
    };
  }, [editing, permission.can, client, id, t]);

  const itemOptions = useMemo(
    () => itemChoices(items.items ?? [], t('orderDocs.form.inactiveItem')),
    [items.items, t],
  );
  const bomOptions = useMemo(
    () => (boms.items ?? []).map((bom) => ({ value: bom.id, label: bom.docNo })),
    [boms.items],
  );
  // 工序与工作中心来自轻MES 设置；目录工序只提供下拉与快照，不复制成本表数据。
  const operationOptions = useOptionPage<{
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly active?: boolean;
  }>('operations', permission.can);
  const workCenterOptions = useOptionPage<{
    readonly id: string;
    readonly code: string;
    readonly name: string;
  }>('work-centers', permission.can);

  const patchLine = (key: string, patch: Partial<LineDraft>): void => {
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    );
  };
  const addLine = (): void => {
    setLines((current) => [...current, newLine(String(current.length + 1))]);
  };
  const removeLine = (key: string): void => {
    setLines((current) => current.filter((line) => line.key !== key));
  };

  const patchOperation = (key: string, patch: Partial<OperationDraft>): void => {
    setOperations((current) =>
      current.map((operation) =>
        operation.key === key ? { ...operation, ...patch } : operation,
      ),
    );
  };
  const chooseOperation = (key: string, operationId: string): void => {
    const chosen = (operationOptions.items ?? []).find(
      (operation) => operation.id === operationId,
    );
    patchOperation(key, {
      operationId,
      ...(chosen === undefined
        ? {}
        : { operationCode: chosen.code, name: chosen.name }),
    });
  };
  const addOperation = (): void => {
    setOperations((current) => [...current, newOperation(current.length + 1)]);
  };
  const removeOperation = (key: string): void => {
    setOperations((current) => current.filter((operation) => operation.key !== key));
  };

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const bodyLines: BomLineInput[] = lines.map((line) => ({
      itemId: line.itemId,
      qty: Number(line.qty),
      lossRate: line.lossRate === '' ? 0 : Number(line.lossRate),
      note: line.note === '' ? null : line.note,
      ...(line.childBomId ? { childBomId: line.childBomId } : {}),
    }));
    const bodyOperations: BomOperationInput[] = operations.map((operation) => ({
      stepNo: Number(operation.stepNo),
      ...(operation.operationId ? { operationId: operation.operationId } : {}),
      operationCode: operation.operationCode,
      name: operation.name,
      ...(operation.unitWorkload === ''
        ? {}
        : { unitWorkload: Number(operation.unitWorkload) }),
      ...(operation.workCenterId ? { workCenterId: operation.workCenterId } : {}),
      ...(operation.ownerUserId ? { ownerUserId: operation.ownerUserId } : {}),
      ...(operation.unitPrice === '' ? {} : { unitPrice: Number(operation.unitPrice) }),
      note: operation.note === '' ? null : operation.note,
      ...(operation.sourceKey ? { sourceKey: operation.sourceKey } : {}),
      fileIds: [...operation.fileIds],
    }));
    const base = {
      ...(isDefault ? { isDefault: true } : {}),
      ...(effectiveTo ? { effectiveTo } : {}),
      ...(dailyOutput ? { dailyOutput: Number(dailyOutput) } : {}),
      groupCode: groupCode || null,
      ...(remark ? { remark } : {}),
      lines: bodyLines,
      operations: bodyOperations,
    };
    try {
      const saved = editing
        ? await client.update(id, { ...base, version })
        : await client.create({
            version,
            productId,
            effectiveFrom,
            ...base,
          });
      leave.allow();
      void navigate(`/boms/${encodeURIComponent(saved.id)}`);
    } catch (cause) {
      setError(serverMessage(cause) ?? errorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormRoute
      title={t(editing ? 'boms.editTitle' : 'boms.newTitle')}
      pending={permission.isPending || (editing && !loaded)}
      allowed={permission.can}
    >
      <RouteChildPage>
        <PageContainer>
          <PageHeader
            title={t(editing ? 'boms.editTitle' : 'boms.newTitle')}
            description={editing
              ? t('boms.editDescription', { docNo })
              : t('boms.newDescription')}
          />
          <div className={`w-full max-w-3xl ${focusRing}`}>
      <FeedbackForm
        className='flex flex-col gap-6'
        error={error}
        // FeedbackForm 只按状态码给通用句；这里已按 2.8 取好服务端文案，直接原样展示。
        errorContent={error === undefined ? undefined : <p>{error}</p>}
        submitting={busy}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset className='grid gap-4 sm:grid-cols-2' disabled={busy}>
          <legend className='text-sm font-semibold'>
            {t('boms.sections.header')}
          </legend>
          <Field label={t('boms.fields.version')}>
            <Input
              aria-label={t('boms.fields.version')}
              value={version}
              onChange={(event) => setVersion(event.target.value)}
            />
          </Field>
          <Field label={t('boms.fields.product')}>
            <Select
              value={productId}
              onValueChange={(value) => setProductId(value ?? '')}
              disabled={editing}
            >
              <SelectTrigger
                className='w-full'
                aria-label={t('boms.fields.product')}
              >
                <SelectValue placeholder={t('boms.form.choose')} />
              </SelectTrigger>
              <SelectContent>
                {itemOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={t('boms.fields.effectiveFrom')}>
            <DateField
              ariaLabel={t('boms.fields.effectiveFrom')}
              value={effectiveFrom}
              onChange={setEffectiveFrom}
            />
          </Field>
          <Field label={t('boms.fields.effectiveTo')}>
            <DateField
              ariaLabel={t('boms.fields.effectiveTo')}
              value={effectiveTo}
              onChange={setEffectiveTo}
            />
          </Field>
          <Field label={t('boms.fields.dailyOutput')}>
            <NumberField
              label={t('boms.fields.dailyOutput')}
              value={dailyOutput}
              onChange={setDailyOutput}
              min={0}
              step={1}
              precision={4}
            />
          </Field>
          <Field label={t('boms.fields.group')}>
            <Select
              value={groupCode || NO_GROUP}
              onValueChange={(value) =>
                setGroupCode((value ?? '') === NO_GROUP ? '' : (value ?? ''))
              }
            >
              <SelectTrigger
                className='w-full'
                aria-label={t('boms.fields.group')}
              >
                <SelectValue placeholder={t('boms.form.noGroup')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_GROUP}>{t('boms.form.noGroup')}</SelectItem>
                {(groups.items ?? [])
                  .filter((entry) => entry.status !== 'inactive')
                  .map((entry) => (
                    <SelectItem key={entry.code} value={entry.code}>
                      {`${entry.code} ${entry.name}`}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </Field>
          <Label htmlFor={isDefaultFieldId} className='flex items-center gap-2 self-end'>
            <Checkbox
              id={isDefaultFieldId}
              checked={isDefault}
              onCheckedChange={(value) => setIsDefault(value === true)}
              aria-label={t('boms.fields.isDefault')}
            />
            {t('boms.fields.isDefault')}
          </Label>
          <Field label={t('boms.fields.remark')} className='sm:col-span-2'>
            <Input
              aria-label={t('boms.fields.remark')}
              value={remark}
              onChange={(event) => setRemark(event.target.value)}
            />
          </Field>
        </fieldset>

        <fieldset className='flex flex-col gap-3' disabled={busy}>
          <legend className='text-sm font-semibold'>
            {t('boms.sections.lines')}
          </legend>
          {lines.map((line, index) => (
            <div
              key={line.key}
              className='grid items-end gap-3 rounded-lg border border-border p-3 sm:grid-cols-5'
            >
              <Field label={t('boms.fields.itemInLine', { row: index + 1 })}>
                <Select
                  value={line.itemId}
                  onValueChange={(value) => patchLine(line.key, { itemId: value ?? '' })}
                >
                  <SelectTrigger
                    className='w-full'
                    aria-label={t('boms.fields.itemInLine', { row: index + 1 })}
                  >
                    <SelectValue placeholder={t('boms.form.choose')} />
                  </SelectTrigger>
                  <SelectContent>
                    {itemOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label={t('boms.fields.qtyInLine', { row: index + 1 })}>
                <NumberField
                  label={t('boms.fields.qtyInLine', { row: index + 1 })}
                  value={line.qty}
                  onChange={(value) => patchLine(line.key, { qty: value })}
                  min={0}
                  step={1}
                  precision={4}
                />
              </Field>
              <Field label={t('boms.fields.lossRateInLine', { row: index + 1 })}>
                <NumberField
                  label={t('boms.fields.lossRateInLine', { row: index + 1 })}
                  value={line.lossRate}
                  onChange={(value) => patchLine(line.key, { lossRate: value })}
                  min={0}
                  step={1}
                  precision={6}
                  unit='%'
                />
              </Field>
              <Field label={t('boms.fields.childBomIdInLine', { row: index + 1 })}>
                <Select
                  value={line.childBomId}
                  onValueChange={(value) => patchLine(line.key, { childBomId: value ?? '' })}
                >
                  <SelectTrigger
                    className='w-full'
                    aria-label={t('boms.fields.childBomIdInLine', { row: index + 1 })}
                  >
                    <SelectValue placeholder={t('boms.fields.none')} />
                  </SelectTrigger>
                  <SelectContent>
                    {bomOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <div className='flex items-end gap-2'>
                <Field label={t('boms.fields.noteInLine', { row: index + 1 })}>
                  <Input
                    aria-label={t('boms.fields.noteInLine', { row: index + 1 })}
                    value={line.note}
                    onChange={(event) => patchLine(line.key, { note: event.target.value })}
                  />
                </Field>
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  aria-label={t('boms.actions.removeLine', { row: index + 1 })}
                  disabled={lines.length === 1}
                  onClick={() => removeLine(line.key)}
                >
                  <XIcon aria-hidden='true' />
                </Button>
              </div>
            </div>
          ))}
          <Button type='button' variant='outline' onClick={addLine}>
            <PlusIcon aria-hidden='true' />
            {t('boms.actions.addLine')}
          </Button>
        </fieldset>

        <fieldset className='flex flex-col gap-3' disabled={busy}>
          <legend className='text-sm font-semibold'>
            {t('boms.sections.operations')}
          </legend>
          {operations.map((operation, index) => {
            const row = index + 1;
            return (
              <div
                key={operation.key}
                className='grid items-end gap-3 rounded-lg border border-border p-3 sm:grid-cols-4'
              >
                <Field label={t('boms.fields.stepNoInRow', { row })}>
                  <NumberField
                    label={t('boms.fields.stepNoInRow', { row })}
                    value={operation.stepNo}
                    onChange={(value) => patchOperation(operation.key, { stepNo: value })}
                    min={1}
                    step={1}
                    precision={0}
                  />
                </Field>
                <Field label={t('boms.fields.operationInRow', { row })}>
                  <Select
                    value={operation.operationId || 'none'}
                    onValueChange={(value) =>
                      chooseOperation(
                        operation.key,
                        (value ?? '') === 'none' ? '' : (value ?? ''),
                      )
                    }
                  >
                    <SelectTrigger
                      className='w-full'
                      aria-label={t('boms.fields.operationInRow', { row })}
                    >
                      <SelectValue placeholder={t('boms.form.choose')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='none'>{t('boms.fields.none')}</SelectItem>
                      {(operationOptions.items ?? [])
                        .filter((item) => item.active !== false)
                        .map((item) => (
                          <SelectItem key={item.id} value={item.id}>
                            {`${item.code} ${item.name}`}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label={t('boms.fields.operationCodeInRow', { row })}>
                  <Input
                    aria-label={t('boms.fields.operationCodeInRow', { row })}
                    value={operation.operationCode}
                    onChange={(event) =>
                      patchOperation(operation.key, { operationCode: event.target.value })
                    }
                  />
                </Field>
                <Field label={t('boms.fields.operationNameInRow', { row })}>
                  <Input
                    aria-label={t('boms.fields.operationNameInRow', { row })}
                    value={operation.name}
                    onChange={(event) =>
                      patchOperation(operation.key, { name: event.target.value })
                    }
                  />
                </Field>
                <Field label={t('boms.fields.unitWorkloadInRow', { row })}>
                  <NumberField
                    label={t('boms.fields.unitWorkloadInRow', { row })}
                    value={operation.unitWorkload}
                    onChange={(value) =>
                      patchOperation(operation.key, { unitWorkload: value })
                    }
                    min={0}
                    step={1}
                    precision={4}
                  />
                </Field>
                <Field label={t('boms.fields.workCenterInRow', { row })}>
                  <Select
                    value={operation.workCenterId || 'none'}
                    onValueChange={(value) =>
                      patchOperation(operation.key, {
                        workCenterId:
                          (value ?? '') === 'none' ? '' : (value ?? ''),
                      })
                    }
                  >
                    <SelectTrigger
                      className='w-full'
                      aria-label={t('boms.fields.workCenterInRow', { row })}
                    >
                      <SelectValue placeholder={t('boms.form.choose')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='none'>{t('boms.fields.none')}</SelectItem>
                      {(workCenterOptions.items ?? []).map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {`${item.code} ${item.name}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label={t('boms.fields.ownerInRow', { row })}>
                  <PersonSelect
                    id={`bom-operation-owner-${operation.key}`}
                    value={operation.ownerUserId}
                    onChange={(value) =>
                      patchOperation(operation.key, {
                        ownerUserId: value,
                        ownerName: null,
                      })
                    }
                    selected={
                      operation.ownerUserId === ''
                        ? null
                        : { userId: operation.ownerUserId, name: operation.ownerName }
                    }
                    labels={personSelectLabels(
                      t,
                      t('boms.fields.ownerInRow', { row }),
                    )}
                  />
                </Field>
                <Field label={t('boms.fields.unitPriceInRow', { row })}>
                  <NumberField
                    label={t('boms.fields.unitPriceInRow', { row })}
                    value={operation.unitPrice}
                    onChange={(value) =>
                      patchOperation(operation.key, { unitPrice: value })
                    }
                    min={0}
                    step={1}
                    precision={2}
                    unit='¥'
                  />
                </Field>
                <div className='flex items-end gap-2 sm:col-span-3'>
                  <Field label={t('boms.fields.noteInRow', { row })}>
                    <Input
                      aria-label={t('boms.fields.noteInRow', { row })}
                      value={operation.note}
                      onChange={(event) =>
                        patchOperation(operation.key, { note: event.target.value })
                      }
                    />
                  </Field>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon'
                    aria-label={t('boms.actions.removeOperation', { row })}
                    onClick={() => removeOperation(operation.key)}
                  >
                    <XIcon aria-hidden='true' />
                  </Button>
                </div>
                <div className='sm:col-span-4'>
                  <DocFilesPanel
                    files={operation.files}
                    ids={operation.fileIds}
                    disabled={busy}
                    onChange={(ids) =>
                      patchOperation(operation.key, { fileIds: [...ids] })
                    }
                  />
                </div>
              </div>
            );
          })}
          <Button type='button' variant='outline' onClick={addOperation}>
            <PlusIcon aria-hidden='true' />
            {t('boms.actions.addOperation')}
          </Button>
        </fieldset>

        <div className='flex items-center gap-3'>
          <PendingButton
            type='submit'
            busy={busy}
            action='save'
            disabled={
              !version ||
              !effectiveFrom ||
              (!editing && !productId) ||
              operations.some(
                (operation) =>
                  operation.stepNo === '' ||
                  operation.operationCode === '' ||
                  operation.name === '',
              )
            }
          >
            {t('boms.actions.save')}
          </PendingButton>
          <Button
            type='button'
            variant='outline'
            onClick={() => (dirty ? setConfirmLeave(true) : leavePage())}
          >
            <XIcon data-icon='inline-start' aria-hidden='true' />
            {t('actions.cancel')}
          </Button>
        </div>
      </FeedbackForm>
          <ConfirmDialog
            open={confirmLeave}
            title={t('boms.discardTitle', {
              name: editing ? docNo : t('boms.newTitle'),
            })}
            description={t('boms.discardDescription')}
            confirmLabel={t('boms.actions.discard')}
            busy={false}
            onCancel={() => setConfirmLeave(false)}
            onConfirm={() => {
              setConfirmLeave(false);
              leavePage();
            }}
          />
          {leave.dialog}
          </div>
        </PageContainer>
      </RouteChildPage>
    </FormRoute>
  );
}
