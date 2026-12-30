import {
  ApiClientError,
  resolveAssetUrl,
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useCallback,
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
  useSearchParams,
} from 'react-router';

import { AmountField } from '#components/erp/amount-field';
import { ContinueCreate } from '#components/erp/continue-create';
import { DateField } from '#components/erp/date-field';
import {
  DataSelectDialog,
  type DataSelectColumn,
  type DataSelectPage,
  type DataSelectQuery,
} from '#components/erp/data-select-dialog';
import type { ItemOption } from '#components/erp/item-picker-dialog';
import { PartnerPickerDialog } from '#components/erp/partner-picker-dialog';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { DetailSection } from '#components/erp/detail';
import type { FieldErrors } from '#components/erp/form-dialog';
import { useBlurValidation } from '#components/erp/use-blur-validation';
import { useValidationFocus } from '#components/erp/use-validation-focus';
import { ImportFileButton } from '#components/erp/import-file-button';
import { errorText } from '#components/erp/messages';
import { PersonSelectField } from '#components/erp/page-fields';
import {
  defaultDictRate,
  dictChoices,
  taxRateChoices,
  useDictEntries,
  type DictEntry,
  type OptionChoice,
} from '#components/erp/options';
import { partyAutofillOf, partyDetailPath, partyOptionsPath } from '#components/erp/party-detail';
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
import { usePrefillItem } from '#hooks/use-prefill-item';
import { ScanField } from '#components/erp/scan-field';

import { OrdersClient, type Order, type PurchaseOption } from './client.js';
import { useOrder } from './record.js';
import { PageField, SelectField } from './fields.js';
import { ORDER_LIST_KEYS, SALES, type OrderKindDef } from './kinds.js';
import { LinesEditor } from './lines-editor.js';
import { PurchaseFromSalesDialog } from './purchase-from-sales-picker.js';
import {
  emptyOrderForm,
  hasPriceWithoutTaxRate,
  newLine,
  orderFieldErrors,
  orderFormOf,
  orderInputOf,
  validateOrderDraft,
  validateOrderForSubmit,
  withDefaultTaxRate,
  type LineDraft,
  type OrderFormValues,
} from './model.js';
import {
  useReferencePage,
  type Choice,
  type Item,
  type PartnerOption,
  type WarehouseOption,
} from './reference.js';

/**
 * 新建与编辑订单（`/purchase-orders/new`、`/purchase-orders/:id/edit`）：盖在列表上的子页
 * （《基座ERP前端设计》2.4）。波 0 加片把表头的仓库、联系人、交货地址、结算方式、项目、
 * 经办人、优惠金额与附件，明细的交期、税率、两套单价与行备注补齐。
 * 金额由服务端算，页面只录原始输入；没有 `viewPrice` 时不画价格与金额列。
 * 只有草稿能改：读出来已经不是草稿时只给一句说明，不画表单。
 */
