import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import {
  ApiClientError,
  resolveAssetUrl,
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { ClipboardCheckIcon, PlusIcon, UploadIcon, XIcon } from 'lucide-react';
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
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router';

import { AmountField } from '#components/erp/amount-field';
import { DateField } from '#components/erp/date-field';
import { NumberField } from '#components/erp/number-field';
import { TaxRateField } from '#components/erp/tax-rate-field';
import {
  DocumentPage,
  DocumentSection,
  DocumentStatusBar,
} from '#components/erp/document';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { errorText } from '#components/erp/messages';
import { partyAutofillOf, partyDetailPath } from '#components/erp/party-detail';
import { partnerSideOfReason } from '../../../shared/partner-sides.js';
import { PartnerSearchSelect } from '#components/erp/partner-search-select';
import { archiveSelectLabels } from '#components/erp/select-labels';
import { PersonSelect } from '#components/erp/person-select';
import { personSelectLabels } from '#components/erp/select-labels';
import {
  defaultDictRate,
  departmentChoices,
  dictChoices,
  taxRateChoices,
  useDepartmentOptions,
  useDictEntries,
  withKnownChoices,
  type DictEntry,
  type DepartmentOption,
  type OptionChoice,
} from '#components/erp/options';
import type { FieldErrors } from '#components/erp/form-dialog';
import { LinkedFieldError } from '#components/erp/page-fields';
import { useValidationFocus } from '#components/erp/use-validation-focus';
import { ImportFileButton } from '#components/erp/import-file-button';
import { useRecord } from '#components/erp/record';
import { FeedbackForm } from '#components/feedback-form';
import { PendingButton } from '#components/pending-button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import {
  Field,
  FieldDescription,
  FieldLabel,
} from '#components/ui/field';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';
import { cn } from 'cn';

import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { usePrefillItem } from '#hooks/use-prefill-item';
import { formatQty } from '../stock/format.js';
import {
  ITEMS_RESOURCE,
  itemLabel,
  useInventoryLookup,
  type ItemSummary,
} from '../stock/lookup.js';
import { INVENTORY_RESOURCE } from '../warehouses/page-id.js';

import type { NarrowOrder } from '../orders/client.js';
import {
  PURCHASE,
  SALES,
} from '../orders/kinds.js';
import type {
  FqcReceivableInspection,
  ReceivableInspection,
} from '../inspections/client.js';
import { INSPECTIONS_RESOURCE } from '../inspections/page-id.js';
import { ScanField } from '#components/erp/scan-field';
import { PRODUCT_UNITS_RESOURCE } from '../product-units/page-id.js';
import { StockDocsClient, type DocReason, type StockDoc } from './client.js';
import { FqcPickerDialog } from './fqc-picker.js';
import { InspectionPickerDialog } from './inspection-picker.js';
import { OrderPickerDialog } from './order-picker.js';
import type { StockKind } from './kind.js';
import type { StockDocDetailContext } from './detail.js';
import { stockKey, useLineStock } from './line-stock.js';
import {
  emptyForm,
  emptyLine,
  formOf,
  inputOf,
  parseQty,
  stockDocErrorText,
  validateDocForm,
  type DocFormValues,
  type LineFormValues,
} from './model.js';

const NONE = '__none__';
const NUMBER = 'flex justify-end tabular-nums';
const DASH = <span className='text-muted-foreground'>—</span>;

/** RS-INV-006：解析行响应；items/warehouses 用来给不在已加载列表里的编码对出名称。 */
interface StockLinePreviewResponse {
  readonly preview?: {
    readonly rows: readonly {
      readonly row: number;
      readonly values: Readonly<Record<string, string>>;
      readonly ids: Readonly<Record<string, string>>;
      readonly issues: readonly { readonly row: number; readonly message: string }[];
    }[];
    readonly items: readonly ItemSummary[];
    readonly warehouses: readonly ImportedWarehouse[];
  };
}
interface ImportedWarehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: 'active' | 'inactive';
}

/** 一行什么都没填（默认税率不算内容）：导入前让位给文件里的行。 */
const isBlankStockLine = (line: LineFormValues): boolean =>
  line.itemId === '' &&
  line.warehouseId === '' &&
  line.qty.trim() === '' &&
  line.batchNo.trim() === '' &&
  line.note.trim() === '' &&
  line.taxIncludedPrice.trim() === '' &&
  line.taxExcludedPrice.trim() === '' &&
  line.productionDate.trim() === '' &&
  line.expiryDate.trim() === '' &&
  line.baseQty.trim() === '' &&
  line.unitRelation.trim() === '' &&
  line.auxUnit.trim() === '';

/**
 * 新建、编辑一张入库单或出库单（`…/new`、`…/:docId/edit`）：盖在列表（或单据）上的子页。
 * 表头是类型与备注，明细整张表可填，能加行、删行（删的是没保存的行）。保存后是草稿，不动库存。
 * 建与改草稿要 inventory.stockWrite；只有草稿能改。
 */
export function StockDocFormPage({
  def,
  mode,
}: {
  readonly def: StockKind;
  readonly mode: 'new' | 'edit';
}): ReactElement {
  const { docId = '' } = useParams();
  // RS-ITM-015：物品详情的开单按钮把物品 id 放在 query 上；编辑页不接受这个参数。
  const [searchParams] = useSearchParams();
  const prefillItemId = mode === 'new' ? (searchParams.get('itemId') ?? '') : '';
  // RS-MFG-015：内部生产单详情把工单与完工入库类型放在 query 上。
  const prefillWorkOrderId = mode === 'new' ? (searchParams.get('workOrderId') ?? '') : '';
  const requestedReason = mode === 'new' ? (searchParams.get('reason') ?? '') : '';
  const prefillReason = def.reasons.find((reason) => reason === requestedReason);
  const { t } = useTranslation();
  const view = useCan({ resource: INVENTORY_RESOURCE, action: 'stockView' });
  const write = useCan({ resource: INVENTORY_RESOURCE, action: 'stockWrite' });
  const posting = useCan({ resource: INVENTORY_RESOURCE, action: 'stockPost' });
  const itemView = useCan({ resource: ITEMS_RESOURCE, action: 'view' });
  // 没有 items.view 就不发这条查询；查不到物品时 hook 返回 undefined，下面照常开空表。
  const prefillItem = usePrefillItem(prefillItemId, itemView.can && mode === 'new');
  const warehouseView = useCan({
    resource: INVENTORY_RESOURCE,
    action: 'warehouseView',
  });
  const priceView = useCan({
    resource: INVENTORY_RESOURCE,
    action: 'stockPriceView',
  });
  const dictView = useCan({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'view',
  });
  const optionsView = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const pickView = useCan({
    resource: def.kind === 'in' ? PURCHASE.resource : SALES.resource,
    action: def.kind === 'in' ? 'receive' : 'ship',
  });
  // R-070：仓管在采购入库单上从检验单选择，只读窄形状，不给检验页与写动作。
  const inspectionView = useCan({
    resource: INSPECTIONS_RESOURCE,
    action: 'receiveView',
  });
  // R-070 加片二：完工入库的 FQC 窄读是另一个动作，只给仓管与 root。
  const fqcView = useCan({
    resource: INSPECTIONS_RESOURCE,
    action: 'fqcReceiveView',
  });
  // R-092：完工入库的窄读与 FQC 并列，互不覆盖；没有 lookup 就完全不画这一块。
  const unitLookup = useCan({
    resource: PRODUCT_UNITS_RESOURCE,
    action: 'lookup',
  });
  const projects = useDictEntries('project', dictView.can);
  const taxRates = useDictEntries('tax_rate', dictView.can);
  const departments = useDepartmentOptions(optionsView.can);
  const defaultTaxRate = defaultDictRate(taxRates.items);
  const rateChoices = taxRateChoices(taxRates.items);
  const canWrite = write.can;
  const editing = mode === 'edit';
  const record = useRecord<StockDoc>(
    `stock-docs/${encodeURIComponent(docId)}`,
    editing && view.can,
  );
  // 另一个方向的单据当作不存在。
  const doc = record.data?.docType === def.kind ? record.data : undefined;
  // 选物料要 items.view，选仓库要 warehouseView：缺一个就选不了明细。
  const canPick = itemView.can && warehouseView.can;
  const lookup = useInventoryLookup({
    items: canWrite && itemView.can,
    warehouses: canWrite && warehouseView.can,
  });

  // 面包屑：列表 › 单号 › 编辑。单号那一层由详情页交下来；没有它时用路由上的静态标题。
  const parent = useOutletContext<StockDocDetailContext | null>();
  const title = t(
    editing ? `stockDocs.${def.words}.editTitle` : `stockDocs.${def.words}.newTitle`,
  );
  const levels = useMemo(
    () => (parent ? [...parent.levels, { label: title }] : null),
    [parent, title],
  );
  usePageBreadcrumb(levels);

  const note = (message: ReactNode): ReactElement => (
    <DocumentPage
      title={title}
      status={
        <DocumentStatusBar tone='destructive'>{message}</DocumentStatusBar>
      }
    >
      {null}
    </DocumentPage>
  );
  if (write.isPending || (editing && (view.isPending || !doc)))
    return (
      <DocumentPage
        title={title}
        status={
          <DocumentStatusBar>
            {!write.isPending && !write.can
              ? t('erp.form.noWrite')
              : t('status.loading')}
          </DocumentStatusBar>
        }
      >
        {null}
      </DocumentPage>
    );
  if (!canWrite) return note(t('erp.form.noWrite'));
  if (editing && record.error !== undefined)
    return note(errorText(record.error, t));
  if (editing && !doc) return note(t('status.loading'));
  if (editing && doc?.status !== 'draft')
    // 已过账、已作废的单据没有改的入口：说明一句，不画表单。
    return note(t('inventory.errors.docNotDraft'));

  return (
    <StockDocForm
      key={doc?.updatedAt ?? 'new'}
      def={def}
      doc={doc}
      title={title}
      lookup={lookup}
      prefillItem={prefillItem}
      prefillWorkOrderId={prefillWorkOrderId}
      prefillReason={prefillReason}
      canPick={canPick}
      priceView={priceView.can}
      canPickOrder={pickView.can}
      canPickInspection={inspectionView.can}
      canPickFqc={fqcView.can}
      canPickUnit={unitLookup.can}
      canScanItems={def.kind === 'in' && itemView.can}
      canSubmitApproval={posting.can}
      projects={projects.items}
      departments={departments.items}
      personOptionsEnabled={optionsView.can}
      defaultTaxRate={defaultTaxRate}
      taxRateChoices={rateChoices}
    />
  );
}

