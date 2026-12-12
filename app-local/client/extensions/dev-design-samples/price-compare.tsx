import { useTranslation } from '@nocobase/i18n/client';
import { SparklesIcon } from 'lucide-react';
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router';

import { ListPage } from '#components/erp/list-page';
import { SearchSelect, type SearchChoice } from '#components/erp/search-select';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '#components/ui/toggle-group';

import type { ChatPanelState } from './chat-panel.js';
import { ActiveFilterChips, type FilterChip } from './filter-chips.js';
import { formatDecimal } from './model.js';
import { pickerLabels } from './picker-labels.js';
import { ArchivePicker } from './picker.js';
import {
  BOM_LINES,
  bomSummary,
  compareSegments,
  DEFAULT_ITEM,
  findLine,
  findSupplier,
  formatMoney,
  lineCost,
  readCompareQuery,
  switchLine,
  writeCompareQuery,
  type CompareQuery,
  type CompareSort,
  type SupplierComparison,
} from './price-compare-model.js';
import {
  PriceAssistant,
  type PriceAssistantHandle,
} from './price-compare-assistant.js';
import {
  BatchDetailDialog,
  ItemEmpty,
  SupplierTable,
  type BatchDetail,
} from './price-compare-view.js';
import { NARROW_QUERY, WIDE_QUERY, useMediaQuery } from './viewport.js';

/**
 * R-015 订单 BOM 核算阶段的供应商比价打样页（`/dev/design-samples/price-compare`，只在开发构建登记）。
 *
 * 场景：销售 / 计划在给客户报价或算成本时，对 BOM 展开后的物料行比选供应商。
 * 页面用内置样例数据演示：比价表、新供应商分段、批次明细、应用回 BOM 行的成本变化、
 * 整张 BOM 汇总与 AI 查询入口。不调真实端点、不写任何数据；真实契约见 R-015 设计稿。
 */

function Metric({
  label,
  value,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly testId?: string;
}): ReactElement {
  return (
    <div className='rounded-lg border border-border bg-card p-2 sm:p-3'>
      <p className='text-xs text-muted-foreground'>{label}</p>
      <p
        data-testid={testId}
        className='min-w-0 break-words text-sm font-semibold tabular-nums'
      >
        {value}
      </p>
    </div>
  );
}

function SectionHeading({
  title,
  hint,
}: {
  readonly title: ReactNode;
  readonly hint: ReactNode;
}): ReactElement {
  return (
    <div className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
      <h2 className='text-sm font-semibold'>{title}</h2>
      <span className='text-xs text-muted-foreground'>{hint}</span>
    </div>
  );
}

