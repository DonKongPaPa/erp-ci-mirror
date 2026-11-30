/**
 * R-015 订单 BOM 核算阶段供应商比价的打样模型：样例 BOM、批次表现、排序与 URL 契约。
 *
 * 数据全部编造（供应商「样例甲 / 乙 / 丙 / 丁 / 戊」，单据号与物料号都是样例），
 * 不含任何真实客户、供应商、人名与价格。批次指标由页内批次明细现算，不调真实端点；
 * 真实数据模型与接口契约写在 `wiki/项目决策/需求/需求设计/R-015.md`。
 *
 * 口径（与设计稿一致）：
 * - 来料合格率 = 检验结论为「合格」的批次数 / 累计批次数（按批次，不按数量）。
 * - 准时交付率 = 到货偏差天数 ≤ 0（准时或提前）的批次数 / 累计批次数。
 * - 历史成交加权平均单价 = Σ(批次数量 × 批次单价) / Σ(批次数量)。
 * - 新供应商 = 累计批次数 < 3（样例阈值，页面标注「阈值待定」）。
 * - 不把价格、质量、交期合成一个分数；「综合表现」只是「合格率 → 准时率 → 批次数」的依次比较。
 */
import { formatDecimal } from './model.js';

export type CompareSort = 'price' | 'performance';
export type BatchVerdict = 'qualified' | 'concession' | 'rejected';
export type Suggestion = 'choose' | 'backup' | 'insufficient';

/** 新供应商的样例阈值；落在页面上时写明「阈值待定」。 */
export const NEW_SUPPLIER_BATCH_THRESHOLD = 3;

export interface BatchRow {
  readonly id: string;
  readonly batchNo: string;
  readonly date: string;
  readonly orderNo: string;
  readonly qty: string;
  readonly unitPrice: string;
  readonly verdict: BatchVerdict;
  /** 正数是晚到，负数是提前，0 是准时。 */
  readonly deviationDays: number;
  /** 入库单号：演示里只做成可点击的样子，不跳转。 */
  readonly sourceDocNo: string;
}

export interface CurrentQuote {
  /** 原始数字字符串，四位小数；展示时按金额取两位。 */
  readonly price: string;
  readonly validUntil: string;
}

export interface SupplierComparison {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly currentQuote: CurrentQuote | null;
  readonly batches: readonly BatchRow[];
  readonly weightedAvgPrice: string;
  readonly passRate: number | null;
  readonly onTimeRate: number | null;
  readonly batchCount: number;
  readonly latestArrivalDate: string;
  readonly isNew: boolean;
  readonly suggestion: Suggestion;
}

export interface BomLine {
  readonly id: string;
  readonly itemCode: string;
  readonly itemName: string;
  readonly spec: string;
  readonly unit: string;
  /** 原始数字字符串，四位小数。 */
  readonly qty: string;
  /** 基准采购价（含税），原始字符串，四位小数。 */
  readonly benchmarkPrice: string;
  readonly suppliers: readonly SupplierComparison[];
}

export interface CompareQuery {
  readonly item: string;
  readonly sort: CompareSort;
  readonly supplierIds: readonly string[];
  readonly quality100: boolean;
  readonly minOnTime: number | null;
  readonly onlyNew: boolean;
}

export type PriceDemoQuestionId =
  'cheapestQualified' | 'newSuppliers' | 'bestOnTime';

export interface PriceDemoQuestion {
  readonly id: PriceDemoQuestionId;
  readonly patch: Partial<CompareQuery>;
}

export const PRICE_DEMO_QUESTIONS: readonly PriceDemoQuestion[] = [
  { id: 'cheapestQualified', patch: { quality100: true } },
  { id: 'newSuppliers', patch: { onlyNew: true } },
  { id: 'bestOnTime', patch: { minOnTime: 90 } },
];