interface StockDocFormProps {
  readonly def: StockKind;
  /** 编辑时的那一张；新建时没有。 */
  readonly doc: StockDoc | undefined;
  readonly title: string;
  readonly lookup: ReturnType<typeof useInventoryLookup>;
  /** RS-ITM-015：`?itemId=` 查到的在用物品；undefined 表示不预填。 */
  readonly prefillItem: ReturnType<typeof usePrefillItem>;
  /** RS-MFG-015：`?workOrderId=` 与 `?reason=` 只在新建立单时生效。 */
  readonly prefillWorkOrderId: string;
  readonly prefillReason: DocReason | undefined;
  readonly canPick: boolean;
  readonly priceView: boolean;
  readonly canPickOrder: boolean;
  readonly canPickInspection: boolean;
  readonly canPickFqc: boolean;
  readonly canPickUnit: boolean;
  /** RS-INV-005：入库单扫码要 items.view 的窄读；没有就不画扫码框。 */
  readonly canScanItems: boolean;
  /** R-119 第二片：新建出库单的「提交审批」按过账动作显隐。 */
  readonly canSubmitApproval: boolean;
  readonly projects: readonly DictEntry[] | undefined;
  readonly departments: readonly DepartmentOption[] | undefined;
  readonly personOptionsEnabled: boolean;
  readonly defaultTaxRate: string;
  /** 明细税率的档位：value 是字典 rate、label 是名称。 */
  readonly taxRateChoices: readonly OptionChoice[];
}