export default function PriceComparePage(): ReactElement {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const query = readCompareQuery(params);
  const narrow = useMediaQuery(NARROW_QUERY);
  const wide = useMediaQuery(WIDE_QUERY);
  const assistantRef = useRef<PriceAssistantHandle>(null);
  const [panel, setPanel] = useState<ChatPanelState | null>(null);
  const [detail, setDetail] = useState<BatchDetail | null>(null);
  const [selected, setSelected] = useState<{
    readonly lineId: string;
    readonly supplierId: string;
  } | null>(null);
  const [applied, setApplied] = useState<Readonly<Record<string, string>>>({});

  // 物料选项取自打样页自己的 BOM 样例行：value 就是地址栏 item 参数用的行 id，
  // 选中后能直接切到对应行。这里不读 items/options 真实端点（打样页只用页内样例数据）。
  const itemChoices = useMemo<SearchChoice[]>(
    () =>
      BOM_LINES.map((candidate) => ({
        value: candidate.id,
        label: `${candidate.itemCode} ${candidate.itemName} ${candidate.unit}`,
        search: `${candidate.itemCode} ${candidate.itemName} ${candidate.spec} ${candidate.unit}`,
      })),
    [],
  );

  const itemPickerLabels = {
    ariaLabel: t('devTools.designSamples.priceCompare.itemPicker.ariaLabel'),
    placeholder: t(
      'devTools.designSamples.priceCompare.itemPicker.placeholder',
    ),
    searchLabel: t(
      'devTools.designSamples.priceCompare.itemPicker.searchLabel',
    ),
    emptyLabel: t('devTools.designSamples.priceCompare.itemPicker.emptyLabel'),
    loadingLabel: t(
      'devTools.designSamples.priceCompare.itemPicker.loadingLabel',
    ),
    errorLabel: t('devTools.designSamples.priceCompare.itemPicker.errorLabel'),
    retryLabel: t('devTools.designSamples.priceCompare.itemPicker.retryLabel'),
    clearLabel: t('devTools.designSamples.priceCompare.itemPicker.clearLabel'),
  };

  const selectItem = (item: string): void => {
    const next = item || DEFAULT_ITEM;
    if (next === query.item) return;
    setParams(writeCompareQuery(switchLine(query, next)), { replace: true });
    setSelected(null);
  };

  const patch = useCallback(
    (change: Partial<CompareQuery>) => {
      setParams(writeCompareQuery({ ...query, ...change }), { replace: true });
    },
    [query, setParams],
  );

  const line = findLine(query.item);
  const summary = bomSummary(applied);
  const segments = compareSegments(line, query);
  const selectedSupplier =
    selected?.lineId === line.id
      ? (findSupplier(line, selected.supplierId) ?? null)
      : null;
  const appliedSupplierId = applied[line.id];
  const appliedSupplier = appliedSupplierId
    ? (findSupplier(line, appliedSupplierId) ?? null)
    : null;
  const selectedCost = selectedSupplier
    ? lineCost(line, selectedSupplier.id)
    : null;
  const appliedCost = appliedSupplier
    ? lineCost(line, appliedSupplier.id)
    : null;

  const supplierNameOf = (id: string): string =>
    line.suppliers.find((supplier) => supplier.id === id)?.name ?? id;

  const savingsText = (raw: string): string => {
    const amount = Number(raw);
    if (amount >= 0) {
      return t('devTools.designSamples.priceCompare.savings', {
        amount: formatMoney(raw),
      });
    }
    return t('devTools.designSamples.priceCompare.increase', {
      amount: formatMoney(String(Math.abs(amount))),
    });
  };

  interface ChipSpec {
    readonly id: string;
    readonly label: string;
    readonly clear: Partial<CompareQuery>;
  }

  // AI 条件草案与页面 chip 共用这一个函数：两处文案一致。
  const chipSpecs = (target: CompareQuery): readonly ChipSpec[] => {
    const specs: ChipSpec[] = [];
    if (target.supplierIds.length > 0) {
      specs.push({
        id: 'suppliers',
        label:
          target.supplierIds.length === 1
            ? supplierNameOf(target.supplierIds[0] ?? '')
            : t('devTools.designSamples.chip.supplierCount', {
                count: target.supplierIds.length,
              }),
        clear: { supplierIds: [] },
      });
    }
    if (target.quality100) {
      specs.push({
        id: 'quality',
        label: t('devTools.designSamples.priceCompare.chip.quality100'),
        clear: { quality100: false },
      });
    }
    if (target.minOnTime !== null) {
      specs.push({
        id: 'ontime',
        label: t('devTools.designSamples.priceCompare.chip.minOnTime', {
          rate: target.minOnTime,
        }),
        clear: { minOnTime: null },
      });
    }
    if (target.onlyNew) {
      specs.push({
        id: 'new',
        label: t('devTools.designSamples.priceCompare.chip.onlyNew'),
        clear: { onlyNew: false },
      });
    }
    return specs;
  };

  const chips: FilterChip[] = chipSpecs(query).map((spec) => ({
    id: spec.id,
    label: spec.label,
    remove: () => patch(spec.clear),
  }));

  const clearFilters = (): void => {
    patch({
      supplierIds: [],
      quality100: false,
      minOnTime: null,
      onlyNew: false,
    });
  };

  const sortLabel = (sort: CompareSort): string =>
    sort === 'price'
      ? t('devTools.designSamples.priceCompare.sortPrice')
      : t('devTools.designSamples.priceCompare.sortPerformance');

  const openBatches = (supplier: SupplierComparison): void => {
    setDetail({ line, supplier });
  };

  const applySelection = (): void => {
    if (!selectedSupplier) return;
    setApplied((previous) => ({
      ...previous,
      [line.id]: selectedSupplier.id,
    }));
    setSelected(null);
  };

  const undoApply = (): void => {
    setApplied((previous) => {
      const next = { ...previous };
      delete next[line.id];
      return next;
    });
  };

  const aiButton = narrow ? (
    <Button
      type='button'
      variant='outline'
      size='icon'
      aria-label={t('devTools.designSamples.ai.askAi')}
      data-testid='ai-open'
      onClick={() => assistantRef.current?.open()}
    >
      <SparklesIcon aria-hidden='true' className='size-4' />
    </Button>
  ) : null;

  return (
    <div className={panel?.open && wide ? 'xl:pr-112' : undefined}>
      <ListPage
        title={
          narrow
            ? t('devTools.designSamples.priceCompare.titleShort')
            : t('devTools.designSamples.priceCompare.title')
        }
        description={
          narrow
            ? undefined
            : t('devTools.designSamples.priceCompare.description')
        }
        actions={
          <div
            data-testid='pc-item-picker'
            className='flex min-w-0 flex-wrap items-center justify-end gap-2'
          >
            <div className='w-56 min-w-0 sm:w-72'>
              <SearchSelect
                id='pc-item-picker-trigger'
                value={query.item}
                onChange={selectItem}
                choices={itemChoices}
                loading={false}
                loadError={undefined}
                labels={itemPickerLabels}
              />
            </div>
            {narrow ? null : (
              <Badge variant='outline'>
                {t('devTools.designSamples.priceCompare.demoBadge')}
              </Badge>
            )}
          </div>
        }
      >
        <div className='flex flex-col gap-4'>
          <div data-testid='bom-summary' className='grid grid-cols-3 gap-2'>
            <Metric
              label={t('devTools.designSamples.priceCompare.bomLines')}
              value={String(summary.totalLines)}
            />
            <Metric
              label={t('devTools.designSamples.priceCompare.unquotedLines')}
              value={String(summary.unquotedLines)}
            />
            <Metric
              label={t('devTools.designSamples.priceCompare.estimatedSavings')}
              value={`¥ ${formatMoney(summary.estimatedSavings)}`}
              testId='summary-savings'
            />
          </div>

          <div
            data-testid='item-context'
            className={
              narrow
                ? 'flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg border border-border bg-card px-2 py-1.5 text-xs'
                : 'flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-card px-3 py-2 text-sm'
            }
          >
            <span className='font-mono text-xs text-muted-foreground'>
              {line.itemCode}
            </span>
            <span className='font-medium'>{line.itemName}</span>
            <span className='text-xs text-muted-foreground'>{line.spec}</span>
            <span className='text-xs'>
              {t('devTools.designSamples.priceCompare.neededQty', {
                qty: formatDecimal(line.qty, 4),
                unit: line.unit,
              })}
            </span>
            <span className='text-xs'>
              {t('devTools.designSamples.priceCompare.benchmarkPrice', {
                price: formatMoney(line.benchmarkPrice),
              })}
            </span>
          </div>

          <div className='flex flex-col gap-2'>
            {line.suppliers.length === 0 ? null : (
              <>
                <div className='flex flex-wrap items-center gap-2'>
                  <div className='w-full sm:w-56'>
                    <ArchivePicker
                      id='pc-supplier-filter'
                      label={t('devTools.designSamples.priceCompare.supplier')}
                      values={query.supplierIds}
                      choices={line.suppliers.map((supplier) => ({
                        value: supplier.id,
                        label: `${supplier.code} ${supplier.name}`,
                      }))}
                      labels={pickerLabels(
                        t,
                        t('devTools.designSamples.priceCompare.supplier'),
                        t('devTools.designSamples.picker.unitSupplier'),
                      )}
                      narrow={narrow}
                      onChange={(supplierIds) => patch({ supplierIds })}
                    />
                  </div>
                  <ToggleGroup
                    value={[query.sort]}
                    onValueChange={(value) => {
                      const next = value[0];
                      if (next === 'price' || next === 'performance') {
                        patch({ sort: next });
                      }
                    }}
                    aria-label={t(
                      'devTools.designSamples.priceCompare.sortLabel',
                    )}
                  >
                    <ToggleGroupItem value='price'>
                      {t('devTools.designSamples.priceCompare.sortPrice')}
                    </ToggleGroupItem>
                    <ToggleGroupItem value='performance'>
                      {t('devTools.designSamples.priceCompare.sortPerformance')}
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <Badge variant='outline' data-testid='weight-pending'>
                    {t('devTools.designSamples.priceCompare.weightPending')}
                  </Badge>
                  {aiButton}
                </div>
                <p
                  className='truncate text-xs text-muted-foreground'
                  title={t(
                    'devTools.designSamples.priceCompare.performanceRule',
                  )}
                >
                  {t('devTools.designSamples.priceCompare.performanceRule')}
                </p>
                <ActiveFilterChips chips={chips} onClear={clearFilters} />
              </>
            )}
          </div>

          {line.suppliers.length === 0 ? (
            <ItemEmpty
              title={t('devTools.designSamples.priceCompare.emptyItemTitle')}
              description={t(
                'devTools.designSamples.priceCompare.emptyItemDescription',
              )}
            />
          ) : (
            <>
              {!query.onlyNew ? (
                <section
                  data-testid='established-section'
                  className='flex flex-col gap-2'
                >
                  <SectionHeading
                    title={t(
                      'devTools.designSamples.priceCompare.establishedTitle',
                    )}
                    hint={t(
                      'devTools.designSamples.priceCompare.establishedHint',
                      {
                        count: segments.established.length,
                        sort: sortLabel(query.sort),
                      },
                    )}
                  />
                  <SupplierTable
                    rows={segments.established}
                    selectedId={selectedSupplier?.id ?? null}
                    emptyMessage={t(
                      'devTools.designSamples.priceCompare.establishedEmpty',
                    )}
                    onSelect={(supplier) =>
                      setSelected({ lineId: line.id, supplierId: supplier.id })
                    }
                    onOpenBatches={openBatches}
                  />
                </section>
              ) : null}

              <section
                data-testid='new-section'
                className='flex flex-col gap-2'
              >
                <SectionHeading
                  title={t('devTools.designSamples.priceCompare.newTitle')}
                  hint={t('devTools.designSamples.priceCompare.newHint')}
                />
                <SupplierTable
                  rows={segments.fresh}
                  selectedId={selectedSupplier?.id ?? null}
                  emptyMessage={t(
                    'devTools.designSamples.priceCompare.newEmpty',
                  )}
                  onSelect={(supplier) =>
                    setSelected({ lineId: line.id, supplierId: supplier.id })
                  }
                  onOpenBatches={openBatches}
                />
              </section>

              <section
                data-testid='apply-bar'
                aria-live='polite'
                className='rounded-lg border border-border bg-card p-3'
              >
                {selectedSupplier && selectedCost ? (
                  <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
                    <div className='flex min-w-0 flex-col gap-0.5 text-sm'>
                      <p className='min-w-0 break-words'>
                        {t(
                          'devTools.designSamples.priceCompare.selectedSupplier',
                          { name: selectedSupplier.name },
                        )}
                      </p>
                      <p className='text-xs text-muted-foreground'>
                        {t('devTools.designSamples.priceCompare.costChange', {
                          before: formatMoney(selectedCost.before),
                          after: formatMoney(selectedCost.after),
                        })}
                      </p>
                      <p
                        data-testid='savings-preview'
                        className='text-xs font-medium'
                      >
                        {savingsText(selectedCost.savings)}
                      </p>
                    </div>
                    <div className='flex flex-wrap gap-2'>
                      <Button type='button' onClick={applySelection}>
                        {t('devTools.designSamples.priceCompare.applyToBom')}
                      </Button>
                      <Button
                        type='button'
                        variant='outline'
                        onClick={() => setSelected(null)}
                      >
                        {t(
                          'devTools.designSamples.priceCompare.cancelSelection',
                        )}
                      </Button>
                    </div>
                  </div>
                ) : appliedSupplier && appliedCost ? (
                  <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
                    <div className='flex min-w-0 flex-col gap-0.5 text-sm'>
                      <p
                        data-testid='applied-note'
                        className='min-w-0 break-words'
                      >
                        {t('devTools.designSamples.priceCompare.appliedNote', {
                          name: appliedSupplier.name,
                        })}
                      </p>
                      <p className='text-xs text-muted-foreground'>
                        {t('devTools.designSamples.priceCompare.costChange', {
                          before: formatMoney(appliedCost.before),
                          after: formatMoney(appliedCost.after),
                        })}{' '}
                        · {savingsText(appliedCost.savings)}
                      </p>
                    </div>
                    <Button type='button' variant='outline' onClick={undoApply}>
                      {t('devTools.designSamples.priceCompare.undoApply')}
                    </Button>
                  </div>
                ) : (
                  <p className='text-xs text-muted-foreground'>
                    {t('devTools.designSamples.priceCompare.selectHint')}
                  </p>
                )}
              </section>
            </>
          )}

          <PriceAssistant
            ref={assistantRef}
            query={query}
            line={line}
            establishedCount={segments.established.length}
            newCount={segments.fresh.length}
            narrow={narrow}
            describePatch={(change) =>
              chipSpecs({ ...query, ...change }).map((spec) => spec.label)
            }
            onApply={patch}
            onStateChange={setPanel}
          />
          {!narrow ? <div aria-hidden='true' className='h-24' /> : null}
          <BatchDetailDialog detail={detail} onClose={() => setDetail(null)} />
        </div>
      </ListPage>
    </div>
  );
}