interface SupplierIdentity {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

const SUPPLIER_IDENTITIES: readonly SupplierIdentity[] = [
  { id: 'sup-pc-a', code: 'SU-0151', name: '样例甲' },
  { id: 'sup-pc-b', code: 'SU-0152', name: '样例乙' },
  { id: 'sup-pc-c', code: 'SU-0153', name: '样例丙' },
  { id: 'sup-pc-d', code: 'SU-0154', name: '样例丁' },
  { id: 'sup-pc-e', code: 'SU-0155', name: '样例戊' },
];

const VALID_UNTIL: readonly string[] = [
  '2026-12-31',
  '2026-12-15',
  '2026-12-10',
  '2026-12-05',
  '2026-12-01',
];

/** 五家样例供应商的批次规模：丁、戊不足 3 批，落在「新供应商」段。 */
const BATCH_COUNTS = [10, 8, 6, 2, 1] as const;
const QUALIFIED_COUNTS = [10, 8, 5, 2, 1] as const;
const ON_TIME_COUNTS = [9, 7, 5, 2, 0] as const;
const QTY_BASES = [60, 45, 30, 20, 12] as const;

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** 日期加减按 UTC 计算，避免本机时区把「2026-09-05」算成前一天。 */
function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(
    Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + days),
  );
  return value.toISOString().slice(0, 10);
}

interface BatchSeriesOptions {
  readonly key: string;
  readonly count: number;
  readonly qualifiedCount: number;
  readonly onTimeCount: number;
  readonly basePrice: number;
  readonly priceStep: number;
  readonly qtyBase: number;
  readonly startDate: string;
  readonly orderBase: number;
  readonly receiptBase: number;
  readonly batchBase: number;
}

/** 一批一行：日期、单号、数量、单价、检验结论与到货偏差都由同一组样例参数生成。 */
function batchSeries(options: BatchSeriesOptions): readonly BatchRow[] {
  return Array.from({ length: options.count }, (_, index) => {
    const verdict: BatchVerdict =
      index < options.qualifiedCount
        ? 'qualified'
        : index === options.qualifiedCount
          ? 'concession'
          : 'rejected';
    return {
      id: `${options.key}-batch-${index + 1}`,
      batchNo: `PC-2026-${options.batchBase}-${pad(index + 1, 2)}`,
      date: addDays(options.startDate, index * 9),
      orderNo: `CG-2026-${options.orderBase + index}`,
      qty: (options.qtyBase + (index % 3) * 7).toFixed(4),
      unitPrice: (
        options.basePrice +
        ((index % 5) - 2) * options.priceStep
      ).toFixed(4),
      verdict,
      deviationDays:
        index < options.onTimeCount
          ? index % 3 === 0
            ? 0
            : -1
          : 2 + (index % 3),
      sourceDocNo: `RK-2026-${options.receiptBase + index}`,
    };
  });
}