function StockDocForm({
  def,
  doc,
  title,
  lookup,
  prefillItem,
  prefillWorkOrderId,
  prefillReason,
  canPick,
  priceView,
  canPickOrder,
  canPickInspection,
  canPickFqc,
  canPickUnit,
  canScanItems,
  canSubmitApproval,
  projects,
  departments,
  personOptionsEnabled,
  defaultTaxRate,
  taxRateChoices,
}: StockDocFormProps): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const navigate = useNavigate();
  const location = useLocation();
  const importLinesPath = '/settings/imports?kind=stockDocs';
  // RS-INV-006：行导入按 inventory.stockWrite（建单权限）放行，与表单本身的写权限一致；
  // 整单导入仍走系统设置，只有 root 能进，所以那一个入口继续按导入页权限收窄。
  const wholeDocAccess = useCan({
    resource: { type: 'page', id: 'imports' },
    action: 'access',
  });
  const client = useMemo(() => new StockDocsClient(api), [api]);
  const formId = useId();
  const initial = useMemo(() => {
    if (doc !== undefined) return formOf(doc);
    const base = emptyForm(def.manualReason);
    return {
      ...base,
      ...(prefillReason === undefined ? {} : { reason: prefillReason }),
      ...(prefillWorkOrderId === '' ? {} : { workOrderId: prefillWorkOrderId }),
    };
  }, [doc, def.manualReason, prefillReason, prefillWorkOrderId]);
  const [values, setValues] = useState<DocFormValues>(initial);
  // RS-ITM-015：按 id 查到物品后只设一次初值。用户已经在第一行选了物品就不覆盖，
  // 之后的渲染也不再动它（以用户的选择为准）。
  const prefillAppliedRef = useRef(false);
  useEffect(() => {
    if (doc !== undefined || !prefillItem || prefillAppliedRef.current) return;
    prefillAppliedRef.current = true;
    setValues((old) =>
      old.lines[0] && !old.lines[0].itemId
        ? {
            ...old,
            lines: old.lines.map((line, at) =>
              at === 0 ? { ...line, itemId: prefillItem.id } : line,
            ),
          }
        : old,
    );
  }, [doc, prefillItem]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  // RS-INV-006：解析文件时锁住导入与保存。
  const [importing, setImporting] = useState(false);
  const [importedRefs, setImportedRefs] = useState<{
    readonly items: readonly ItemSummary[];
    readonly warehouses: readonly ImportedWarehouse[];
  }>({ items: [], warehouses: [] });
  // 列表最多翻十页，未必含这一件；并进去之后下拉名字与行内单位才显示得出来。
  // RS-INV-006：文件导入的物料与仓库同样并进来，不在已加载列表里也对得出名称。
  const itemsWithPrefill = useMemo(() => {
    const base = prefillItem && !lookup.items.some((one) => one.id === prefillItem.id)
      ? [...lookup.items, prefillItem]
      : lookup.items;
    const seen = new Set(base.map((one) => one.id));
    return [...base, ...importedRefs.items.filter((one) => !seen.has(one.id))];
  }, [lookup.items, prefillItem, importedRefs.items]);
  const warehousesWithImported = useMemo(() => {
    const seen = new Set(lookup.warehouses.map((one) => one.id));
    return [...lookup.warehouses, ...importedRefs.warehouses.filter((one) => !seen.has(one.id))];
  }, [lookup.warehouses, importedRefs.warehouses]);
  const itemOf = (id: string) =>
    itemsWithPrefill.find((one) => one.id === id) ?? lookup.item(id);
  const warehouseOf = (id: string) =>
    warehousesWithImported.find((one) => one.id === id);
  const [error, setError] = useState<string>();
  const { focusErrors } = useValidationFocus(formId);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  // R-071 条目 7：新建默认勾选「连续新建」，保存后留在同类新单表单，不跳详情。
  const [continuous, setContinuous] = useState(doc === undefined);
  // 和订单编辑同一套离开守卫：保存成功后先把这一份标成已保存，再去详情，不再问「放弃修改」。
  const leave = usePageLeave(touched && !saved, busy);
  // 出库单的每一行旁边带现存量：填的数量超过它就标红（过账时以服务端的判断为准）。
  const hand = useLineStock(values.lines, def.kind === 'out' && canPick);
  const departmentItems = withKnownChoices(departmentChoices(departments), [
    doc?.takerDepartmentId
      ? {
          value: doc.takerDepartmentId,
          label: doc.takerDepartment?.name ?? doc.takerDepartmentId,
        }
      : undefined,
  ]);
  // 人员改成服务端搜索后拿不到全体名单：只把「这次由用户新选的人」算作可选。
  // 新建时非空值都来自搜索；编辑时与详情原值相同的人不回送，服务端保留原值
  // （这与 R071 原先「选不到的人不回送」的保守做法一致，且不会把新选的人丢掉）。
  const originalPersonIds = new Set(
    [doc?.salesperson?.userId, doc?.handler?.userId, doc?.taker?.userId].filter(
      (id): id is string => id !== undefined && id !== null,
    ),
  );
  const pickedPersonIds = [
    values.salespersonUserId,
    values.handlerUserId,
    values.takerUserId,
  ].filter(
    (id) => id.trim() !== '' && (doc === undefined || !originalPersonIds.has(id)),
  );
  const selectable = {
    people: new Set(pickedPersonIds),
    departments: new Set(departmentChoices(departments).map((choice) => choice.value)),
  };

  const setHeader = (key: keyof DocFormValues, value: string | readonly string[]) => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    setErrors((old) => (old[key] === undefined ? old : { ...old, [key]: undefined }));
    setError(undefined);
  };
  // 选往来单位时带出它的默认联系人、电话与交货地址；带出的值仍可改。
  // 只有用户主动选单位才带出：编辑旧单据或从订单带入时不覆盖已存的值。
  const partnerFetchRef = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => partnerFetchRef.current?.abort(), []);
  const choosePartner = (partnerId: string) => {
    setHeader('partnerId', partnerId);
    partnerFetchRef.current?.abort();
    const side = partnerSideOfReason(values.reason);
    if (partnerId === '' || side === null) return;
    const controller = new AbortController();
    partnerFetchRef.current = controller;
    void (async () => {
      try {
        const detail = await api.request<Parameters<typeof partyAutofillOf>[0]>({
          path: partyDetailPath(side === 'suppliers' ? 'supplier' : 'customer', partnerId),
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const fill = partyAutofillOf(detail);
        setValues((old) => old.partnerId === partnerId ? {
          ...old,
          contactName: fill.contactName ?? old.contactName,
          contactPhone: fill.phone ?? old.contactPhone,
          deliveryAddress: fill.address ?? old.deliveryAddress,
        } : old);
      } catch {
        // 读不到默认联系方式不拦着选单位，用户仍可手填这三个字段。
      }
    })();
  };
  const setLine = (index: number, key: keyof LineFormValues, value: string) => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line, at) =>
        at === index ? { ...line, [key]: value } : line,
      ),
    }));
    // 改了哪一项，就把哪一项下面的提示收掉。
    setErrors((old) =>
      old[`line.${index}.${key}`] === undefined
        ? old
        : { ...old, [`line.${index}.${key}`]: undefined },
    );
    // 服务端整单错误（例如数量超过订单剩余）随这一次改值不再成立，旧横幅一并收掉。
    setError(undefined);
  };
  const addLine = () => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: [...old.lines, { ...emptyLine(), taxRate: defaultTaxRate }],
    }));
    setErrors((old) => old.lines === undefined ? old : { ...old, lines: undefined });
    setError(undefined);
  };
  /**
   * RS-INV-006：文件发到解析行端点，回来的行填进当前表单；任一行有错整批不填，
   * 只提示行号与原因。物料与仓库的编码在服务端解析成 id，页面用回传的摘要显示名称。
   */
  const importLines = async (file: File): Promise<void> => {
    setImporting(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const result = await api.request<StockLinePreviewResponse>({
        path: 'imports/stockDocLines/parse?preview=true',
        method: 'POST',
        body,
      });
      const preview = result.preview;
      if (preview === undefined) {
        toaster.show({ type: 'error', title: t('stockDocs.importLinesFailed') });
        return;
      }
      const problems = preview.rows.flatMap((row) =>
        row.issues.map((problem) =>
          t('stockDocs.importLinesRowError', {
            row: row.row,
            message: problem.message,
          }),
        ),
      );
      if (problems.length > 0) {
        toaster.show({
          type: 'error',
          title: t('stockDocs.importLinesFailed'),
          description: problems.join('; '),
        });
        return;
      }
      const importedLines: LineFormValues[] = preview.rows.map((row) => ({
        ...emptyLine(),
        itemId: row.ids.itemId ?? '',
        warehouseId: row.ids.warehouseId ?? '',
        qty: row.values.qty ?? '',
        batchNo: row.values.batchNo ?? '',
        taxRate: row.values.taxRate ?? '',
        note: row.values.note ?? '',
      }));
      setTouched(true);
      setValues((old) => ({
        ...old,
        // 空行让位给导入行；已经填过的行保留在导入行前面，不静默丢用户输入。
        lines: [...old.lines.filter((line) => !isBlankStockLine(line)), ...importedLines],
      }));
      setImportedRefs((old) => {
        const itemIds = new Set(old.items.map((one) => one.id));
        const warehouseIds = new Set(old.warehouses.map((one) => one.id));
        return {
          items: [...old.items, ...preview.items.filter((one) => !itemIds.has(one.id))],
          warehouses: [
            ...old.warehouses,
            ...preview.warehouses.filter((one) => !warehouseIds.has(one.id)),
          ],
        };
      });
      toaster.show({
        type: 'success',
        title: t('stockDocs.importLinesDone', { count: importedLines.length }),
      });
    } catch (next) {
      toaster.show({ type: 'error', title: errorText(next, t) });
    } finally {
      setImporting(false);
    }
  };
  const [picking, setPicking] = useState(false);
  const [pickingInspection, setPickingInspection] = useState(false);
  const [pickingFqc, setPickingFqc] = useState(false);
  /** 从待收、待发的订单里选一张：带出仍有剩余的行、对方与联系方式，并记下来源。 */
  const applyOrder = (order: NarrowOrder): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      partnerId: order.supplier?.id ?? order.customer?.id ?? old.partnerId,
      contactName: order.contactName ?? old.contactName,
      contactPhone: order.contactPhone ?? old.contactPhone,
      sourceType: def.kind === 'in' ? 'purchase_order' : 'sales_order',
      sourceId: order.id,
      // 换来源就丢掉检验单，普通订单入库的请求体没有检验键。
      inspectionId: '',
      hasAddons: true,
      lines: order.lines
        .filter((line) => line.remainingQty > 0)
        .map((line) => ({
          ...emptyLine(),
          itemId: line.itemId,
          warehouseId: order.warehouseId ?? '',
          qty: String(line.remainingQty),
          taxRate: defaultTaxRate,
        })),
    }));
    setErrors({});
    setError(undefined);
  };
  /**
   * R-070：从已通过/部分合格的检验单选可入库行。默认把尚可入库数量填进数量，
   * 并记录检验单 id 与检验行 id；供应商与采购订单由检验单带出，数量允许改小。
   */
  const applyInspection = (inspection: ReceivableInspection): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      sourceType: 'purchase_order',
      sourceId: inspection.purchaseOrderId,
      inspectionId: inspection.id,
      hasAddons: true,
      lines: inspection.lines
        .filter((line) => line.remainQty > 0)
        .map((line) => ({
          ...emptyLine(),
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          batchNo: line.batchNo,
          qty: String(line.remainQty),
          inspectionLineId: line.inspectionLineId,
          taxRate: defaultTaxRate,
        })),
    }));
    setErrors({});
    setError(undefined);
  };
  /**
   * R-070 加片二：选一张 FQC，把每行尚可入库数量带进数量；同时记下检验单、工单与行键。
   * 数量在客户端按 remainQty 再核一次，服务端过账前仍会用库里最新占用重查。
   */
  const applyFqc = (
    inspection: FqcReceivableInspection,
    workOrderId: string,
  ): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      inspectionId: '',
      fqcInspectionId: inspection.id,
      workOrderId,
      sourceType: null,
      sourceId: null,
      hasAddons: true,
      lines: inspection.lines
        .filter((line) => line.remainQty > 0)
        .map((line) => ({
          ...emptyLine(),
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          batchNo: line.batchNo,
          qty: String(line.remainQty),
          fqcInspectionLineId: line.inspectionLineId,
          fqcRemainQty: String(line.remainQty),
          taxRate: defaultTaxRate,
        })),
    }));
    setErrors((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([key]) => !key.startsWith('line.')),
      ),
    );
    setError(undefined);
  };
  /** 删的是没保存的这一行，不是删记录：保存时整单替换明细。 */
  const removeLine = (index: number) => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.filter((_, at) => at !== index),
    }));
    setErrors((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([key]) => !key.startsWith('line.')),
      ),
    );
    setError(undefined);
  };

  /** R-092：一台一码；重复录入同一个码不累加，移除只改这一份未保存的表单。 */
  const addUnitCode = (code: string): void => {
    setTouched(true);
    setValues((old) =>
      old.productUnitCodes.includes(code)
        ? old
        : { ...old, productUnitCodes: [...old.productUnitCodes, code] },
    );
    setErrors((old) =>
      old.productUnitCodes === undefined
        ? old
        : { ...old, productUnitCodes: undefined },
    );
  };
  const removeUnitCode = (code: string): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      productUnitCodes: old.productUnitCodes.filter((one) => one !== code),
    }));
  };

  /**
   * RS-INV-005：扫码录单。命中加一行（已有该物品就数量 +1），批次与单价留空由用户补；
   * 查不到只提示一句话，不改单据。查询走按条码/编码精确匹配的物品窄读。
   */
  const scanItem = async (code: string): Promise<void> => {
    try {
      const result = await api.request<{ item: { id: string } }>({
        path: `items/lookup?code=${encodeURIComponent(code)}`,
      });
      const itemId = result.item.id;
      setTouched(true);
      setValues((old) => {
        const at = old.lines.findIndex((line) => line.itemId === itemId);
        if (at >= 0) {
          const quantity = (parseQty(old.lines[at]?.qty ?? '') ?? 0) + 1;
          return {
            ...old,
            lines: old.lines.map((line, index) =>
              index === at ? { ...line, qty: String(quantity) } : line,
            ),
          };
        }
        return {
          ...old,
          lines: [
            ...old.lines,
            { ...emptyLine(), itemId, qty: '1', taxRate: defaultTaxRate },
          ],
        };
      });
    } catch (error) {
      toaster.show({ type: 'error', title: errorText(error, t) });
    }
  };

  const validateForSubmit = (): FieldErrors => {
    let found = validateDocForm(values, t);
    // R-155 S4：只在表单里已经录了单台码时校验码数 = 明细合计；不带码就不带键，
    // 服务端不校验单台码（与服务端口径一致）。
    if (
      def.kind === 'in' &&
      values.reason === 'production_receipt' &&
      values.productUnitCodes.length > 0
    ) {
      const total = values.lines.reduce(
        (sum, line) => sum + (parseQty(line.qty) ?? 0),
        0,
      );
      if (values.productUnitCodes.length !== total) {
        found = {
          ...found,
          productUnitCodes: t('stockDocs.errors.unitQtyMismatch', {
            codes: values.productUnitCodes.length,
            qty: total,
          }),
        };
      }
    }
    return found;
  };

  const serverFieldErrors = (cause: unknown): FieldErrors => {
    if (!(cause instanceof ApiClientError)) return {};
    const message = stockDocErrorText(cause, t);
    if (cause.reason === 'STOCK_DOC_NO_REQUIRED' || cause.reason === 'STOCK_DOC_NO_TAKEN')
      return { docNo: message };
    if (cause.reason !== 'STOCK_SOURCE_QTY_EXCEEDS') return {};
    const payload = cause.payload;
    const body = payload !== null && typeof payload === 'object'
      ? (payload as { error?: unknown }).error
      : undefined;
    const metadata = body !== null && typeof body === 'object'
      ? (body as { metadata?: unknown }).metadata
      : undefined;
    const itemId = metadata !== null && typeof metadata === 'object'
      ? (metadata as { reason?: unknown }).reason
      : undefined;
    if (typeof itemId !== 'string') return {};
    const index = values.lines.findIndex((line) => line.itemId === itemId);
    return index < 0 ? {} : { [`line.${index}.qty`]: message };
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy || !canPick) return;
    const found = validateForSubmit();
    setErrors(() => found);
    if (Object.values(found).some(Boolean)) {
      focusErrors(found);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const body = inputOf(values, selectable);
      const saved =
        doc === undefined
          ? await client.create({ docType: def.kind, ...body })
          : await client.update(doc.id, body);
      toaster.show({ type: 'success', title: t('stockDocs.savedToast') });
      setSaved(true);
      if (doc === undefined && continuous) {
        // R-071 条目 7：连续新建留在本页，换一张干净的表单；
        // 单据类型（本页固定）、仓库（取上一张第一行的仓库）与经办人保留。
        const warehouseId = values.lines[0]?.warehouseId ?? '';
        const fresh = emptyForm(values.reason);
        setValues({
          ...fresh,
          handlerUserId: values.handlerUserId,
          lines: [{ ...emptyLine(), warehouseId }],
        });
        setErrors({});
        setTouched(false);
        setSaved(false);
        return;
      }
      // 先放行这一次的离开，再导航；否则表单还认为有未保存的更改。
      leave.allow();
      // 保存成功：到这张单的页面，地址栏里列表的搜索与筛选带过去。
      await navigate(
        {
          pathname: `${def.base}/${encodeURIComponent(saved.id)}`,
          search: location.search,
        },
        { replace: true },
      );
    } catch (next) {
      setError(stockDocErrorText(next, t));
      const fieldErrors = serverFieldErrors(next);
      setErrors(fieldErrors);
      focusErrors(fieldErrors);
    } finally {
      setBusy(false);
    }
  };

  /** R-119 第二片：新建手工其他出库时保存并直接提交审批，落到详情看审批状态。 */
  const onSubmitApproval = async (): Promise<void> => {
    if (busy || !canPick || doc !== undefined) return;
    const found = validateForSubmit();
    setErrors(() => found);
    if (Object.values(found).some(Boolean)) {
      focusErrors(found);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const body = inputOf(values, selectable);
      const saved = await client.create({ docType: def.kind, ...body });
      setSaved(true);
      try {
        const submitted = await client.submitApproval(saved.id);
        toaster.show({
          type: 'success',
          title: t('stockDocs.approval.submittedToast'),
        });
        leave.allow();
        await navigate(
          {
            pathname: `${def.base}/${encodeURIComponent(submitted.id)}`,
            search: location.search,
          },
          { replace: true },
        );
      } catch (submitError) {
        toaster.show({ type: 'error', title: errorText(submitError, t) });
        leave.allow();
        await navigate(
          {
            pathname: `${def.base}/${encodeURIComponent(saved.id)}`,
            search: location.search,
          },
          { replace: true },
        );
      }
    } catch (next) {
      setError(stockDocErrorText(next, t));
      const fieldErrors = serverFieldErrors(next);
      setErrors(fieldErrors);
      focusErrors(fieldErrors);
    } finally {
      setBusy(false);
    }
  };

  // 已保存的行可能引用着停用的物料或仓库：留在清单里，这一行才显示得出名字。
  const activeItems = itemsWithPrefill.filter((item) => item.status === 'active');
  const usedItems = values.lines.flatMap((line) => {
    const item = itemOf(line.itemId);
    return item && item.status !== 'active' ? [item] : [];
  });
  const itemOptions = [...new Map([...usedItems, ...activeItems].map((item) => [item.id, item])).values()].map(
    (item) => ({ value: item.id, label: itemLabel(item) }),
  );
  const activeWarehouses = warehousesWithImported.filter((one) => one.status === 'active');
  const usedWarehouses = values.lines.flatMap((line) => {
    const one = warehouseOf(line.warehouseId);
    return one && one.status !== 'active' ? [one] : [];
  });
  const warehouseOptions = [
    ...new Map([...usedWarehouses, ...activeWarehouses].map((one) => [one.id, one])).values(),
  ].map((one) => ({ value: one.id, label: one.name }));
  const reasonOptions = def.reasons.map((reason) => ({
    value: reason,
    label: t(`stockDocs.reasons.${reason}`),
  }));
  const idOf = (key: string): string => `${formId}-${key}`;
  // 原因判侧，与服务端 partner-refs 同一份映射；无侧的原因不让带往来单位。
  const partnerSide = partnerSideOfReason(values.reason);
  // 标签与占位都从原因判出的这一侧取，不再按单据方向：采购退货、其他出库是出库但对方是供应商。
  const partnerLabel =
    partnerSide === 'suppliers'
      ? t('partners.kind.supplier')
      : partnerSide === 'customers'
        ? t('partners.kind.customer')
        : '';
  const partnerPlaceholder =
    partnerSide === 'suppliers'
      ? t('erp.partyPick.supplier')
      : partnerSide === 'customers'
        ? t('erp.partyPick.customer')
        : '';
  const showHand = def.kind === 'out';
  const approvalEligible =
    doc === undefined &&
    def.kind === 'out' &&
    values.reason === 'other_out' &&
    canSubmitApproval;
  const closeTo = doc
    ? { pathname: `${def.base}/${encodeURIComponent(doc.id)}`, search: location.search }
    : { pathname: def.base, search: location.search };

  return (
    <DocumentPage
      title={title}
      status={
        error ? (
          <DocumentStatusBar tone='destructive'>
            <span role='alert'>{error}</span>
          </DocumentStatusBar>
        ) : (
          <DocumentStatusBar>
            {doc
              ? t('stockDocs.editDescription', { docNo: doc.docNo })
              : t(`stockDocs.${def.words}.formDescription`)}
          </DocumentStatusBar>
        )
      }
      actions={
        <>
          <Button
            variant='outline'
            disabled={busy}
            onClick={() => void navigate(closeTo, { replace: true })}
          >
            {t('stockDocs.cancel')}
          </Button>
          {approvalEligible ? (
            <PendingButton
              type='button'
              lockGroup={formId}
              busy={busy}
              action='submit'
              disabled={!canPick}
              onClick={() => void onSubmitApproval()}
            >
              {t('stockDocs.approval.submit')}
            </PendingButton>
          ) : null}
          <PendingButton
            type='submit'
            form={formId}
            lockGroup={formId}
            busy={busy}
            action='save'
            variant={approvalEligible ? 'outline' : 'default'}
            disabled={!canPick}
          >
            {t('stockDocs.saveDraft')}
          </PendingButton>
        </>
      }
    >
      <FeedbackForm
        id={formId}
        onSubmit={(event) => void onSubmit(event)}
        values={() => values}
        savedValues={initial}
        className='flex flex-col gap-6'
      >
        {!canPick ? (
          <Alert variant='destructive'>
            <AlertDescription>{t('stockDocs.lookupDenied')}</AlertDescription>
          </Alert>
        ) : null}
        {doc === undefined ? (
          <label className='flex items-center gap-2 text-sm'>
            <Checkbox
              aria-label={t('stockDocs.fields.continuousCreate')}
              checked={continuous}
              onCheckedChange={(next) => setContinuous(next === true)}
            />
            {t('stockDocs.fields.continuousCreate')}
          </label>
        ) : null}
        {/* RS-INV-002：默认用系统编号；取消勾选才出现手填单号框。 */}
        {doc === undefined ? (
          <label className='flex items-center gap-2 text-sm'>
            <Checkbox
              aria-label={t('stockDocs.fields.useSystemNumber')}
              checked={values.useSystemNumber}
              onCheckedChange={(next) => {
                setValues((old) => ({
                  ...old,
                  useSystemNumber: next === true,
                  ...(next === true ? { docNo: '' } : {}),
                }));
                setErrors((old) => old.docNo === undefined ? old : { ...old, docNo: undefined });
                setError(undefined);
              }}
            />
            {t('stockDocs.fields.useSystemNumber')}
          </label>
        ) : null}
        <DocumentSection title={t('stockDocs.header')}>
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
            <DocField
              id={idOf('reason')}
              label={t('stockDocs.fields.reason')}
              required
              error={errors.reason}
            >
              <Select
                items={reasonOptions}
                value={values.reason}
                onValueChange={(next) => {
                  setTouched(true);
                  const reason = String(next) as DocFormValues['reason'];
                  setValues((old) => ({
                    ...old,
                    reason,
                    // 换原因就是换了一次往来单位：上一家带出的联系人、电话、地址一并清掉。
                    // 同侧换原因也要清，只清 id 会留下上一家的交货地址。
                    partnerId: '',
                    contactName: '',
                    contactPhone: '',
                    deliveryAddress: '',
                  }));
                  setErrors((old) => old.reason === undefined ? old : { ...old, reason: undefined });
                  setError(undefined);
                }}
              >
                <SelectTrigger id={idOf('reason')} className='w-full' aria-invalid={Boolean(errors.reason)}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {reasonOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </DocField>
            <DocField
              id={idOf('docDate')}
              label={t(`stockDocs.${def.words}.docDate`)}
            >
              <DateField
                id={idOf('docDate')}
                value={values.docDate}
                onChange={(next) => setHeader('docDate', next)}
              />
            </DocField>
            {doc === undefined && !values.useSystemNumber ? (
              <DocField
                id={idOf('docNo')}
                label={t('stockDocs.fields.docNo')}
                required
                error={errors.docNo}
              >
                <Input
                  id={idOf('docNo')}
                  autoComplete='off'
                  maxLength={64}
                  aria-invalid={Boolean(errors.docNo)}
                  value={values.docNo}
                  onChange={(event) => setHeader('docNo', event.target.value)}
                />
              </DocField>
            ) : null}
            {partnerSide !== null ? (
              <DocField
                id={idOf('partnerId')}
                label={partnerLabel}
              >
                <PartnerSearchSelect
                  id={idOf('partnerId')}
                  kind={partnerSide === 'suppliers' ? 'supplier' : 'customer'}
                  value={values.partnerId}
                  onChange={choosePartner}
                  labels={{
                    ...archiveSelectLabels(t, partnerLabel),
                    placeholder: partnerPlaceholder,
                  }}
                />
              </DocField>
            ) : null}
            <DocField
              id={idOf('contactName')}
              label={t('stockDocs.fields.contactName')}
            >
              <Input
                id={idOf('contactName')}
                autoComplete='off'
                maxLength={128}
                value={values.contactName}
                onChange={(event) => setHeader('contactName', event.target.value)}
              />
            </DocField>
            <DocField
              id={idOf('contactPhone')}
              label={t('stockDocs.fields.contactPhone')}
            >
              <Input
                id={idOf('contactPhone')}
                autoComplete='off'
                maxLength={64}
                value={values.contactPhone}
                onChange={(event) => setHeader('contactPhone', event.target.value)}
              />
            </DocField>
            <DocField
              id={idOf('deliveryAddress')}
              label={t('stockDocs.fields.deliveryAddress')}
              className='sm:col-span-2 xl:col-span-1'
            >
              <Input
                id={idOf('deliveryAddress')}
                autoComplete='off'
                maxLength={512}
                value={values.deliveryAddress}
                onChange={(event) => setHeader('deliveryAddress', event.target.value)}
              />
            </DocField>
            {def.kind === 'out' ? (
              <>
                <DocField
                  id={idOf('customerOrderNo')}
                  label={t('stockDocs.fields.customerOrderNo')}
                >
                  <Input
                    id={idOf('customerOrderNo')}
                    autoComplete='off'
                    maxLength={64}
                    value={values.customerOrderNo}
                    onChange={(event) => setHeader('customerOrderNo', event.target.value)}
                  />
                </DocField>
                {/* R-071 条目 3：出库单表头的物流与销售方；修订本上「销售方」不是往来档案。 */}
                <DocField
                  id={idOf('logisticsCompany')}
                  label={t('stockDocs.fields.logisticsCompany')}
                >
                  <Input
                    id={idOf('logisticsCompany')}
                    autoComplete='off'
                    maxLength={128}
                    value={values.logisticsCompany}
                    onChange={(event) => setHeader('logisticsCompany', event.target.value)}
                  />
                </DocField>
                <DocField
                  id={idOf('logisticsNo')}
                  label={t('stockDocs.fields.logisticsNo')}
                >
                  <Input
                    id={idOf('logisticsNo')}
                    autoComplete='off'
                    maxLength={64}
                    value={values.logisticsNo}
                    onChange={(event) => setHeader('logisticsNo', event.target.value)}
                  />
                </DocField>
                <DocField
                  id={idOf('sellerName')}
                  label={t('stockDocs.fields.sellerName')}
                >
                  <Input
                    id={idOf('sellerName')}
                    autoComplete='off'
                    maxLength={128}
                    value={values.sellerName}
                    onChange={(event) => setHeader('sellerName', event.target.value)}
                  />
                </DocField>
                <DocField
                  id={idOf('salespersonUserId')}
                  label={t('stockDocs.fields.salesperson')}
                >
                  <PersonSelect
                    id={idOf('salespersonUserId')}
                    value={values.salespersonUserId}
                    onChange={(value) => setHeader('salespersonUserId', value)}
                    selected={doc?.salesperson ?? null}
                    enabled={personOptionsEnabled}
                    labels={personSelectLabels(t, t('stockDocs.fields.salesperson'))}
                  />
                </DocField>
              </>
            ) : null}
            <DocField
              id={idOf('projectCode')}
              label={t('stockDocs.fields.project')}
            >
              <Select
                items={dictChoices(projects)}
                value={values.projectCode || null}
                onValueChange={(next) => setHeader('projectCode', next ?? '')}
              >
                <SelectTrigger id={idOf('projectCode')} className='w-full'>
                  <SelectValue placeholder={t('orderDocs.form.choose')} />
                </SelectTrigger>
                <SelectContent>
                  {dictChoices(projects).map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </DocField>
            <DocField
              id={idOf('handlerUserId')}
              label={t('stockDocs.fields.handler')}
            >
              <PersonSelect
                id={idOf('handlerUserId')}
                value={values.handlerUserId}
                onChange={(value) => setHeader('handlerUserId', value)}
                selected={doc?.handler ?? null}
                enabled={personOptionsEnabled}
                labels={personSelectLabels(t, t('stockDocs.fields.handler'))}
              />
            </DocField>
            {values.reason === 'internal_use' ? (
              <>
                <DocField
                  id={idOf('takerDepartmentId')}
                  label={t('stockDocs.fields.takerDepartment')}
                  required
                  error={errors.takerDepartmentId}
                >
                  <Select
                    items={departmentItems}
                    value={values.takerDepartmentId || null}
                    onValueChange={(next) => setHeader('takerDepartmentId', next ?? '')}
                  >
                    <SelectTrigger
                      id={idOf('takerDepartmentId')}
                      className='w-full'
                      aria-invalid={Boolean(errors.takerDepartmentId)}
                    >
                      <SelectValue placeholder={t('orderDocs.form.choose')} />
                    </SelectTrigger>
                    <SelectContent>
                      {departmentItems.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </DocField>
                <DocField
                  id={idOf('takerUserId')}
                  label={t('stockDocs.fields.taker')}
                  required
                  error={errors.takerUserId}
                >
                  <PersonSelect
                    id={idOf('takerUserId')}
                    value={values.takerUserId}
                    onChange={(value) => setHeader('takerUserId', value)}
                    selected={doc?.taker ?? null}
                    enabled={personOptionsEnabled}
                    labels={personSelectLabels(t, t('stockDocs.fields.taker'))}
                  />
                </DocField>
              </>
            ) : null}
            <DocField
              id={idOf('discountAmount')}
              label={t('orderDocs.fields.discountAmount')}
              error={errors.discountAmount}
            >
              <AmountField
                id={idOf('discountAmount')}
                label={t('orderDocs.fields.discountAmount')}
                min={0}
                value={values.discountAmount}
                onChange={(value) => setHeader('discountAmount', value)}
              />
            </DocField>
            <Field>
              <FieldLabel>{t('stockDocs.fields.source')}</FieldLabel>
              {/* 来源由订单那一头生成时才有，这里不改。 */}
              <div className='flex min-h-8 items-center rounded-lg border border-border bg-muted/50 px-2.5 text-sm'>
                {values.sourceType
                  ? t(`stockDocs.source.${values.sourceType}`)
                  : t('stockDocs.source.manual')}
              </div>
            </Field>
            <DocField
              id={idOf('remark')}
              label={t('erp.fields.note')}
              error={errors.remark}
              className='sm:col-span-2 xl:col-span-1'
            >
              <Textarea
                id={idOf('remark')}
                maxLength={1000}
                aria-invalid={Boolean(errors.remark)}
                value={values.remark}
                onChange={(event) => {
                  setTouched(true);
                  setValues((old) => ({ ...old, remark: event.target.value }));
                }}
              />
            </DocField>
          </div>
        </DocumentSection>
        <DocumentSection title={t('stockDocs.lines')}>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <p className='text-sm text-muted-foreground'>
              {t('stockDocs.lineCount', { lines: values.lines.length })}
            </p>
            <div className='flex flex-wrap gap-2'>
              {/* RS-INV-006：从文件导入明细把解析后的行填进当前表单（服务端回 id），
                  有建单权限就能用；整单导入仍保留，只有 root 能进，只在新建页露出。 */}
              {doc === undefined ? (
                <ImportFileButton
                  importLabel={t('stockDocs.importLines')}
                  templateLabel={t('stockDocs.importLinesTemplate')}
                  templateHref={resolveAssetUrl('/import-samples/stockDocLines.csv')}
                  templateFilename='stockDocLines.csv'
                  disabled={busy || importing}
                  onFile={(file) => void importLines(file)}
                />
              ) : null}
              {doc === undefined && wholeDocAccess.can ? (
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  onClick={() => void navigate(importLinesPath)}
                >
                  <UploadIcon data-icon='inline-start' aria-hidden='true' />
                  {t('stockDocs.importWholeDoc')}
                </Button>
              ) : null}
              {canPickOrder ? (
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  onClick={() => setPicking(true)}
                >
                  {t(
                    def.kind === 'in'
                      ? 'stockDocs.pickPurchaseOrder'
                      : 'stockDocs.pickSalesOrder',
                  )}
                </Button>
              ) : null}
              {def.kind === 'in' &&
              values.reason === 'purchase_receipt' &&
              canPickInspection ? (
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  onClick={() => setPickingInspection(true)}
                >
                  {t('stockDocs.pickInspection')}
                </Button>
              ) : null}
              {def.kind === 'in' &&
              values.reason === 'production_receipt' &&
              canPickFqc ? (
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  onClick={() => setPickingFqc(true)}
                >
                  <ClipboardCheckIcon data-icon='inline-start' aria-hidden='true' />
                  {t('stockDocs.pickWorkOrder')}
                </Button>
              ) : null}
            </div>
          </div>
          {errors.lines ? (
            <p id={`${formId}-lines-error`} tabIndex={-1} role='alert' className='text-sm text-destructive'>
              {errors.lines}
            </p>
          ) : null}
          {/* RS-INV-005：入库单新建页的扫码录单；没有 items.view 不画，编辑旧单也不画。 */}
          {doc === undefined && def.kind === 'in' && canScanItems ? (
            <ScanField
              label={t('stockDocs.scan.label')}
              placeholder={t('stockDocs.scan.placeholder')}
              actionLabel={t('stockDocs.scan.action')}
              disabled={busy}
              onCode={(code) => void scanItem(code)}
            />
          ) : null}
          <div data-slot='detail-lines-table'
          className='overflow-x-auto rounded-lg border border-border'>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className='w-12'>#</TableHead>
                  <TableHead>
                    {t('stockDocs.columns.item')}
                    <span aria-hidden='true' className='text-destructive'>
                      *
                    </span>
                  </TableHead>
                  <TableHead>
                    {t('stockDocs.columns.warehouse')}
                    <span aria-hidden='true' className='text-destructive'>
                      *
                    </span>
                  </TableHead>
                  <TableHead>{t('stockDocs.columns.batch')}</TableHead>
                  {priceView ? (
                    <>
                      <TableHead>{t('stockDocs.columns.taxIncludedPrice')}</TableHead>
                      <TableHead>{t('stockDocs.columns.taxExcludedPrice')}</TableHead>
                    </>
                  ) : null}
                  <TableHead>{t('stockDocs.columns.unit')}</TableHead>
                  <TableHead className='text-right'>
                    {t('stockDocs.columns.qty')}
                    <span aria-hidden='true' className='text-destructive'>
                      *
                    </span>
                  </TableHead>
                  <TableHead>{t('stockDocs.columns.unitRelation')}</TableHead>
                  <TableHead>{t('stockDocs.columns.baseQty')}</TableHead>
                  <TableHead>{t('stockDocs.columns.auxUnit')}</TableHead>
                  <TableHead>{t('stockDocs.columns.taxRate')}</TableHead>
                  <TableHead>{t('stockDocs.columns.productionDate')}</TableHead>
                  <TableHead>{t('stockDocs.columns.expiryDate')}</TableHead>
                  <TableHead>{t('erp.fields.note')}</TableHead>
                  {showHand ? (
                    <TableHead className='text-right'>
                      {t('stockDocs.columns.onHand')}
                    </TableHead>
                  ) : null}
                  <TableHead className='w-12'>
                    <span className='sr-only'>{t('erp.fields.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {values.lines.map((line, index) => {
                  const row = index + 1;
                  const prefix = `line.${index}.`;
                  const item = itemOf(line.itemId);
                  const stock =
                    showHand && line.itemId && line.warehouseId
                      ? hand.stock?.[stockKey({ ...line, batchNo: line.batchNo.trim() })]
                      : undefined;
                  const qty = Number(line.qty);
                  return (
                    <TableRow key={line.key}>
                      <TableCell data-label={''} className='text-muted-foreground tabular-nums'>
                        {row}
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.item')}>
                        <LineSelect
                          id={idOf(`${prefix}itemId`)}
                          label={t('stockDocs.lineItem', { row })}
                          placeholder={t('stockDocs.pickItem')}
                          value={line.itemId}
                          options={itemOptions}
                          invalid={Boolean(errors[`${prefix}itemId`])}
                          disabled={!canPick}
                          onChange={(value) => setLine(index, 'itemId', value)}
                        />
                        <LineError controlId={idOf(`${prefix}itemId`)} message={errors[`${prefix}itemId`]} />
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.warehouse')}>
                        <LineSelect
                          id={idOf(`${prefix}warehouseId`)}
                          label={t('stockDocs.lineWarehouse', { row })}
                          placeholder={t('stockDocs.pickWarehouse')}
                          value={line.warehouseId}
                          options={warehouseOptions}
                          invalid={Boolean(errors[`${prefix}warehouseId`])}
                          disabled={!canPick}
                          onChange={(value) => setLine(index, 'warehouseId', value)}
                        />
                        <LineError controlId={idOf(`${prefix}warehouseId`)} message={errors[`${prefix}warehouseId`]} />
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.batch')}>
                        <Input
                          id={idOf(`${prefix}batchNo`)}
                          maxLength={64}
                          aria-label={t('stockDocs.lineBatch', { row })}
                          aria-invalid={Boolean(errors[`${prefix}batchNo`])}
                          placeholder={t('stockDocs.batchPlaceholder')}
                          value={line.batchNo}
                          onChange={(event) =>
                            setLine(index, 'batchNo', event.target.value)
                          }
                        />
                        <LineError controlId={idOf(`${prefix}batchNo`)} message={errors[`${prefix}batchNo`]} />
                      </TableCell>
                      {priceView ? (
                        <>
                          <TableCell data-label={t('stockDocs.columns.taxIncludedPrice')}>
                            <AmountField
                              id={idOf(`${prefix}taxIncludedPrice`)}
                              label={t('stockDocs.lineTaxIncludedPrice', { row })}
                              className={cn(NUMBER)}
                              min={0}
                              precision={4}
                              value={line.taxIncludedPrice}
                              onChange={(value) => setLine(index, 'taxIncludedPrice', value)}
                            />
                            <LineError controlId={idOf(`${prefix}taxIncludedPrice`)} message={errors[`${prefix}taxIncludedPrice`]} />
                          </TableCell>
                          <TableCell data-label={t('stockDocs.columns.taxExcludedPrice')}>
                            <AmountField
                              id={idOf(`${prefix}taxExcludedPrice`)}
                              label={t('stockDocs.lineTaxExcludedPrice', { row })}
                              className={cn(NUMBER)}
                              min={0}
                              precision={4}
                              value={line.taxExcludedPrice}
                              onChange={(value) => setLine(index, 'taxExcludedPrice', value)}
                            />
                            <LineError controlId={idOf(`${prefix}taxExcludedPrice`)} message={errors[`${prefix}taxExcludedPrice`]} />
                          </TableCell>
                        </>
                      ) : null}
                      <TableCell data-label={t('stockDocs.columns.unit')} className='text-muted-foreground'>
                        {item?.unitCode ? unitName(dictionaries.data, item.unitCode) : DASH}
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.qty')}>
                        <NumberField
                          id={idOf(`${prefix}qty`)}
                          label={t('stockDocs.lineQty', { row })}
                          className={cn('w-28 text-right', NUMBER)}
                          min={0}
                          step={1}
                          unit={item?.unitCode ? unitName(dictionaries.data, item.unitCode) : undefined}
                          value={line.qty}
                          onChange={(value) => setLine(index, 'qty', value)}
                        />
                        <LineError controlId={idOf(`${prefix}qty`)} message={errors[`${prefix}qty`]} />
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.unitRelation')}>
                        <Input
                          id={idOf(`${prefix}unitRelation`)}
                          maxLength={32}
                          aria-label={t('stockDocs.lineUnitRelation', { row })}
                          aria-invalid={Boolean(errors[`${prefix}unitRelation`])}
                          value={line.unitRelation}
                          onChange={(event) =>
                            setLine(index, 'unitRelation', event.target.value)
                          }
                        />
                        <LineError controlId={idOf(`${prefix}unitRelation`)} message={errors[`${prefix}unitRelation`]} />
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.baseQty')}>
                        <NumberField
                          id={idOf(`${prefix}baseQty`)}
                          label={t('stockDocs.lineBaseQty', { row })}
                          className={cn('w-28 text-right', NUMBER)}
                          min={0}
                          step={1}
                          precision={4}
                          value={line.baseQty}
                          onChange={(value) => setLine(index, 'baseQty', value)}
                        />
                        <LineError controlId={idOf(`${prefix}baseQty`)} message={errors[`${prefix}baseQty`]} />
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.auxUnit')}>
                        <Input
                          id={idOf(`${prefix}auxUnit`)}
                          maxLength={32}
                          aria-label={t('stockDocs.lineAuxUnit', { row })}
                          aria-invalid={Boolean(errors[`${prefix}auxUnit`])}
                          value={line.auxUnit}
                          onChange={(event) =>
                            setLine(index, 'auxUnit', event.target.value)
                          }
                        />
                        <LineError controlId={idOf(`${prefix}auxUnit`)} message={errors[`${prefix}auxUnit`]} />
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.taxRate')}>
                        <TaxRateField
                          id={idOf(`${prefix}taxRate`)}
                          label={t('stockDocs.lineTaxRate', { row })}
                          className={cn(NUMBER)}
                          value={line.taxRate}
                          onChange={(value) => setLine(index, 'taxRate', value)}
                          choices={taxRateChoices}
                          error={errors[`${prefix}taxRate`]}
                          rangeError={t('orderDocs.errors.taxRateInvalid')}
                        />
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.productionDate')}>
                        <DateField
                          id={idOf(`${prefix}productionDate`)}
                          ariaLabel={t('stockDocs.lineProductionDate', { row })}
                          invalid={Boolean(errors[`${prefix}productionDate`])}
                          value={line.productionDate}
                          onChange={(next) => setLine(index, 'productionDate', next)}
                        />
                        <LineError controlId={idOf(`${prefix}productionDate`)} message={errors[`${prefix}productionDate`]} />
                      </TableCell>
                      <TableCell data-label={t('stockDocs.columns.expiryDate')}>
                        <DateField
                          id={idOf(`${prefix}expiryDate`)}
                          ariaLabel={t('stockDocs.lineExpiryDate', { row })}
                          invalid={Boolean(errors[`${prefix}expiryDate`])}
                          value={line.expiryDate}
                          onChange={(next) => setLine(index, 'expiryDate', next)}
                        />
                        <LineError controlId={idOf(`${prefix}expiryDate`)} message={errors[`${prefix}expiryDate`]} />
                      </TableCell>
                      <TableCell data-label={t('erp.fields.note')}>
                        <Input
                          id={idOf(`${prefix}note`)}
                          maxLength={500}
                          aria-label={t('stockDocs.lineNote', { row })}
                          aria-invalid={Boolean(errors[`${prefix}note`])}
                          value={line.note}
                          onChange={(event) => setLine(index, 'note', event.target.value)}
                        />
                        <LineError controlId={idOf(`${prefix}note`)} message={errors[`${prefix}note`]} />
                      </TableCell>
                      {showHand ? (
                        <TableCell data-label={t('stockDocs.columns.onHand')}>
                          {stock === undefined ? (
                            <span className='text-muted-foreground'>
                              {line.itemId && line.warehouseId
                                ? t('stockDocs.loadingStock')
                                : DASH}
                            </span>
                          ) : (
                            <span
                              className={cn(
                                NUMBER,
                                qty > stock && 'text-destructive',
                              )}
                            >
                              {qty > stock
                                ? t('stockDocs.overBy', {
                                    onHand: formatQty(stock, locale),
                                    over: formatQty(qty - stock, locale),
                                  })
                                : formatQty(stock, locale)}
                            </span>
                          )}
                        </TableCell>
                      ) : null}
                      <TableCell data-label={''}>
                        <Button
                          variant='ghost'
                          disabled={busy}
                          aria-label={t('stockDocs.removeLine', { row })}
                          onClick={() => removeLine(index)}
                        >
                          <XIcon aria-hidden='true' />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <div className='flex flex-wrap items-center gap-3'>
            <Button variant='outline' size='sm' disabled={busy} onClick={addLine}>
              <PlusIcon aria-hidden='true' />
              {t('stockDocs.addLine')}
            </Button>
            <span className='text-sm text-muted-foreground'>
              {t(`stockDocs.${def.words}.formHint`)}
            </span>
          </div>
        </DocumentSection>
        {def.kind === 'in' &&
        values.reason === 'production_receipt' &&
        canPickUnit ? (
          <DocumentSection title={t('stockDocs.productUnits.title')}>
            <div className='flex flex-col gap-3'>
              <p className='text-sm text-muted-foreground'>
                {t('stockDocs.productUnits.hint')}
              </p>
              <div
                id={`${formId}-productUnitCodes`}
                tabIndex={-1}
                className='flex flex-col gap-2'
              >
                <ScanField
                  label={t('stockDocs.productUnits.scanLabel')}
                  placeholder={t('stockDocs.productUnits.placeholder')}
                  actionLabel={t('stockDocs.productUnits.action')}
                  disabled={busy || values.workOrderId === ''}
                  onCode={addUnitCode}
                />
                {values.workOrderId === '' ? (
                  <p role='status' className='text-sm text-muted-foreground'>
                    {t('stockDocs.productUnits.workOrderRequired')}
                  </p>
                ) : null}
                {errors.productUnitCodes ? (
                  <p role='alert' className='text-sm text-destructive'>
                    {errors.productUnitCodes}
                  </p>
                ) : null}
                {values.productUnitCodes.length === 0 ? (
                  <p role='status' className='text-sm text-muted-foreground'>
                    {t('stockDocs.productUnits.empty')}
                  </p>
                ) : (
                  <ul className='flex flex-wrap gap-2'>
                    {values.productUnitCodes.map((code) => (
                      <li
                        key={code}
                        className='flex items-center gap-2 rounded-lg border border-border px-3 py-1 text-sm'
                      >
                        <span className='tabular-nums'>{code}</span>
                        <Button
                          type='button'
                          variant='ghost'
                          size='sm'
                          disabled={busy}
                          aria-label={t('stockDocs.productUnits.remove', {
                            code,
                          })}
                          onClick={() => removeUnitCode(code)}
                        >
                          <XIcon aria-hidden='true' />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className='text-sm text-muted-foreground'>
                  {t('stockDocs.productUnits.count', {
                    count: values.productUnitCodes.length,
                  })}
                </p>
              </div>
            </div>
          </DocumentSection>
        ) : null}
        <DocumentSection title={t('erp.docFiles.title')}>
          <DocFilesPanel
            files={doc?.files ?? []}
            ids={values.fileIds}
            disabled={busy}
            onChange={(fileIds) => setHeader('fileIds', [...fileIds])}
          />
        </DocumentSection>
        <OrderPickerDialog
          def={def}
          open={picking}
          onOpenChange={setPicking}
          onPick={applyOrder}
        />
        {def.kind === 'in' && canPickInspection ? (
          <InspectionPickerDialog
            open={pickingInspection}
            onOpenChange={setPickingInspection}
            onPick={applyInspection}
          />
        ) : null}
        {def.kind === 'in' && canPickFqc ? (
          <FqcPickerDialog
            open={pickingFqc}
            onOpenChange={setPickingFqc}
            onPick={applyFqc}
          />
        ) : null}
        {leave.dialog}
      </FeedbackForm>
    </DocumentPage>
  );
}

/** 子页里的一个可填字段：标签在上面，必填的加星号，错了在下面标出来。 */
function DocField({
  id,
  label,
  required,
  error,
  hint,
  className,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly required?: boolean;
  readonly error?: string;
  readonly hint?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Field className={className} data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>
        {label}
        {required ? (
          <span aria-hidden='true' className='text-destructive'>
            *
          </span>
        ) : null}
      </FieldLabel>
      {children}
      {error ? <LinkedFieldError controlId={id}>{error}</LinkedFieldError> : null}
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
    </Field>
  );
}

/** 明细里的一个下拉：第一项是「请选择」，选它等于没选。 */
function LineSelect({
  id,
  label,
  placeholder,
  value,
  options,
  invalid,
  disabled,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly invalid: boolean;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const items = [{ value: NONE, label: placeholder }, ...options];
  return (
    <Select
      items={items}
      disabled={disabled}
      value={value || NONE}
      onValueChange={(next) =>
        onChange(String(next) === NONE ? '' : String(next))
      }
    >
      <SelectTrigger
        id={id}
        className='w-full min-w-40'
        aria-label={label}
        aria-invalid={invalid}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className={option.value === NONE ? 'text-muted-foreground' : undefined}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function LineError({
  controlId,
  message,
}: {
  readonly controlId: string;
  readonly message: string | undefined;
}): ReactElement | null {
  if (!message) return null;
  return (
    <LinkedFieldError controlId={controlId}>
      <span className='mt-1 text-xs'>{message}</span>
    </LinkedFieldError>
  );
}