export function OrderFormPage({
  def,
  editing,
}: {
  readonly def: OrderKindDef;
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const { session } = useAuthentication();
  const params = useParams();
  const location = useLocation();
  // RS-ITM-015：物品详情的开单按钮把物品 id 放在 query 上；编辑页不接受这个参数。
  const [searchParams] = useSearchParams();
  const prefillItemId = editing ? '' : (searchParams.get('itemId') ?? '');
  const orderId = editing ? (params[def.param] ?? '') : '';
  const client = useMemo(() => new OrdersClient(api, def), [api, def]);
  const view = useCan({ resource: def.resource, action: 'view' });
  const create = useCan({ resource: def.resource, action: 'create' });
  const update = useCan({ resource: def.resource, action: 'update' });
  const allowed = editing ? update.can : create.can;
  // R-021 条目 11：「复制」在新建页带 `?copyFrom=<订单 id>`：读原单，只把表头与
  // 明细的**原始输入**带进一张新草稿；附件、入库 / 到票 / 付款都是别的表或附件列，
  // 不跟着搬（复制的是采购申请，不是历史记录）。编辑态忽略这个参数。
  const copyFromId = editing ? '' : (new URLSearchParams(location.search).get('copyFrom') ?? '');
  const copyRecord = useOrder(def, copyFromId, copyFromId !== '' && view.can);
  const pending = editing
    ? update.isPending || view.isPending
    : create.isPending || (copyFromId !== '' && (view.isPending || copyRecord.loading));
  const itemsView = useCan({
    resource: { type: 'composite', id: 'items' },
    action: 'view',
  });
  // 没有 items.view 就不发这条查询；查不到物品时 hook 返回 undefined，下面照常开空表。
  const prefillItem = usePrefillItem(prefillItemId, itemsView.can && !editing);
  const partnerView = useCan({
    resource: def.partnerResource,
    action: 'view',
  });
  const warehouseView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'warehouseView',
  });
  const dictView = useCan({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'view',
  });
  const optionsView = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const record = useOrder(def, orderId, editing && view.can);
  const items = useReferencePage<Item>('items', itemsView.can);
  const partners = useReferencePage<PartnerOption>(
    partyOptionsPath(def.partnerKind),
    partnerView.can,
  );
  const warehouses = useReferencePage<WarehouseOption>(
    'warehouses?status=active',
    warehouseView.can,
  );
  const settlements = useDictEntries('settlement', dictView.can);
  const projects = useDictEntries('project', dictView.can);
  const taxRates = useDictEntries('tax_rate', dictView.can);
  // RS-SAL-004：销售方下拉取业务字典，不预录值；采购侧不读这本字典。
  const salesParties = useDictEntries('sales_party', def.id === 'sales' && dictView.can);
  // 采购侧交付地址的预设：dictType 已建但不预录值，空字典时表单给提示、字段仍可手输。
  const deliveryAddresses = useDictEntries('delivery_address', dictView.can);
  const defaultTaxRate = defaultDictRate(taxRates.items);
  const order = record.data;

  const owner = useResolvedPath(editing ? '../..' : '..').pathname;
  const listLevel = {
    label: t(`navigation.${def.l}`),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, ORDER_LIST_KEYS),
    },
  };
  const title = editing ? t(`${def.l}.editTitle`) : t(`${def.l}.newTitle`);
  // 面包屑：采购订单 › 单号 › 编辑采购订单；读不到时记录那一级用「采购订单详情」。
  usePageBreadcrumb(
    editing
      ? [
          listLevel,
          { label: order?.orderNo ?? t(`${def.l}.detailTitle`) },
          { label: title },
        ]
      : [listLevel, { label: title }],
  );
  const description = editing
    ? t(`${def.l}.editDescription`, { orderNo: order?.orderNo ?? '' })
    : t(`${def.l}.newDescription`);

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
  if (editing && order === undefined)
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
  // 已经提交的单不能再改（服务端也会拒，`ORDER_NOT_DRAFT`）。
  if (order && order.status !== 'draft')
    return (
      <FormShell title={title} description={description}>
        <Alert>
          <AlertDescription>{t('orderDocs.form.notDraft')}</AlertDescription>
        </Alert>
      </FormShell>
    );
  return (
    <OrderForm
      key={order?.updatedAt ?? copyRecord.data?.updatedAt}
      def={def}
      client={client}
      prefillItem={prefillItem}
      initial={
        order
          ? orderFormOf(order, defaultTaxRate)
          : copyRecord.data
            // 复制只搬表头与明细的原始输入；原单的附件不跟到新草稿。
            ? { ...orderFormOf(copyRecord.data), fileIds: [] }
            : emptyOrderForm()
      }
      order={order}
      // RS-SAL-003：只有销售订单新建页、且有 items.view 的会话才画扫码框。
      canScanItems={def.id === 'sales' && order === undefined && itemsView.can}
      // RS-SAL-007 / RS-PUR-017：新建页、且持有这张单的 create 就能批量导入。
      canImportLines={order === undefined && create.can}
      items={items.items}
      partners={partners.items}
      warehouses={warehouses.items}
      settlements={settlements.items}
      projects={projects.items}
      salesParties={salesParties.items}
      deliveryAddresses={deliveryAddresses.items}
      currentUser={session?.user}
      personOptionsEnabled={optionsView.can}
      defaultTaxRate={defaultTaxRate}
      taxRateChoices={taxRateChoices(taxRates.items)}
      onNotDraft={record.reload}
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

/** RS-SAL-007 / RS-PUR-017：解析行端点的响应；items 与 GET items 的形状一致，直接并进显示列表。 */
interface LinePreviewResponse {
  readonly preview?: {
    readonly rows: readonly {
      readonly row: number;
      readonly values: Readonly<Record<string, string>>;
      readonly ids: Readonly<Record<string, string>>;
      readonly issues: readonly ImportIssue[];
    }[];
    readonly items: readonly Item[];
  };
}
interface ImportIssue {
  readonly row: number;
  readonly code: string;
  readonly message: string;
}

/** 一行什么都没填（默认税率不算内容）：导入前让位给文件里的行。 */
const isBlankLine = (line: LineDraft): boolean =>
  line.itemId === '' &&
  line.qty.trim() === '' &&
  line.price.trim() === '' &&
  line.taxExcludedPrice.trim() === '' &&
  line.deliveryDate.trim() === '' &&
  line.note.trim() === '';

/** 供应商/客户档案的联系人子表：选单位后默认带主联系人，旁边可换。 */
interface PartnerContact {
  readonly id: string;
  readonly name: string;
  readonly phone: string | null;
  readonly isPrimary: boolean;
}

interface OrderFormProps {
  readonly def: OrderKindDef;
  readonly client: OrdersClient;
  /** RS-ITM-015：`?itemId=` 查到的在用物品；undefined 表示不预填。 */
  readonly prefillItem: Item | undefined;
  readonly initial: OrderFormValues;
  /** 传了就是编辑。 */
  readonly order: Order | undefined;
  /** RS-SAL-003：销售新建页且有 items.view 才画扫码框。 */
  readonly canScanItems: boolean;
  /** RS-SAL-007 / RS-PUR-017：新建页且有导入页权限才画批量导入与模板下载。 */
  readonly canImportLines: boolean;
  readonly items: readonly Item[] | undefined;
  readonly partners: readonly PartnerOption[] | undefined;
  readonly warehouses: readonly WarehouseOption[] | undefined;
  readonly settlements: readonly DictEntry[] | undefined;
  readonly projects: readonly DictEntry[] | undefined;
  /** RS-SAL-004：销售方下拉；采购订单不画。 */
  readonly salesParties: readonly DictEntry[] | undefined;
  /** 交付地址预设（biz-dict 的 delivery_address，可能为空）。 */
  readonly deliveryAddresses: readonly DictEntry[] | undefined;
  /** 当前登录人：采购员默认就是他，不需要用户再选。 */
  readonly currentUser?: { readonly id: string; readonly name?: string | null };
  readonly personOptionsEnabled: boolean;
  readonly defaultTaxRate: string;
  /** 明细税率的档位：value 是字典 rate、label 是名称。 */
  readonly taxRateChoices: readonly OptionChoice[];
  /** 保存时服务端说已经不是草稿：重新读一遍，这一页换成一句说明。 */
  readonly onNotDraft: () => void;
}

function OrderForm({
  def,
  client,
  prefillItem,
  initial,
  order,
  canScanItems,
  canImportLines,
  items,
  partners,
  warehouses,
  settlements,
  projects,
  salesParties,
  deliveryAddresses,
  currentUser,
  personOptionsEnabled,
  defaultTaxRate,
  taxRateChoices,
  onNotDraft,
}: OrderFormProps): ReactElement {
  const { t } = useTranslation();
  const toaster = useToaster();
  const navigate = useNavigate();
  // 销售与采购的明细列相同，权限不同：行预览种类按单据分开，服务端按各自 create 判。
  const lineImportKind =
    def.id === 'sales' ? 'salesOrderLines' : 'purchaseOrderLines';
  const location = useLocation();
  const formId = useId();
  // 2026-12-04 A 方案：新建时经办人固定为当前登录人，界面上不提供选择；
  // 编辑时只有持有 proxyEntry 授权的人才能改经办人。
  const [values, setValues] = useState<OrderFormValues>(() =>
    order === undefined && currentUser?.id
      ? { ...initial, handlerUserId: currentUser.id }
      : initial,
  );
  const canChangeHandler = useCan({ resource: def.resource, action: 'proxyEntry' });
  // 代录：编辑已有单据时，实际录入人不是业务经办人就把两个身份都摆出来，
  // 免得单据上只看见经办人的名字，追责时找不到真正录入的人。
  const proxyHint = order !== undefined && order.createdBy && order.handler
    && order.createdBy.userId !== order.handler.userId
    ? t('orderDocs.form.handlerProxyHint', {
      actor: order.createdBy.name, handler: order.handler.name,
    })
    : null;
  // RS-ITM-015：按 id 查到物品后只设一次初值。查询比首帧慢，放在 effect 里；
  // 只填还空着的明细 —— 用户先选了别的物品就以用户的选择为准，后续渲染不再覆盖。
  const prefillAppliedRef = useRef(false);
  useEffect(() => {
    if (order !== undefined || !prefillItem || prefillAppliedRef.current) return;
    prefillAppliedRef.current = true;
    setValues((old) =>
      old.lines.length === 0
        ? { ...old, lines: [{ ...newLine(defaultTaxRate), itemId: prefillItem.id }] }
        : old,
    );
  }, [defaultTaxRate, order, prefillItem]);
  // 小修片 A 第 1 条：字典默认税率可能比订单晚到；请购转来的草稿空税率在它到位后补一次。
  const defaultTaxAppliedRef = useRef(false);
  useEffect(() => {
    if (
      order === undefined ||
      !order.purchaseRequestId ||
      defaultTaxRate === '' ||
      defaultTaxAppliedRef.current
    )
      return;
    defaultTaxAppliedRef.current = true;
    setValues((old) => {
      const lines = withDefaultTaxRate(old.lines, defaultTaxRate);
      return lines === old.lines ? old : { ...old, lines };
    });
  }, [defaultTaxRate, order]);
  // 从物料选择器新选的、不在档案列表里的项要并进明细显示，单位和名称才不会画成横线。
  const [pickedItems, setPickedItems] = useState<readonly Item[]>([]);
  // 列表未必含这一件（只翻十页），把查到的它并进下拉，编号、名称与行内单位才对得出来。
  const displayItems = useMemo(() => {
    const all = [...(items ?? []), ...pickedItems];
    const seen = new Set<string>();
    const unique = all.filter((one) => {
      if (seen.has(one.id)) return false;
      seen.add(one.id);
      return true;
    });
    return prefillItem && !unique.some((one) => one.id === prefillItem.id)
      ? [...unique, prefillItem]
      : unique;
  }, [items, pickedItems, prefillItem]);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  // RS-SAL-007 / RS-PUR-017：文件正在解析时锁住导入与保存。
  const [importing, setImporting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string>();
  // RS-SAL-008 销售订单默认勾选；RS-PUR-018 采购订单默认不勾选。两者共用同一个组件。
  const [continueCreate, setContinueCreate] = useState(def.id !== 'purchase');
  // R-021 条目 8：采购新建页「从销售订单选择」。
  const [pickingFromSales, setPickingFromSales] = useState(false);
  // RS-PUR-023：新建/编辑都能绑定上游销售订单；只记 id 与该单号，不带明细。
  const [pickingUpstream, setPickingUpstream] = useState(false);
  // 会增长的档案字段改用模态选择器：搜索词经 fetchPage 发到服务端 q。
  const [pickingPartner, setPickingPartner] = useState(false);
  const [pickedPartner, setPickedPartner] = useState<PartnerOption | undefined>(
    order?.partner ?? undefined,
  );
  const [pickingWarehouse, setPickingWarehouse] = useState(false);
  const [pickingProject, setPickingProject] = useState(false);
  const [partnerContacts, setPartnerContacts] = useState<readonly PartnerContact[]>([]);
  const [upstreamOrderNo, setUpstreamOrderNo] = useState(
    initial.upstreamSalesOrderId === '' ? '' : (order?.upstreamSalesOrderNo ?? ''),
  );
  // 动作在销售订单资源上；只有采购新建页显隐，按最窄范围。
  const salesPurchaseOptions = useCan({
    resource: SALES.resource,
    action: 'purchaseOptions',
  });
  const canPickFromSales =
    def.id === 'purchase' && order === undefined && salesPurchaseOptions.can;
  // 提交校验没过时把光标落到第一项；带一个序号，连着提交两次也会再落一次。
  const { focusErrors, focusKey } = useValidationFocus(
    formId,
    (key) => (key === 'lines' ? `${formId}-add-line` : undefined),
  );
  // 做了没保存就想离开（取消、面包屑、浏览器后退）会先问一句。
  const leave = usePageLeave(touched && !saved, busy);
  // 失焦即校验：草稿只挡存不了的字段（类型 / 长度 / 日期格式 / 数值范围 / 重复物料）。
  const { onBlur } = useBlurValidation({
    formId,
    values,
    validate: (current) =>
      validateOrderDraft(current, t(`${def.l}.partnerLabel`), t),
    setErrors,
    skipComboboxBlur: true,
  });

  // 选往来单位后带出档案里本来就存在这张单据上的三列。只认「带出来且没被用户改过」的值，
  // 用户填过的（含清空）都不动；换单位时只有带出的值跟着换。详情端点只读自身档案，够用。
  const api = useApiClient();
  const fetchWarehousePage = useCallback(
    async (
      query: DataSelectQuery,
      signal: AbortSignal,
    ): Promise<DataSelectPage<WarehouseOption>> => {
      const search = new URLSearchParams({
        status: 'active',
        page: String(query.page),
        pageSize: String(query.pageSize),
      });
      if (query.q.trim() !== '') search.set('q', query.q.trim());
      const page = await api.request<{
        readonly items?: readonly WarehouseOption[];
        readonly total?: number;
      }>({ path: `warehouses?${search.toString()}`, signal });
      const items = page.items ?? [];
      return { items, total: page.total ?? items.length };
    },
    [api],
  );
  const fetchProjectPage = useCallback(
    async (
      query: DataSelectQuery,
      signal: AbortSignal,
    ): Promise<DataSelectPage<DictEntry>> => {
      const search = new URLSearchParams({
        dictType: 'project',
        status: 'active',
        page: String(query.page),
        pageSize: String(query.pageSize),
      });
      if (query.q.trim() !== '') search.set('q', query.q.trim());
      const page = await api.request<{
        readonly items?: readonly DictEntry[];
        readonly total?: number;
      }>({ path: `biz-dict/entries?${search.toString()}`, signal });
      const items = page.items ?? [];
      return { items, total: page.total ?? items.length };
    },
    [api],
  );
  const partnerView = useCan({
    resource: def.partnerResource,
    action: 'view',
  });
  // RS-CUS-018（订单侧）：选了客户后销售订单的交货地址可以从该客户的在用地址里挑。
  // 只销售侧、只读自己客户的地址；没有 customers.view 就不请求详情、也不画下拉。
  type CustomerAddress = {
    readonly id: string;
    readonly address: string;
    readonly isDefault: boolean;
    readonly status: string;
  };
  // 自动带出的「有没有被用户改过」标记：false 表示用户可覆盖，true 表示当前值来自带出。
  const autofilledRef = useRef({
    contactName: false,
    contactPhone: false,
    deliveryAddress: false,
  });
  const [customerAddresses, setCustomerAddresses] = useState<readonly CustomerAddress[]>([]);
  const [addressCustomerId, setAddressCustomerId] = useState(initial.partnerId);
  // 只有用户在弹窗里主动换客户时才把客户的默认交货地址带进文本；
  // 打开编辑页 / 复制页沿用单据自己的地址快照，不被档案改写。
  const [addressAutofillCustomerId, setAddressAutofillCustomerId] = useState('');
  useEffect(() => {
    if (def.id !== 'sales' || !partnerView.can || addressCustomerId === '') return;
    const controller = new AbortController();
    void api
      .request<{ readonly addresses?: readonly CustomerAddress[] }>({
        path: partyDetailPath('customer', addressCustomerId),
        signal: controller.signal,
      })
      .then((detail) => {
        if (controller.signal.aborted) return;
        const active = (detail.addresses ?? []).filter(
          (address) => address.status === 'active',
        );
        setCustomerAddresses(active);
        if (addressAutofillCustomerId !== addressCustomerId) return;
        // 销售交付地址默认取客户的默认地址，没有默认就取第一条在用地址；
        // 一条都没有时留空。用户手输或从下拉里挑过的值不覆盖。
        const fallback = active.find((address) => address.isDefault) ?? active[0];
        setValues((old) => {
          if (
            !autofilledRef.current.deliveryAddress &&
            old.deliveryAddress.trim() !== ''
          ) {
            return old;
          }
          const nextAddress = fallback?.address ?? '';
          if (nextAddress === old.deliveryAddress) return old;
          autofilledRef.current.deliveryAddress = nextAddress !== '';
          return { ...old, deliveryAddress: nextAddress };
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, addressCustomerId, addressAutofillCustomerId, def.id, partnerView.can]);
  const [autofillPartnerId, setAutofillPartnerId] = useState('');
  useEffect(() => {
    if (!autofillPartnerId) return;
    const controller = new AbortController();
    void api
      .request<Parameters<typeof partyAutofillOf>[0]>({
        path: partyDetailPath(def.partnerKind, autofillPartnerId),
        signal: controller.signal,
      })
      .then((detail) => {
        if (controller.signal.aborted) return;
        setTouched(true);
        const contacts =
          (detail as Omit<Parameters<typeof partyAutofillOf>[0], 'contacts'> & {
            readonly contacts?: readonly PartnerContact[];
          }).contacts ?? [];
        setPartnerContacts(contacts);
        setValues((old) => {
          const defaults = partyAutofillOf(detail);
          const primary =
            contacts.find((contact) => contact.isPrimary) ?? contacts[0];
          // 交付地址不再从供应商注册地址带出（那是注册地址，不是收货地址）；
          // 采购侧改从 delivery_address 字典预设里选，字典为空就手输。
          const values = {
            contactName: defaults.contactName ?? '',
            // 联系电话跟着默认联系人走；档案没有联系人电话时才回落到实体电话。
            contactPhone: primary?.phone || defaults.phone || '',
          };
          const next = { ...old };
          for (const key of ['contactName', 'contactPhone'] as const) {
            if (!values[key]) continue;
            if (autofilledRef.current[key] || !old[key].trim()) {
              next[key] = values[key];
              autofilledRef.current[key] = true;
            }
          }
          return next;
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, autofillPartnerId, def.partnerKind]);

  const set = <K extends keyof OrderFormValues>(
    key: K,
    value: OrderFormValues[K],
  ): void => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    // 改了哪一项，就把哪一项下面的提示收掉。
    setErrors((old) =>
      old[key] === undefined ? old : { ...old, [key]: undefined },
    );
  };
  const setLine = (key: string, patch: Readonly<Partial<LineDraft>>): void => {
    setTouched(true);
    // RS-SAL-005：改数量或换物料时按物品的辅助单位换算系数重算基本单位数量，
    // 没有系数按 1。它只是录单记录，不参与订单数量与金额；手工改过的值在同一行
    // 不再动数量 / 物料时保留。
    const baseQtyOf = (line: LineDraft): string => {
      const ratio = displayItems.find((item) => item.id === line.itemId)?.unitRatio ?? 1;
      const qty = Number(line.qty);
      if (!line.qty.trim() || !Number.isFinite(qty)) return '';
      return String(Math.round((qty * ratio + Number.EPSILON) * 10_000) / 10_000);
    };
    // 清空税率时把同一行上次算出的未税单价一起清掉：服务端不接受无税率的未税单价。
    const clearsTax =
      patch.taxRate !== undefined && patch.taxRate.trim() === '';
    setValues((old) => ({
      ...old,
      lines: old.lines.map((line) => {
        if (line.key !== key) return line;
        const next = clearsTax
          ? { ...line, ...patch, taxExcludedPrice: '' }
          : { ...line, ...patch };
        return patch.qty === undefined && patch.itemId === undefined
          ? next
          : { ...next, baseQty: baseQtyOf(next) };
      }),
    }));
    // 选择器回填也是编辑：把刚才那格「还没填」的红字收掉，别留着过期提示。
    setErrors((old) => {
      const next = { ...old };
      for (const field of Object.keys(patch)) delete next[`${field}-${key}`];
      if (clearsTax) delete next[`taxExcludedPrice-${key}`];
      return next;
    });
  };
  const addItems = (picked: readonly ItemOption[]): void => {
    if (picked.length === 0) return;
    setTouched(true);
    setErrors((old) =>
      old.lines === undefined ? old : { ...old, lines: undefined },
    );
    const lines = picked.map((item) => ({
      ...newLine(defaultTaxRate),
      itemId: item.id,
      qty: '',
    }));
    setValues((old) => ({ ...old, lines: [...old.lines, ...lines] }));
  };
  /**
   * RS-SAL-003：扫码按条码 / 编码精确查物品；命中加一行，已有该物品就数量 +1，
   * 查不到只提示一句、单据一行不动。查的是窄读端点，不带两个基准价与库存。
   */
  const scanItem = async (code: string): Promise<void> => {
    try {
      const result = await api.request<{ item: { id: string } }>({
        path: `items/lookup?code=${encodeURIComponent(code)}`,
      });
      const itemId = result.item.id;
      setTouched(true);
      setErrors((old) => (old.lines === undefined ? old : { ...old, lines: undefined }));
      setValues((old) => {
        const at = old.lines.findIndex((line) => line.itemId === itemId);
        if (at >= 0) {
          const quantity = (Number(old.lines[at]?.qty) || 0) + 1;
          return {
            ...old,
            lines: old.lines.map((line, index) =>
              index === at ? { ...line, qty: String(quantity) } : line),
          };
        }
        return {
          ...old,
          lines: [...old.lines, { ...newLine(defaultTaxRate), itemId, qty: '1' }],
        };
      });
    } catch (next) {
      toaster.show({ type: 'error', title: errorText(next, t) });
    }
  };
  /** 删的是没保存的行，不是删记录；这一行下面的提示一起收掉。 */
  const removeLine = (key: string): void => {
    setTouched(true);
    setValues((old) => ({
      ...old,
      lines: old.lines.filter((line) => line.key !== key),
    }));
    setErrors((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([name]) => !name.endsWith(`-${key}`)),
      ),
    );
  };
  /**
   * RS-SAL-007 / RS-PUR-017：文件在内存里发到解析行端点，回来的行填进明细；
   * 任一行有错就整批不填（与整单导入「一条错整批不退」同一口径），只提示行号与原因。
   */
  const importLines = async (file: File): Promise<void> => {
    setImporting(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const result = await api.request<LinePreviewResponse>({
        path: `imports/${lineImportKind}/parse?preview=true`,
        method: 'POST',
        body,
      });
      const preview = result.preview;
      if (preview === undefined) {
        toaster.show({ type: 'error', title: t('orderDocs.importLines.failed') });
        return;
      }
      const problems = preview.rows.flatMap((row) =>
        row.issues.map((problem) =>
          t('orderDocs.importLines.rowError', {
            row: row.row,
            message: problem.message,
          }),
        ),
      );
      if (problems.length > 0) {
        toaster.show({
          type: 'error',
          title: t('orderDocs.importLines.failed'),
          description: problems.join('; '),
        });
        return;
      }
      const imported: LineDraft[] = preview.rows.map((row) => ({
        ...newLine(defaultTaxRate),
        itemId: row.ids.itemId ?? '',
        qty: row.values.qty ?? '',
        price: row.values.price ?? '',
        taxRate: row.values.taxRate ?? '',
        deliveryDate: row.values.deliveryDate ?? '',
        note: row.values.note ?? '',
      }));
      setTouched(true);
      setValues((old) => ({
        ...old,
        // 空行让位给导入行；已经填过的行保留在导入行前面，不静默丢用户输入。
        lines: [...old.lines.filter((line) => !isBlankLine(line)), ...imported],
      }));
      setPickedItems((old) => {
        const known = new Set(old.map((item) => item.id));
        return [...old, ...preview.items.filter((item) => !known.has(item.id))];
      });
      toaster.show({
        type: 'success',
        title: t('orderDocs.importLines.imported', { count: imported.length }),
      });
    } catch (next) {
      toaster.show({ type: 'error', title: errorText(next, t) });
    } finally {
      setImporting(false);
    }
  };
  /** R-021 条目 8：选一张销售订单，把它的明细带进来；单价留空由采购补。 */
  /** RS-PUR-023：只把上游销售订单 id 写进草稿，不替换明细；单号用于回显。 */
  const pickUpstream = (option: PurchaseOption): void => {
    setTouched(true);
    setValues((old) => ({ ...old, upstreamSalesOrderId: option.id }));
    setUpstreamOrderNo(option.orderNo);
    setPickingUpstream(false);
  };

  const pickFromSales = (option: PurchaseOption): void => {
    setTouched(true);
    setErrors((old) => ({ ...old, lines: undefined }));
    setValues((old) => ({
      ...old,
      lines: option.lines.map((line) => ({
        ...newLine(defaultTaxRate),
        itemId: line.itemId,
        qty: String(line.qty),
        price: '',
        taxExcludedPrice: '',
        taxRate: '',
      })),
    }));
  };

  // R-120 第一片：完整性提示用提交校验的结果渲染「还差 N 项才能下单」，只提示不挡保存。
  const partnerLabel = t(`${def.l}.partnerLabel`);
  const readiness = validateOrderForSubmit(values, partnerLabel, t);
  const rowOfLine = new Map(
    values.lines.map((line, index) => [line.key, index + 1] as const),
  );
  const readinessItems = Object.entries(readiness)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([key, message]) => {
      const lineMatch =
        /^(?:item|qty|price|deliveryDate|taxRate|taxExcludedPrice|note|unitRelation|auxUnit|baseQty)-(.+)$/u
          .exec(key);
      if (lineMatch) {
        const row = rowOfLine.get(lineMatch[1] ?? '') ?? 1;
        return {
          key,
          text: t('orderDocs.readiness.lineItem', { row, message }),
        };
      }
      const fieldLabels: Readonly<Record<string, string>> = {
        partnerId: partnerLabel,
        lines: t('orderDocs.fields.lines'),
        orderDate: t('orderDocs.fields.orderDate'),
        discountAmount: t('orderDocs.fields.discountAmount'),
      };
      const field = fieldLabels[key];
      return {
        key,
        text: field === undefined
          ? message
          : t('orderDocs.readiness.itemLabel', { field, message }),
      };
    });

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = validateOrderDraft(values, partnerLabel, t);
    setErrors(() => found);
    if (Object.values(found).some(Boolean)) {
      focusErrors(found);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const input = orderInputOf(values, order !== undefined);
      // 新建：经办人由服务端按当前登录人缺省，客户端不送这个键（非员工的账号也不会被
      // 自己的 id 撞成 422）。编辑：只有持有 proxyEntry 且真的改了经办人时才送。
      const handlerChanged = values.handlerUserId !== (order?.handlerUserId ?? '');
      const payload = order !== undefined && canChangeHandler.can && handlerChanged
        ? input
        : { ...input, handlerUserId: undefined };
      const result = order
        ? await client.update(order.id, payload)
        : await client.create(payload);
      toaster.show({
        type: 'success',
        title: order
          ? t(`${def.l}.savedToast`, { name: result.orderNo })
          : t(`${def.l}.createdToast`, { name: result.orderNo }),
      });
      setSaved(true);
      // RS-SAL-008 / RS-PUR-018：新建页勾着「连续新建」时留在新建页，不勾选才进详情。
      // 销售只保留仓库与销售员，客户与明细从头填；采购还保留供应商与结算方式（第三批口径）。
      if (!order && continueCreate) {
        setValues((old) => ({
          ...emptyOrderForm(),
          ...(def.id === 'purchase'
            ? {
                partnerId: old.partnerId,
                warehouseId: old.warehouseId,
                handlerUserId: old.handlerUserId,
                settlementCode: old.settlementCode,
              }
            : {
                warehouseId: old.warehouseId,
                handlerUserId: old.handlerUserId,
              }),
        }));
        setTouched(false);
        setSaved(false);
        setErrors({});
        setUpstreamOrderNo('');
        if (def.id === 'sales') {
          setAutofillPartnerId('');
          setPickedPartner(undefined);
          setAddressCustomerId('');
          setAddressAutofillCustomerId('');
          setCustomerAddresses([]);
        }
        autofilledRef.current = {
          contactName: false,
          contactPhone: false,
          deliveryAddress: false,
        };
        return;
      }
      // 保存成功了，离开这一页不再问「放弃未保存的更改」；连续新建时不放行，
      // 否则下一页的未保存改动会被静默丢掉。
      leave.allow();
      // 新建的到这张单的页面；编辑的回到这张单。都带着列表的查询串。
      await navigate(
        order
          ? { pathname: '..', search: location.search }
          : {
              pathname: `${def.path}/${encodeURIComponent(result.id)}`,
              search: location.search,
            },
        { replace: true },
      );
    } catch (next) {
      setError(errorText(next, t));
      const fieldErrors = orderFieldErrors(next, values.lines, t);
      setErrors(fieldErrors);
      focusErrors(fieldErrors);
      // 已经不是草稿了：重新读一遍，这一页换成一句说明。
      if (next instanceof ApiClientError && next.reason === 'ORDER_NOT_DRAFT')
        onNotDraft();
    } finally {
      setBusy(false);
    }
  };

  const leavePage = (): void => {
    void navigate(
      {
        pathname: order ? '..' : def.path,
        search: location.search,
      },
      { replace: true },
    );
  };
  // 编辑一张引用了已停用单位的草稿时，选择器把它作为固定项列在最前，不显示裸 UUID。
  const inactivePartner =
    order?.partner?.status === 'inactive' ? order.partner : undefined;
  const choices = (entries: readonly DictEntry[] | undefined): Choice[] =>
    dictChoices(entries);

  const warehouseDialogColumns = useMemo<readonly DataSelectColumn<WarehouseOption>[]>(
    () => [
      { id: 'code', header: t('erp.fields.code'), cell: (row) => row.code },
      { id: 'name', header: t('erp.fields.name'), cell: (row) => row.name },
    ],
    [t],
  );
  const projectDialogColumns = useMemo<readonly DataSelectColumn<DictEntry>[]>(
    () => [
      { id: 'code', header: t('erp.fields.code'), cell: (row) => row.code },
      { id: 'name', header: t('erp.fields.name'), cell: (row) => row.name },
    ],
    [t],
  );
  const currentPartner =
    inactivePartner ??
    pickedPartner ??
    partners?.find((one) => one.id === values.partnerId);
  const currentWarehouse = warehouses?.find((one) => one.id === values.warehouseId);
  // 项目字段存的是字典 code（与原内联下拉一致），不是字典项的 id。
  const currentProject = projects?.find((one) => one.code === values.projectCode);
  const presetAddresses = useMemo(
    () =>
      (deliveryAddresses ?? []).map((entry) => ({
        value: entry.name,
        label: entry.name,
      })),
    [deliveryAddresses],
  );
  const dateError = errors.orderDate;
  const remarkError = errors.remark;

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={order ? t(`${def.l}.editTitle`) : t(`${def.l}.newTitle`)}
          description={
            order
              ? t(`${def.l}.editDescription`, { orderNo: order.orderNo })
              : t(`${def.l}.newDescription`)
          }
          actions={
            <>
              <Button variant='outline' disabled={busy} onClick={leavePage}>
                {t('actions.cancel')}
              </Button>
              <PendingButton type='submit' form={formId} busy={busy} action='save'>
                {t('orderDocs.actions.saveDraft')}
              </PendingButton>
            </>
          }
        />
        <FeedbackForm
          id={formId}
          onSubmit={(event) => void onSubmit(event)}
          onBlur={onBlur}
          submitting={busy}
          className='flex flex-col gap-6'
        >
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DetailSection title={t('orderDocs.form.header')}>
            <FieldGroup className='gap-x-4 sm:grid sm:grid-cols-2'>
              <PageField
                id={`${formId}-partnerId`}
                label={t(`${def.l}.partnerLabel`)}
                required
                error={errors.partnerId}
              >
                <Button
                  type='button'
                  id={`${formId}-partnerId`}
                  variant='outline'
                  className='min-w-56 justify-start text-left'
                  aria-label={t(`${def.l}.partnerLabel`)}
                  aria-haspopup='dialog'
                  disabled={busy}
                  onClick={() => setPickingPartner(true)}
                >
                  <span className='min-w-0 truncate'>
                    {currentPartner
                      ? `${currentPartner.code} ${currentPartner.name}`
                      : t(def.partnerKind === 'supplier' ? 'erp.partyPick.supplier' : 'erp.partyPick.customer')}
                  </span>
                </Button>
                {inactivePartner ? (
                  <p className='text-sm text-muted-foreground'>
                    {t('orders.errors.partnerInactive')}
                  </p>
                ) : null}
              </PageField>
              <PageField
                id={`${formId}-orderDate`}
                label={t('orderDocs.fields.orderDate')}
                required
                error={dateError}
              >
                <DateField
                  id={`${formId}-orderDate`}
                  invalid={Boolean(dateError)}
                  disabled={busy}
                  value={values.orderDate}
                  onChange={(next) => set('orderDate', next)}
                />
              </PageField>
              {def.id === 'purchase' && salesPurchaseOptions.can ? (
                <PageField
                  id={`${formId}-upstreamSalesOrderId`}
                  label={t('orderDocs.fields.upstreamSalesOrder')}
                >
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='text-sm text-muted-foreground'>
                      {upstreamOrderNo === '' ? t('purchaseOrders.upstream.empty') : upstreamOrderNo}
                    </span>
                    <Button
                      type='button'
                      variant='outline'
                      size='sm'
                      disabled={busy}
                      aria-label={t('purchaseOrders.upstream.pick')}
                      onClick={() => setPickingUpstream(true)}
                    >
                      {t('purchaseOrders.upstream.pick')}
                    </Button>
                  </div>
                </PageField>
              ) : null}
              <PageField
                id={`${formId}-warehouseId`}
                label={t('orderDocs.fields.warehouse')}
                error={errors.warehouseId}
              >
                <Button
                  type='button'
                  id={`${formId}-warehouseId`}
                  variant='outline'
                  className='min-w-56 justify-start text-left'
                  aria-label={t('orderDocs.fields.warehouse')}
                  aria-haspopup='dialog'
                  disabled={busy}
                  onClick={() => setPickingWarehouse(true)}
                >
                  <span className='min-w-0 truncate'>
                    {currentWarehouse
                      ? `${currentWarehouse.code} ${currentWarehouse.name}`
                      : t('orderDocs.form.choose')}
                  </span>
                </Button>
              </PageField>
              <SelectField
                id={`${formId}-settlementCode`}
                label={t('orderDocs.fields.settlement')}
                error={errors.settlementCode}
                value={values.settlementCode}
                onChange={(settlementCode) => set('settlementCode', settlementCode)}
                options={choices(settlements)}
                placeholder={t('orderDocs.form.choose')}
                disabled={busy}
              />
              <PageField
                id={`${formId}-projectCode`}
                label={t('orderDocs.fields.project')}
                error={errors.projectCode}
              >
                <Button
                  type='button'
                  id={`${formId}-projectCode`}
                  variant='outline'
                  className='min-w-56 justify-start text-left'
                  aria-label={t('orderDocs.fields.project')}
                  aria-haspopup='dialog'
                  disabled={busy}
                  onClick={() => setPickingProject(true)}
                >
                  <span className='min-w-0 truncate'>
                    {currentProject
                      ? `${currentProject.code} ${currentProject.name}`
                      : t('orderDocs.form.choose')}
                  </span>
                </Button>
              </PageField>
              {def.id === 'sales' ? (
                <SelectField
                  id={`${formId}-salesPartyCode`}
                  label={t('salesOrders.fields.salesParty')}
                  value={values.salesPartyCode}
                  onChange={(salesPartyCode) => set('salesPartyCode', salesPartyCode)}
                  options={choices(salesParties)}
                  placeholder={t('orderDocs.form.choose')}
                  disabled={busy}
                />
              ) : null}
              <>
                {order !== undefined && canChangeHandler.can ? (
                  <PersonSelectField
                    id={`${formId}-handlerUserId`}
                    label={t(`${def.l}.handlerLabel`)}
                    error={errors.handlerUserId}
                    value={values.handlerUserId}
                    onChange={(handlerUserId) => set('handlerUserId', handlerUserId)}
                    selected={order?.handler ?? null}
                    enabled={personOptionsEnabled}
                    disabled={busy}
                  />
                ) : (
                  <PageField
                    id={`${formId}-handlerUserId`}
                    label={t(`${def.l}.handlerLabel`)}
                    error={errors.handlerUserId}
                  >
                    <div className='flex min-w-56 items-center justify-between gap-2'>
                      <span
                        data-testid='handler-current'
                        className='min-w-0 truncate text-sm'
                      >
                        {order?.handler?.name ??
                          currentUser?.name ??
                          t('orderDocs.form.choose')}
                      </span>
                    </div>
                  </PageField>
                )}
                {proxyHint !== null ? (
                  <p data-testid='handler-proxy-hint' className='text-xs text-muted-foreground'>
                    {proxyHint}
                  </p>
                ) : null}
              </>
              <PageField
                id={`${formId}-contactName`}
                label={t('orderDocs.fields.contactName')}
              >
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
              {partnerView.can && partnerContacts.length > 0 ? (
                <SelectField
                  id={`${formId}-contact-pick`}
                  label={t('orderDocs.fields.pickContact')}
                  value=''
                  onChange={(contactId) => {
                    const picked = partnerContacts.find(
                      (contact) => contact.id === contactId,
                    );
                    if (picked === undefined) return;
                    autofilledRef.current.contactName = true;
                    autofilledRef.current.contactPhone = true;
                    setValues((old) => ({
                      ...old,
                      contactName: picked.name,
                      contactPhone: picked.phone ?? '',
                    }));
                  }}
                  options={partnerContacts.map((contact) => ({
                    value: contact.id,
                    label: contact.name,
                  }))}
                  placeholder={t('orderDocs.fields.pickContact')}
                  disabled={busy}
                />
              ) : null}
              <PageField
                id={`${formId}-contactPhone`}
                label={t('orderDocs.fields.contactPhone')}
              >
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
                label={t(`${def.l}.deliveryAddress`)}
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
                {def.id === 'sales' && partnerView.can && customerAddresses.length > 0 ? (
                  <SelectField
                    id={`${formId}-customer-address`}
                    label={t('salesOrders.fields.pickCustomerAddress')}
                    value=''
                    onChange={(addressId) => {
                      const picked = customerAddresses.find(
                        (address) => address.id === addressId,
                      );
                      if (picked === undefined) return;
                      // 选中的地址只是把文本写进交货地址快照；订单仍按文本存。
                      autofilledRef.current.deliveryAddress = false;
                      set('deliveryAddress', picked.address);
                    }}
                    options={customerAddresses.map((address) => ({
                      value: address.id,
                      label: address.isDefault
                        ? `${address.address}（${t('customers.address.default')}）`
                        : address.address,
                    }))}
                    placeholder={t('salesOrders.fields.pickCustomerAddress')}
                    disabled={busy}
                  />
                ) : null}
                {presetAddresses.length > 0 ? (
                  <SelectField
                    id={`${formId}-delivery-address-preset`}
                    label={t('orderDocs.fields.pickDeliveryAddress')}
                    value=''
                    onChange={(address) => {
                      autofilledRef.current.deliveryAddress = false;
                      set('deliveryAddress', address);
                    }}
                    options={presetAddresses}
                    placeholder={t('orderDocs.fields.pickDeliveryAddress')}
                    disabled={busy}
                  />
                ) : (
                  <p className='text-sm text-muted-foreground'>
                    {t('orderDocs.fields.noDeliveryAddressPreset')}
                  </p>
                )}
              </PageField>
              {def.id === 'sales' ? (
                <PageField
                  id={`${formId}-customerOrderNo`}
                  label={t('orderDocs.fields.customerOrderNo')}
                >
                  <Input
                    id={`${formId}-customerOrderNo`}
                    autoComplete='off'
                    maxLength={64}
                    disabled={busy}
                    value={values.customerOrderNo}
                    onChange={(event) => set('customerOrderNo', event.target.value)}
                  />
                </PageField>
              ) : null}
              <PageField
                id={`${formId}-discountAmount`}
                label={t('orderDocs.fields.discountAmount')}
                error={errors.discountAmount}
              >
                <AmountField
                  id={`${formId}-discountAmount`}
                  label={t('orderDocs.fields.discountAmount')}
                  value={values.discountAmount}
                  onChange={(value) => set('discountAmount', value)}
                  min={0}
                  precision={4}
                  disabled={busy}
                />
              </PageField>
              <PageField
                id={`${formId}-remark`}
                label={t('erp.fields.note')}
                error={remarkError}
                className='sm:col-span-2'
              >
                <Textarea
                  id={`${formId}-remark`}
                  rows={2}
                  aria-invalid={remarkError ? true : undefined}
                  disabled={busy}
                  value={values.remark}
                  onChange={(event) => set('remark', event.target.value)}
                />
              </PageField>
              {order === undefined ? (
                <div className='sm:col-span-2'>
                  <ContinueCreate
                    checked={continueCreate}
                    onChange={setContinueCreate}
                    label={t('erp.continueCreate')}
                    disabled={busy}
                  />
                </div>
              ) : null}
            </FieldGroup>
          </DetailSection>
          {canPickFromSales ? (
            <div className='flex justify-end'>
              <Button
                type='button'
                variant='outline'
                size='sm'
                disabled={busy}
                onClick={() => setPickingFromSales(true)}
              >
                {t('orderDocs.pickSalesOrderAction')}
              </Button>
            </div>
          ) : null}
          {canScanItems ? (
            <ScanField
              label={t('orderDocs.scan.label')}
              placeholder={t('orderDocs.scan.placeholder')}
              actionLabel={t('orderDocs.scan.action')}
              disabled={busy}
              onCode={(code) => void scanItem(code)}
            />
          ) : null}
          <LinesEditor
            formId={formId}
            lines={values.lines}
            errors={errors}
            items={displayItems}
            taxRateChoices={taxRateChoices}
            disabled={busy}
            // RS-SAL-005：图片列只复刻销售订单；采购清单 :134 不含图片列。
            showImageColumn={def.id === 'sales'}
            onAddItems={addItems}
            onChange={setLine}
            onRemove={removeLine}
            importControls={
              canImportLines ? (
                <ImportFileButton
                  importLabel={t('orderDocs.importLines.label')}
                  templateLabel={t('orderDocs.importLines.template')}
                  templateHref={resolveAssetUrl('/import-samples/orderLines.csv')}
                  templateFilename='orderLines.csv'
                  disabled={busy || importing}
                  onFile={(file) => void importLines(file)}
                />
              ) : undefined
            }
            onItemPicked={(item) =>
              setPickedItems((old) =>
                old.some((one) => one.id === item.id)
                  ? old
                  : [
                      ...old,
                      {
                        id: item.id,
                        code: item.code,
                        name: item.name,
                        spec: item.spec,
                        itemType: 'material',
                        categoryCode: item.categoryCode ?? null,
                        unitCode: item.unit,
                        status: 'active',
                        // RS-SAL-005：五列只读属性与首图随选项回包带出。
                        englishName: item.englishName ?? null,
                        brand: item.brand ?? null,
                        manufacturerModel: item.manufacturerModel ?? null,
                        barcode: item.barcode ?? null,
                        itemImageFileId: item.itemImageFileId ?? null,
                      },
                    ],
              )
            }
          />
          {hasPriceWithoutTaxRate(values.lines) ? (
            <p
              data-testid='order-tax-hint'
              role='status'
              className='text-sm text-muted-foreground'
            >
              {t('orderDocs.missingTaxRateHint')}
            </p>
          ) : null}
          <DetailSection
            title={
              readinessItems.length === 0
                ? t('orderDocs.readiness.ready')
                : t('orderDocs.readiness.missing', {
                    count: readinessItems.length,
                  })
            }
          >
            {readinessItems.length === 0 ? null : (
              <ul data-testid='order-readiness' className='flex flex-col gap-1'>
                {readinessItems.map((item) => (
                  <li key={item.key}>
                    <Button
                      type='button'
                      variant='link'
                      size='sm'
                      className='h-auto justify-start p-0 text-start text-muted-foreground'
                      onClick={() =>
                        focusKey(item.key)
                      }
                    >
                      {item.text}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </DetailSection>
          {canPickFromSales ? (
            <PurchaseFromSalesDialog
              open={pickingFromSales}
              onOpenChange={setPickingFromSales}
              onPick={pickFromSales}
            />
          ) : null}
          {def.id === 'purchase' && salesPurchaseOptions.can ? (
            <PurchaseFromSalesDialog
              open={pickingUpstream}
              onOpenChange={setPickingUpstream}
              onPick={pickUpstream}
            />
          ) : null}
          <PartnerPickerDialog
            open={pickingPartner}
            onOpenChange={setPickingPartner}
            kind={def.partnerKind}
            known={currentPartner ?? null}
            onPick={(partner) => {
              setPickedPartner(partner);
              set('partnerId', partner.id);
              setAutofillPartnerId(partner.id);
              setAddressCustomerId(partner.id);
              setAddressAutofillCustomerId(partner.id);
              // 换客户先收起旧客户的地址，等新客户详情回来再填。
              setCustomerAddresses([]);
              setPartnerContacts([]);
            }}
          />
          <DataSelectDialog<WarehouseOption>
            open={pickingWarehouse}
            onOpenChange={setPickingWarehouse}
            title={t('erp.partyPick.titleWarehouse')}
            columns={warehouseDialogColumns}
            getRowId={(row) => row.id}
            detail={(row) => (
              <dl className='flex flex-col gap-2 text-sm'>
                <div className='flex flex-col gap-0.5'>
                  <dt className='text-xs text-muted-foreground'>{t('erp.fields.code')}</dt>
                  <dd>{row.code}</dd>
                </div>
                <div className='flex flex-col gap-0.5'>
                  <dt className='text-xs text-muted-foreground'>{t('erp.fields.name')}</dt>
                  <dd className='break-words'>{row.name}</dd>
                </div>
              </dl>
            )}
            fetchPage={fetchWarehousePage}
            searchLabel={t('erp.partyPick.search')}
            emptyMessage={t('erp.archiveSelect.empty')}
            onPick={(warehouse) => set('warehouseId', warehouse.id)}
          />
          <DataSelectDialog<DictEntry>
            open={pickingProject}
            onOpenChange={setPickingProject}
            title={t('erp.partyPick.titleProject')}
            columns={projectDialogColumns}
            getRowId={(row) => row.id}
            detail={(row) => (
              <dl className='flex flex-col gap-2 text-sm'>
                <div className='flex flex-col gap-0.5'>
                  <dt className='text-xs text-muted-foreground'>{t('erp.fields.code')}</dt>
                  <dd>{row.code}</dd>
                </div>
                <div className='flex flex-col gap-0.5'>
                  <dt className='text-xs text-muted-foreground'>{t('erp.fields.name')}</dt>
                  <dd className='break-words'>{row.name}</dd>
                </div>
              </dl>
            )}
            fetchPage={fetchProjectPage}
            searchLabel={t('erp.partyPick.search')}
            emptyMessage={t('erp.archiveSelect.empty')}
            onPick={(project) => set('projectCode', project.code)}
          />
          <DetailSection title={t('erp.docFiles.title')}>
            <DocFilesPanel
              files={order?.files ?? []}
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