function roundOne(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface BatchMetrics {
  readonly weightedAvgPrice: string;
  readonly passRate: number | null;
  readonly onTimeRate: number | null;
  readonly batchCount: number;
  readonly latestArrivalDate: string;
}

/** 批次指标的纯函数：页面展示、测试与将来的服务端聚合共用同一套口径。 */
export function batchMetrics(batches: readonly BatchRow[]): BatchMetrics {
  if (batches.length === 0) {
    return {
      weightedAvgPrice: '0.0000',
      passRate: null,
      onTimeRate: null,
      batchCount: 0,
      latestArrivalDate: '',
    };
  }
  let qtySum = 0;
  let amountSum = 0;
  let qualified = 0;
  let onTime = 0;
  let latestArrivalDate = '';
  for (const batch of batches) {
    const qty = Number(batch.qty);
    qtySum += qty;
    amountSum += qty * Number(batch.unitPrice);
    if (batch.verdict === 'qualified') qualified += 1;
    if (batch.deviationDays <= 0) onTime += 1;
    if (batch.date > latestArrivalDate) latestArrivalDate = batch.date;
  }
  return {
    weightedAvgPrice: qtySum > 0 ? (amountSum / qtySum).toFixed(4) : '0.0000',
    passRate: roundOne((qualified / batches.length) * 100),
    onTimeRate: roundOne((onTime / batches.length) * 100),
    batchCount: batches.length,
    latestArrivalDate,
  };
}

interface SupplierSeed {
  readonly identity: SupplierIdentity;
  readonly currentQuote: CurrentQuote | null;
  readonly suggestion: Suggestion;
  readonly batches: readonly BatchRow[];
}

function toComparison(seed: SupplierSeed): SupplierComparison {
  const metrics = batchMetrics(seed.batches);
  return {
    ...seed.identity,
    currentQuote: seed.currentQuote,
    batches: seed.batches,
    ...metrics,
    isNew: metrics.batchCount < NEW_SUPPLIER_BATCH_THRESHOLD,
    suggestion: seed.suggestion,
  };
}

interface LineSeed {
  readonly id: string;
  readonly itemCode: string;
  readonly itemName: string;
  readonly spec: string;
  readonly unit: string;
  readonly qty: string;
  readonly benchmarkPrice: string;
  readonly quotePrices: readonly string[];
  readonly basePrices: readonly string[];
  readonly suggestions: readonly Suggestion[];
}

const LINE_SEEDS: readonly LineSeed[] = [
  {
    id: 'line-steel',
    itemCode: 'R015-RM-001',
    itemName: '冷轧钢板',
    spec: '1.0mm',
    unit: '张',
    qty: '120.0000',
    benchmarkPrice: '12.5000',
    quotePrices: ['12.3000', '12.1000', '11.9500', '11.8000', '11.7000'],
    basePrices: ['12.4200', '12.3600', '12.2800', '11.9000', '11.7000'],
    suggestions: ['choose', 'backup', 'backup', 'insufficient', 'insufficient'],
  },
  {
    id: 'line-sensor',
    itemCode: 'R015-EL-002',
    itemName: '接近传感器',
    spec: 'M12',
    unit: '只',
    qty: '60.0000',
    benchmarkPrice: '38.0000',
    quotePrices: ['38.2000', '37.8000', '39.5000', '37.2000', '36.9000'],
    basePrices: ['38.5000', '38.1000', '39.8000', '37.4000', '36.9000'],
    suggestions: ['backup', 'choose', 'backup', 'insufficient', 'insufficient'],
  },
  {
    id: 'line-bolt',
    itemCode: 'R015-HY-006',
    itemName: '六角螺栓 M8×20',
    spec: 'M8×20',
    unit: '个',
    qty: '800.0000',
    benchmarkPrice: '0.9000',
    quotePrices: ['0.8600', '0.8400', '0.8800', '0.8300', '0.8200'],
    basePrices: ['0.8700', '0.8450', '0.8900', '0.8350', '0.8200'],
    suggestions: ['choose', 'backup', 'backup', 'insufficient', 'insufficient'],
  },
  {
    id: 'line-package',
    itemCode: 'R015-PK-010',
    itemName: '包装箱',
    spec: '600×400×300',
    unit: '个',
    qty: '100.0000',
    benchmarkPrice: '3.2000',
    quotePrices: [],
    basePrices: [],
    suggestions: [],
  },
];

function lineFromSeed(seed: LineSeed, lineIndex: number): BomLine {
  const suppliers = SUPPLIER_IDENTITIES.map((identity, index) => {
    const currentPrice = seed.quotePrices[index];
    if (currentPrice === undefined) return null;
    return toComparison({
      identity,
      currentQuote: {
        price: currentPrice,
        validUntil: VALID_UNTIL[index] ?? '2026-12-31',
      },
      suggestion: seed.suggestions[index] ?? 'insufficient',
      batches: batchSeries({
        key: `${seed.id}-${identity.id}`,
        count: BATCH_COUNTS[index] ?? 1,
        qualifiedCount: QUALIFIED_COUNTS[index] ?? 1,
        onTimeCount: ON_TIME_COUNTS[index] ?? 0,
        basePrice: Number(seed.basePrices[index] ?? currentPrice),
        priceStep: seed.itemCode.startsWith('R015-HY') ? 0.004 : 0.02,
        qtyBase: QTY_BASES[index] ?? 10,
        startDate: addDays('2026-09-05', lineIndex * 2),
        orderBase: 4100 + lineIndex * 20 + index * 10,
        receiptBase: 8100 + lineIndex * 20 + index * 10,
        batchBase: 4100 + lineIndex * 7 + index * 2,
      }),
    });
  }).filter((supplier): supplier is SupplierComparison => supplier !== null);
  return {
    id: seed.id,
    itemCode: seed.itemCode,
    itemName: seed.itemName,
    spec: seed.spec,
    unit: seed.unit,
    qty: seed.qty,
    benchmarkPrice: seed.benchmarkPrice,
    suppliers,
  };
}

export const BOM_LINES: readonly BomLine[] = LINE_SEEDS.map(lineFromSeed);

export const DEFAULT_ITEM = BOM_LINES[0]?.id ?? '';

export function formatPercent(rate: number | null): string {
  if (rate === null) return '—';
  return Number.isInteger(rate) ? `${rate}%` : `${rate.toFixed(1)}%`;
}

export function formatMoney(raw: string): string {
  return formatDecimal(raw, 2);
}

export function batchVerdictKey(verdict: BatchVerdict): string {
  return `devTools.designSamples.priceCompare.batchVerdict.${verdict}`;
}

export function suggestionKey(suggestion: Suggestion): string {
  return `devTools.designSamples.priceCompare.suggestion.${suggestion}`;
}

/** 按价格（当前报价升序，无报价排最后）或综合表现（合格率 → 准时率 → 批次数）排序。 */
export function sortSuppliers(
  suppliers: readonly SupplierComparison[],
  sort: CompareSort,
): readonly SupplierComparison[] {
  const rows = [...suppliers];
  if (sort === 'price') {
    rows.sort((left, right) => {
      const leftPrice = left.currentQuote
        ? Number(left.currentQuote.price)
        : Number.POSITIVE_INFINITY;
      const rightPrice = right.currentQuote
        ? Number(right.currentQuote.price)
        : Number.POSITIVE_INFINITY;
      return leftPrice - rightPrice || left.name.localeCompare(right.name);
    });
    return rows;
  }
  rows.sort((left, right) => {
    const pass = (right.passRate ?? -1) - (left.passRate ?? -1);
    if (pass !== 0) return pass;
    const onTime = (right.onTimeRate ?? -1) - (left.onTimeRate ?? -1);
    if (onTime !== 0) return onTime;
    const batches = right.batchCount - left.batchCount;
    if (batches !== 0) return batches;
    return left.name.localeCompare(right.name);
  });
  return rows;
}

/** 新供应商段不参与「按综合表现」排序：按批次数从多到少，样本少的排后面。 */
export function sortFreshSuppliers(
  suppliers: readonly SupplierComparison[],
): readonly SupplierComparison[] {
  return [...suppliers].sort(
    (left, right) =>
      right.batchCount - left.batchCount || left.name.localeCompare(right.name),
  );
}

export function filterSuppliers(
  suppliers: readonly SupplierComparison[],
  query: CompareQuery,
): readonly SupplierComparison[] {
  const selected = new Set(query.supplierIds);
  return suppliers.filter((supplier) => {
    if (selected.size > 0 && !selected.has(supplier.id)) return false;
    if (query.quality100 && supplier.passRate !== 100) return false;
    if (
      query.minOnTime !== null &&
      (supplier.onTimeRate === null || supplier.onTimeRate < query.minOnTime)
    ) {
      return false;
    }
    return true;
  });
}

export interface CompareSegments {
  readonly established: readonly SupplierComparison[];
  readonly fresh: readonly SupplierComparison[];
}

export function compareSegments(
  line: BomLine,
  query: CompareQuery,
): CompareSegments {
  const filtered = filterSuppliers(line.suppliers, query);
  return {
    established: query.onlyNew
      ? []
      : sortSuppliers(
          filtered.filter((supplier) => !supplier.isNew),
          query.sort,
        ),
    fresh: sortFreshSuppliers(filtered.filter((supplier) => supplier.isNew)),
  };
}

export interface LineCost {
  readonly before: string;
  readonly after: string;
  /** 正数是节省，负数是成本增加。 */
  readonly savings: string;
}

export function lineCost(line: BomLine, supplierId: string): LineCost | null {
  const supplier = line.suppliers.find((row) => row.id === supplierId);
  if (!supplier?.currentQuote) return null;
  const qty = Number(line.qty);
  const before = qty * Number(line.benchmarkPrice);
  const after = qty * Number(supplier.currentQuote.price);
  return {
    before: before.toFixed(2),
    after: after.toFixed(2),
    savings: (before - after).toFixed(2),
  };
}

export interface BomSummary {
  readonly totalLines: number;
  readonly unquotedLines: number;
  readonly estimatedSavings: string;
}

export function bomSummary(
  applied: Readonly<Record<string, string>>,
): BomSummary {
  let unquotedLines = 0;
  let savings = 0;
  for (const line of BOM_LINES) {
    if (line.suppliers.length === 0) {
      unquotedLines += 1;
      continue;
    }
    const supplierId = applied[line.id];
    if (!supplierId) continue;
    const cost = lineCost(line, supplierId);
    if (cost) savings += Number(cost.savings);
  }
  return {
    totalLines: BOM_LINES.length,
    unquotedLines,
    estimatedSavings: savings.toFixed(2),
  };
}

export function findLine(itemId: string): BomLine {
  return BOM_LINES.find((line) => line.id === itemId) ?? BOM_LINES[0];
}

export function findSupplier(
  line: BomLine,
  supplierId: string,
): SupplierComparison | undefined {
  return line.suppliers.find((supplier) => supplier.id === supplierId);
}

export function readCompareQuery(params: URLSearchParams): CompareQuery {
  const requestedItem = params.get('item') ?? '';
  const item = BOM_LINES.some((line) => line.id === requestedItem)
    ? requestedItem
    : DEFAULT_ITEM;
  const sort: CompareSort =
    params.get('sort') === 'performance' ? 'performance' : 'price';
  const seen = new Set<string>();
  for (const part of (params.get('suppliers') ?? '').split(',')) {
    const value = part.trim();
    if (value) seen.add(value);
  }
  const onTimeRaw = params.get('ontime');
  const parsedOnTime = onTimeRaw === null ? Number.NaN : Number(onTimeRaw);
  const minOnTime =
    Number.isFinite(parsedOnTime) && parsedOnTime >= 0 && parsedOnTime <= 100
      ? parsedOnTime
      : null;
  return {
    item,
    sort,
    supplierIds: [...seen],
    quality100: params.get('quality') === '100',
    minOnTime,
    onlyNew: params.get('new') === '1',
  };
}

export function writeCompareQuery(query: CompareQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.item !== DEFAULT_ITEM) params.set('item', query.item);
  if (query.sort !== 'price') params.set('sort', query.sort);
  if (query.supplierIds.length > 0) {
    params.set('suppliers', query.supplierIds.join(','));
  }
  if (query.quality100) params.set('quality', '100');
  if (query.minOnTime !== null) params.set('ontime', String(query.minOnTime));
  if (query.onlyNew) params.set('new', '1');
  return params;
}

/** 换物料行时清掉这一行特有的筛选；排序保留。 */
export function switchLine(query: CompareQuery, item: string): CompareQuery {
  return {
    item,
    sort: query.sort,
    supplierIds: [],
    quality100: false,
    minOnTime: null,
    onlyNew: false,
  };
}

/** AI 回答「哪家最便宜且合格率 100%」用的候选；全部来自当前物料行的样例数据。 */
export function cheapestQualified(line: BomLine): {
  readonly qualified: readonly SupplierComparison[];
  readonly bestEstablished: SupplierComparison | null;
  readonly newCount: number;
} {
  const qualified = sortSuppliers(
    line.suppliers.filter((supplier) => supplier.passRate === 100),
    'price',
  );
  return {
    qualified,
    bestEstablished: qualified.find((supplier) => !supplier.isNew) ?? null,
    newCount: qualified.filter((supplier) => supplier.isNew).length,
  };
}

export function newSuppliers(line: BomLine): readonly SupplierComparison[] {
  return sortFreshSuppliers(
    line.suppliers.filter((supplier) => supplier.isNew),
  );
}

export function bestOnTime(line: BomLine): {
  readonly best: SupplierComparison | null;
  readonly bestEstablished: SupplierComparison | null;
} {
  const sorted = [...line.suppliers].sort(
    (left, right) =>
      (right.onTimeRate ?? -1) - (left.onTimeRate ?? -1) ||
      right.batchCount - left.batchCount,
  );
  return {
    best: sorted[0] ?? null,
    bestEstablished: sorted.find((supplier) => !supplier.isNew) ?? null,
  };
}

export interface PricePageUIItem {
  readonly kind: string;
  readonly id: string;
  readonly page: string;
  readonly sort: CompareSort;
  readonly filters: Readonly<Record<string, string>>;
  readonly resultCount: number;
  readonly establishedCount: number;
  readonly newCount: number;
}

/** 页面上下文只带 id、条件与计数，不带名称与联系方式；它不是授权来源。 */
export function pricePageUIItem(
  query: CompareQuery,
  line: BomLine,
  establishedCount: number,
  newCount: number,
): PricePageUIItem {
  const filters: Record<string, string> = {};
  if (query.supplierIds.length > 0) {
    filters.suppliers = query.supplierIds.join(',');
  }
  if (query.quality100) filters.quality = '100';
  if (query.minOnTime !== null) filters.ontime = String(query.minOnTime);
  if (query.onlyNew) filters.new = '1';
  return {
    kind: 'design-sample-price-compare',
    id: line.id,
    page: 'price-compare',
    sort: query.sort,
    filters,
    resultCount: establishedCount + newCount,
    establishedCount,
    newCount,
  };
}
