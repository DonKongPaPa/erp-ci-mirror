import { resolveListState, useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import { DataTable } from '#components/data-table';
import { downloadCsv } from '#components/erp/list-import-export-csv';
import { DateField } from '#components/erp/date-field';
import { ItemSearchSelect } from '#components/erp/item-search-select';
import { PartnerSearchSelect } from '#components/erp/partner-search-select';
import { PersonSelect } from '#components/erp/person-select';
import {
  dictChoices, useDictEntries, useOptionPage,
} from '#components/erp/options';
import {
  SearchSelect, type SearchChoice,
} from '#components/erp/search-select';
import { FilterToggle, ListPage, ListSearch } from '#components/erp/list-page';
import { useListLocation } from '#hooks/use-list-location';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import {
  Combobox, ComboboxContent, ComboboxInput, ComboboxItem,
  ComboboxList, ComboboxTrigger,
} from '#components/ui/combobox';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Checkbox } from '#components/ui/checkbox';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import {
  formatCell,
  isAllFilter,
  matchesReportName,
  missingObjectDimensions,
  REPORT_CATEGORIES,
  requiredObjectDimensions,
  type ReportBrief,
  type ReportColumn,
  type ReportFilterSpec,
  type ReportResult,
  type ReportSchema,
  type RunReportInput,
} from './model.js';
import { chartOptionOf, type ChartGranularity } from './chart.js';
import { readUrlConfig, type FilterConfig } from './config.js';

/** 图表库只给图表视图付代价：表格视图不加载 echarts。 */
const ReportChart = lazy(() => import('#components/erp/report-chart'));

const filterConfigKey = (key: string): string => `reports:filter-config:${key}`;

function readFilterConfigs(key: string): Readonly<Record<string, FilterConfig>> {
  try {
    const raw = window.localStorage.getItem(filterConfigKey(key));
    return raw === null ? {} : JSON.parse(raw) as Record<string, FilterConfig>;
  } catch {
    return {};
  }
}

/** 报表资源上的四个入口动作；每张报表的 baseActions 与列动作由服务端再裁一次。 */
const entry = (action: string) => ({
  resource: { type: 'composite', id: 'reports' },
  action,
}) as const;

interface Keyed<T> {
  readonly key: string;
  readonly value: T;
}

type FilterValue = string | string[] | { from: string; to: string };

/** 档案类共用的文案：由页面从自己的词条里取，控件本身不含中文。 */
function archiveLabels(t: (key: string) => string, label: string) {
  return {
    ariaLabel: label,
    placeholder: t('reports.filterAll'),
    searchLabel: t('reports.filterSearch'),
    emptyLabel: t('reports.filterEmpty'),
    loadingLabel: t('reports.filterLoading'),
    errorLabel: t('reports.filterError'),
    retryLabel: t('reports.filterRetry'),
    clearLabel: t('reports.filterClear'),
  };
}

/** 枚举与字典：多选下拉，「全部」是空值，选中它清空这一项。 */
function MultiFilter({
  id, label, value, options, onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string[];
  readonly options: readonly { value: string; label: string }[];
  readonly onChange: (next: string[]) => void;
}): ReactElement {
  const { t } = useTranslation();
  const items = ['', ...options.map((option) => option.value)];
  const labelOf = (item: string): string =>
    item === '' ? t('reports.filterAll') : (options.find((option) => option.value === item)?.label ?? item);
  return (
    <Combobox
      items={items}
      itemToStringLabel={labelOf}
      multiple
      value={value}
      onValueChange={(next) => {
        const proposed = Array.isArray(next) ? next.map(String) : [];
        // 选中「全部」就是清空这一项，不把它和别的值并存。
        onChange(proposed.includes('') ? [] : proposed.filter(Boolean));
      }}
    >
      <ComboboxTrigger
        id={id}
        data-testid={id}
        aria-label={label}
        render={<Button variant='outline' className='min-w-0 justify-start font-normal' />}
      >
        <span className='min-w-0 truncate'>
          {value.length === 0 ? t('reports.filterAll') : value.map(labelOf).join(', ')}
        </span>
      </ComboboxTrigger>
      <ComboboxContent>
        <ComboboxInput aria-label={t('reports.filterSearch')} placeholder={t('reports.filterSearch')} showTrigger={false} />
        <ComboboxList>
          {(item: string) => <ComboboxItem key={item} value={item}>{labelOf(item)}</ComboboxItem>}
        </ComboboxList>
        <div className='px-2 py-1.5 text-xs text-muted-foreground'>{t('reports.filterEmpty')}</div>
      </ComboboxContent>
    </Combobox>
  );
}

/** 没有专用共享控件的档案（仓库 / 物品类目 / 项目）用共用搜索外壳 + 现成窄读端点。 */
function OptionArchiveFilter({
  id, label, path, value, onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const { items, error, loading, reload } = useOptionPage<{ id: string; code: string; name: string }>(path, true);
  const choices = useMemo<SearchChoice[]>(
    () => (items ?? []).map((row) => {
      const text = `${row.code} ${row.name}`.trim();
      return { value: row.id, label: text, search: text };
    }),
    [items],
  );
  return (
    <SearchSelect
      id={id}
      value={value}
      onChange={onChange}
      choices={choices}
      loading={loading}
      loadError={error}
      onRetry={reload}
      labels={archiveLabels(t, label)}
    />
  );
}

function DictFilter({
  id, label, dictType, value, onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly dictType: string;
  readonly value: string[];
  readonly onChange: (next: string[]) => void;
}): ReactElement {
  const { items } = useDictEntries(dictType, true);
  const options = useMemo(() => dictChoices(items), [items]);
  return <MultiFilter id={id} label={label} value={value} options={options} onChange={onChange} />;
}

/** 一个筛选项的控件由定义里的 `filter` 决定；没写的按文本。 */
function FilterControl({
  dimension, spec, value, onChange,
}: {
  readonly dimension: string;
  readonly spec: ReportFilterSpec | undefined;
  readonly value: FilterValue | undefined;
  readonly onChange: (next: FilterValue) => void;
}): ReactElement {
  const { t } = useTranslation();
  const label = t(`reporting.columns.${dimension}`);
  const type = spec?.type ?? 'text';
  const testId = `filter-${dimension}`;

  if (type === 'date') {
    if (spec?.dateMode === 'range') {
      const range = (value ?? { from: '', to: '' }) as { from: string; to: string };
      return (
        <div className='flex flex-wrap items-center gap-2'>
          <DateField
            testId={`${testId}-from`}
            value={range.from}
            onChange={(from) => onChange({ from, to: range.to })}
            ariaLabel={`${label} ${t('reports.filterFrom')}`}
          />
          <span className='text-xs text-muted-foreground'>~</span>
          <DateField
            testId={`${testId}-to`}
            value={range.to}
            onChange={(to) => onChange({ from: range.from, to })}
            ariaLabel={`${label} ${t('reports.filterTo')}`}
          />
        </div>
      );
    }
    return (
      <DateField
        testId={testId}
        value={typeof value === 'string' ? value : ''}
        onChange={onChange}
        ariaLabel={label}
      />
    );
  }
  if (type === 'minimum') {
    return (
      <Input
        id={testId}
        data-testid={testId}
        type='number'
        min={0}
        inputMode='numeric'
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  if (type === 'enum') {
    return (
      <MultiFilter
        id={testId}
        label={label}
        value={Array.isArray(value) ? value : []}
        options={(spec?.options ?? []).map((option) => ({
          value: option.value, label: t(option.label),
        }))}
        onChange={onChange}
      />
    );
  }
  if (type === 'dict') {
    return (
      <DictFilter
        id={testId}
        label={label}
        dictType={spec?.dictType ?? ''}
        value={Array.isArray(value) ? value : []}
        onChange={onChange}
      />
    );
  }
  if (type === 'partner') {
    return (
      <PartnerSearchSelect
        id={testId}
        value={typeof value === 'string' ? value : ''}
        onChange={onChange}
        kind={spec?.kind}
        labels={archiveLabels(t, label)}
      />
    );
  }
  if (type === 'item') {
    return (
      <ItemSearchSelect
        id={testId}
        value={typeof value === 'string' ? value : ''}
        onChange={onChange}
        labels={archiveLabels(t, label)}
      />
    );
  }
  if (type === 'user') {
    return (
      <PersonSelect
        id={testId}
        value={typeof value === 'string' ? value : ''}
        onChange={onChange}
        labels={{
          ...archiveLabels(t, label),
          // R028-02：人员筛选也是「先输入再搜索」，打开时只给提示，不拉名单。
          searchPrompt: t('erp.personSelect.searchPrompt'),
        }}
      />
    );
  }
  if (type === 'warehouse') {
    return <OptionArchiveFilter id={testId} label={label} path='warehouses' value={typeof value === 'string' ? value : ''} onChange={onChange} />;
  }
  if (type === 'itemCategory') {
    return <OptionArchiveFilter id={testId} label={label} path='item-categories' value={typeof value === 'string' ? value : ''} onChange={onChange} />;
  }
  if (type === 'project') {
    return <DictFilter id={testId} label={label} dictType='project' value={Array.isArray(value) ? value : []} onChange={onChange} />;
  }
  return (
    <Input
      id={testId}
      data-testid={testId}
      value={typeof value === 'string' ? value : ''}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** 收起筛选时仍显示的常用项：时间与对象（物品 / 仓库）；必填对象维度无论是否常用都保留。 */
const COMMON_DIMENSIONS: ReadonlySet<string> = new Set(['date', 'item', 'warehouse']);

/**
 * R-078 报表中心通用页：左侧按四组列服务端给得起的报表，右侧一份通用表单。
 * 筛选控件按 schema 里的 filter 类型给；所有键都来自服务端白名单，页面不自己造键。
 */
export default function ReportsPage(): ReactElement {
  const { t, i18n } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // 生成时写 cfg 会改 searchParams；用 ref 读当前 URL，避免 schema effect 依赖 URL 反复重置表单。
  const searchParamsRef = useRef(searchParams);
  const selectedKey = searchParams.get('key');
  const { q, setSearch } = useListLocation();
  const view = useCan(entry('view'));
  const run = useCan(entry('run'));
  const exportAllowed = useCan(entry('export'));
  const favorite = useCan(entry('favorite'));

  const [items, setItems] = useState<readonly ReportBrief[]>([]);
  const [favorites, setFavorites] = useState<readonly string[]>([]);
  const [listPending, setListPending] = useState(true);
  const [schema, setSchema] = useState<Keyed<ReportSchema> | null>(null);
  const [schemaErrorKey, setSchemaErrorKey] = useState<string | null>(null);
  const [filters, setFilters] = useState<Readonly<Record<string, FilterValue>>>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dimensions, setDimensions] = useState<readonly string[]>([]);
  const [measures, setMeasures] = useState<readonly string[]>([]);
  const [pageState, setPageState] = useState({ pageIndex: 0, pageSize: 20 });
  const [result, setResult] = useState<Keyed<ReportResult> | null>(null);
  const [running, setRunning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [favoriting, setFavoriting] = useState(false);
  const [resultError, setResultError] = useState<unknown>();
  const [viewMode, setViewMode] = useState<'table' | 'chart'>('table');
  const [granularity, setGranularity] = useState<ChartGranularity>('day');
  const [filterConfigName, setFilterConfigName] = useState('');
  const [savedConfigs, setSavedConfigs] = useState<Readonly<Record<string, FilterConfig>>>({});

  // 标题取服务端白名单里自带的 titleKey，不用键前缀拼一个可能不存在的词条款。
  const selectedBrief = items.find((item) => item.key === selectedKey);
  // 名称搜索只在左侧目录收窄，不改右侧已打开报表的 schema / 结果。
  const visible = useMemo(
    () => items.filter((item) => matchesReportName(q, t(item.titleKey))),
    [items, q, t],
  );

  useEffect(() => {
    if (view.isPending || !view.can) return;
    const controller = new AbortController();
    void Promise.all([
      api.request<{ items: readonly ReportBrief[] }>({
        path: 'reports', signal: controller.signal,
      }),
      api.request<{ items: readonly ReportBrief[] }>({
        path: 'reports/favorites', signal: controller.signal,
      }),
    ])
      .then(([list, fav]) => {
        if (controller.signal.aborted) return;
        setItems(list.items);
        setFavorites(fav.items.map((item) => item.key));
      })
      .catch(() => {
        if (!controller.signal.aborted) setSchemaErrorKey('reports');
      })
      .finally(() => {
        if (!controller.signal.aborted) setListPending(false);
      });
    return () => controller.abort();
  }, [api, view.isPending, view.can]);

  useEffect(() => {
    searchParamsRef.current = searchParams;
  }, [searchParams]);

  useEffect(() => {
    if (selectedKey === null || view.isPending || !view.can) return;
    const controller = new AbortController();
    void api
      .request<ReportSchema>({
        path: `reports/${encodeURIComponent(selectedKey)}/schema`,
        signal: controller.signal,
      })
      .then((next) => {
        if (controller.signal.aborted) return;
        setSchema({ key: selectedKey, value: next });
        setSchemaErrorKey(null);
        // 筛选配置随 URL 恢复：键先过服务端白名单，页面不因为 URL 里塞的键越权取数。
        const restored = readUrlConfig(new URLSearchParams(searchParamsRef.current), next);
        setFilters(restored?.filters ?? {});
        setDimensions(restored?.dimensions ?? [...next.dimensions]);
        setMeasures(restored?.measures ?? [...next.measures]);
        setPageState({ pageIndex: 0, pageSize: 20 });
        setResult(null);
        setFiltersOpen(false);
        setViewMode('table');
        setSavedConfigs(readFilterConfigs(selectedKey));
      })
      .catch(() => {
        if (!controller.signal.aborted) setSchemaErrorKey(selectedKey);
      });
    return () => controller.abort();
  }, [api, selectedKey, view.isPending, view.can]);

  const activeSchema = schema?.key === selectedKey ? schema.value : null;
  const activeResult = result?.key === selectedKey ? result.value : null;
  const schemaPending = selectedKey !== null && activeSchema === null && schemaErrorKey !== selectedKey;

  // RS-RPT-002：按定义里的 filter 类型判定必填对象维度；一个都没选时不生成、不导出。
  const requiredDimensions = useMemo(
    () => (activeSchema === null ? [] : requiredObjectDimensions(activeSchema)),
    [activeSchema],
  );
  const missingRequired = useMemo(
    () => (activeSchema === null ? [] : missingObjectDimensions(activeSchema, filters)),
    [activeSchema, filters],
  );
  const blocked = missingRequired.length > 0;
  const missingLabels = missingRequired.map((dimension) => t(`reporting.columns.${dimension}`));
  const requiredHint =
    missingLabels.length === 0
      ? null
      : missingLabels.length === 1
        ? t('reports.requiredDimension', { field: missingLabels.join('') })
        : t('reports.requiredDimensions', {
            fields: missingLabels.join(t('reports.dimensionOr')),
          });
  const appliedFilterCount = Object.values(filters).filter((value) => !isAllFilter(value)).length;
  // RS-RPT-003：收起时只留常用项与必填对象维度，展开时回到定义的完整白名单。
  const visibleDimensions =
    activeSchema === null
      ? []
      : filtersOpen
        ? activeSchema.dimensions
        : activeSchema.dimensions.filter(
            (dimension) =>
              COMMON_DIMENSIONS.has(dimension) || requiredDimensions.includes(dimension),
          );

  const inputOf = (pageIndex: number, pageSize: number): RunReportInput => ({
    filters: Object.fromEntries(
      Object.entries(filters).filter(([, value]) => !isAllFilter(value)),
    ),
    dimensions: [...dimensions],
    measures: [...measures],
    page: pageIndex + 1,
    pageSize,
  });

  const rememberConfig = (): void => {
    if (selectedKey === null) return;
    const config: FilterConfig = { filters, dimensions, measures };
    setSearchParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.set('cfg', JSON.stringify(config));
        return next;
      },
      { replace: true },
    );
  };

  const generate = async (pageIndex: number, pageSize: number): Promise<boolean> => {
    if (selectedKey === null || blocked) return false;
    setRunning(true);
    setResultError(undefined);
    try {
      const input = inputOf(pageIndex, pageSize);
      const next = await api.request<ReportResult>({
        path: `reports/${encodeURIComponent(selectedKey)}/run`,
        method: 'POST',
        json: input,
      });
      setResult({ key: selectedKey, value: next });
      rememberConfig();
      return true;
    } catch (cause: unknown) {
      setResultError(cause);
      return false;
    } finally {
      setRunning(false);
    }
  };

  const download = async (): Promise<boolean> => {
    if (selectedKey === null || blocked) return false;
    setExporting(true);
    try {
      const csv = await api.request<string>({
        path: `reports/${encodeURIComponent(selectedKey)}/export`,
        method: 'POST',
        json: inputOf(0, 100),
      });
      downloadCsv(`${selectedKey}.csv`, csv);
      toaster.show({ type: 'success', title: t('reports.exportSuccess') });
      return true;
    } catch {
      toaster.show({
        type: 'error',
        title: t('reports.exportFailed'),
        description: t('reports.exportFailedDetail'),
      });
      return false;
    } finally {
      setExporting(false);
    }
  };

  /** RS-RPT-004 一键生成并导出：同一份输入先出表，再下载 CSV。 */
  const generateAndExport = async (): Promise<void> => {
    if (selectedKey === null || blocked) return;
    setExporting(true);
    setResultError(undefined);
    try {
      const generated = await generate(pageState.pageIndex, pageState.pageSize);
      const exported = generated && await download();
      // 两步都成功才报成功；失败提示由 generate / download 各自的出口给出，不重复弹。
      if (generated && exported) {
        toaster.show({ type: 'success', title: t('reports.generateExportSuccess') });
      }
    } catch {
      toaster.show({
        type: 'error',
        title: t('reports.exportFailed'),
        description: t('reports.exportFailedDetail'),
      });
    } finally {
      setExporting(false);
    }
  };

  const saveFilterConfig = (): void => {
    if (selectedKey === null || filterConfigName.trim() === '') return;
    const next = {
      ...savedConfigs,
      [filterConfigName.trim()]: { filters, dimensions, measures },
    };
    setSavedConfigs(next);
    try {
      window.localStorage.setItem(filterConfigKey(selectedKey), JSON.stringify(next));
    } catch {
      // 无痕模式下存不了：本次会话仍然能用，提示由成功 toast 之外的路径给出。
    }
    toaster.show({ type: 'success', title: t('reports.filterConfigSaved') });
  };

  const applyFilterConfig = (name: string): void => {
    const config = savedConfigs[name];
    if (config === undefined || activeSchema === null) return;
    setFilters(config.filters);
    setDimensions(config.dimensions.filter((key) => activeSchema.dimensions.includes(key)));
    setMeasures(config.measures.filter((key) => activeSchema.measures.includes(key)));
  };

  /** RS-RPT-003：重置筛选回到打开报表时的初始状态；不自动重新生成（本页改筛选从不自动出数）。 */
  const resetFilters = (): void => {
    if (activeSchema === null) return;
    setFilters({});
    setDimensions([...activeSchema.dimensions]);
    setMeasures([...activeSchema.measures]);
    setResult(null);
    setResultError(undefined);
    setPageState({ pageIndex: 0, pageSize: 20 });
    setFiltersOpen(false);
    setSearchParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.delete('cfg');
        return next;
      },
      { replace: true },
    );
  };

  const toggleFavorite = async (): Promise<void> => {
    if (selectedKey === null) return;
    setFavoriting(true);
    const wasFavorite = favorites.includes(selectedKey);
    try {
      await api.request<{ favorited: boolean }>({
        path: `reports/${encodeURIComponent(selectedKey)}/favorite`,
        method: wasFavorite ? 'DELETE' : 'POST',
      });
      setFavorites((current) =>
        wasFavorite
          ? current.filter((key) => key !== selectedKey)
          : [...current, selectedKey],
      );
    } finally {
      setFavoriting(false);
    }
  };

  const columns = useMemo<ColumnDef<Record<string, string | number | null>>[]>(
    () =>
      (activeResult?.columns ?? []).map((column: ReportColumn) => ({
        id: column.key,
        header: t(column.labelKey),
        cell: ({ row }) => (
          <span
            className={
              column.type === 'number'
                ? 'block text-right tabular-nums'
                : 'block break-words'
            }
          >
            {formatCell(
              row.original[column.key],
              column.type,
              i18n.language,
              column.money === true,
            )}
          </span>
        ),
      })),
    [activeResult, t, i18n.language],
  );

  const chartOption = useMemo(
    () => (activeResult === null ? null : chartOptionOf(activeResult, granularity, t)),
    [activeResult, granularity, t],
  );

  const toggle = (
    key: string,
    values: readonly string[],
    setValues: (next: readonly string[]) => void,
  ): void =>
    setValues(
      values.includes(key) ? values.filter((item) => item !== key) : [...values, key],
    );

  const columnOf = (dimension: string): ReportColumn | undefined =>
    activeSchema?.columns.find((column) => column.key === dimension);

  return (
    <ListPage title={t('reports.title')} description={t('reports.description')}>
      {view.isPending ? <p className='text-sm'>{t('reports.loading')}</p> : null}
      {!view.isPending && !view.can ? (
        <p role='alert' className='text-sm text-destructive'>
          {t('reports.denied')}
        </p>
      ) : (
        <div className='flex flex-col gap-4 md:flex-row'>
          <nav
            aria-label={t('reports.groups.title')}
            className='flex flex-col gap-4 md:w-56 md:shrink-0'
          >
            <ListSearch
              value={q}
              onSearch={setSearch}
              label={t('reports.search')}
              focusOnMount
            />
            {REPORT_CATEGORIES.map((category) => {
              const group = visible.filter((item) => item.category === category);
              if (group.length === 0) return null;
              return (
                <section key={category} className='flex flex-col gap-1'>
                  <h2 className='text-sm font-medium'>
                    {t(`reports.groups.${category}`)}
                  </h2>
                  {group.map((item) => (
                    <Button
                      key={item.key}
                      variant={item.key === selectedKey ? 'secondary' : 'ghost'}
                      className='justify-start text-left text-sm'
                      onClick={() =>
                        setSearchParams(
                          (old) => {
                            const next = new URLSearchParams(old);
                            next.set('key', item.key);
                            return next;
                          },
                          { replace: false },
                        )
                      }
                    >
                      <span className='min-w-0 truncate'>{t(item.titleKey)}</span>
                    </Button>
                  ))}
                </section>
              );
            })}
            {/* RS-RPT-026：报表中心只加入口，库存明细与流水仍由 INV 域的库存查询页负责。 */}
            <section className='flex flex-col gap-1' aria-label={t('reports.stockQueryEntry')}>
              <Button
                variant='ghost'
                className='justify-start text-left text-sm'
                onClick={() => { void navigate('/stock'); }}
              >
                {t('reports.stockQueryEntry')}
              </Button>
              <p className='px-3 text-xs text-muted-foreground'>
                {t('reports.stockQueryHint')}
              </p>
            </section>
            {!listPending && items.length === 0 ? (
              <p className='text-sm text-muted-foreground'>
                {t('reports.noReports')}
              </p>
            ) : null}
            {!listPending && items.length > 0 && visible.length === 0 ? (
              <p className='text-sm text-muted-foreground'>
                {t('reports.noMatch')}
              </p>
            ) : null}
          </nav>

          <div className='flex min-w-0 flex-1 flex-col gap-4'>
            {selectedKey === null ? (
              <Card>
                <CardContent className='text-sm text-muted-foreground'>
                  {t('reports.empty')}
                </CardContent>
              </Card>
            ) : null}
            {selectedKey !== null && schemaPending ? (
              <p className='text-sm'>{t('reports.loading')}</p>
            ) : null}
            {selectedKey !== null && schemaErrorKey === selectedKey ? (
              <p role='alert' className='text-sm text-destructive'>
                {t('reports.loadFailed')}
              </p>
            ) : null}
            {selectedKey !== null && activeSchema !== null ? (
              <>
                <Card>
                  <CardHeader className='flex flex-col gap-1'>
                    <CardTitle className='text-base'>
                      {t(selectedBrief?.titleKey ?? 'reports.untitledReport')}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className='flex flex-col gap-4'>
                    <fieldset className='flex flex-col gap-2'>
                      <legend className='text-sm font-medium'>
                        {t('reports.filters')}
                      </legend>
                      <div className='flex flex-wrap items-center gap-2'>
                        <FilterToggle
                          expanded={filtersOpen}
                          applied={appliedFilterCount}
                          label={t(
                            filtersOpen ? 'reports.collapseFilters' : 'reports.expandFilters',
                          )}
                          onClick={() => setFiltersOpen((open) => !open)}
                        />
                        <Button variant='outline' onClick={resetFilters}>
                          {t('reports.resetFilters')}
                        </Button>
                      </div>
                      {visibleDimensions.map((dimension) => (
                        <div key={dimension} className='flex flex-col gap-1'>
                          <label
                            htmlFor={`filter-${dimension}`}
                            className='text-xs text-muted-foreground'
                          >
                            {t(`reporting.columns.${dimension}`)}
                          </label>
                          <FilterControl
                            dimension={dimension}
                            spec={columnOf(dimension)?.filter}
                            value={filters[dimension]}
                            onChange={(value) =>
                              setFilters({ ...filters, [dimension]: value })
                            }
                          />
                        </div>
                      ))}
                    </fieldset>
                    <fieldset className='flex flex-col gap-2'>
                      <legend className='text-sm font-medium'>
                        {t('reports.dimensions')}
                      </legend>
                      {activeSchema.dimensions.map((dimension) => (
                        <label key={dimension} className='flex items-center gap-2 text-sm'>
                          <Checkbox
                            data-testid={`dimension-${dimension}`}
                            checked={dimensions.includes(dimension)}
                            onCheckedChange={() =>
                              toggle(dimension, dimensions, setDimensions)
                            }
                          />
                          {t(`reporting.columns.${dimension}`)}
                        </label>
                      ))}
                    </fieldset>
                    <fieldset className='flex flex-col gap-2'>
                      <legend className='text-sm font-medium'>
                        {t('reports.measures')}
                      </legend>
                      {activeSchema.measures.map((measure) => (
                        <label key={measure} className='flex items-center gap-2 text-sm'>
                          <Checkbox
                            data-testid={`measure-${measure}`}
                            checked={measures.includes(measure)}
                            onCheckedChange={() =>
                              toggle(measure, measures, setMeasures)
                            }
                          />
                          {t(`reporting.columns.${measure}`)}
                        </label>
                      ))}
                    </fieldset>
                    <div className='flex flex-wrap gap-2'>
                      {run.can ? (
                        <PendingButton
                          busy={running}
                          disabled={blocked}
                          onClick={() =>
                            void generate(pageState.pageIndex, pageState.pageSize)
                          }
                        >
                          {t('reports.generate')}
                        </PendingButton>
                      ) : null}
                      {exportAllowed.can ? (
                        <PendingButton
                          busy={exporting}
                          variant='outline'
                          disabled={blocked}
                          onClick={() => void download()}
                        >
                          {t('reports.export')}
                        </PendingButton>
                      ) : null}
                      {run.can && exportAllowed.can ? (
                        <PendingButton
                          busy={exporting}
                          variant='outline'
                          disabled={blocked}
                          onClick={() => void generateAndExport()}
                        >
                          {t('reports.generateAndExport')}
                        </PendingButton>
                      ) : null}
                      {favorite.can ? (
                        <PendingButton
                          busy={favoriting}
                          variant='outline'
                          onClick={() => void toggleFavorite()}
                        >
                          {t(
                            favorites.includes(selectedKey)
                              ? 'reports.unfavorite'
                              : 'reports.favorite',
                          )}
                        </PendingButton>
                      ) : null}
                    </div>
                    {requiredHint !== null ? (
                      <p
                        data-testid='reports-required-hint'
                        className='text-sm text-muted-foreground'
                      >
                        {requiredHint}
                      </p>
                    ) : null}
                    <fieldset className='flex flex-col gap-2'>
                      <legend className='text-sm font-medium'>
                        {t('reports.filterConfig')}
                      </legend>
                      <div className='flex flex-wrap items-center gap-2'>
                        <Input
                          data-testid='filter-config-name'
                          aria-label={t('reports.filterConfigName')}
                          placeholder={t('reports.filterConfigName')}
                          value={filterConfigName}
                          onChange={(event) => setFilterConfigName(event.target.value)}
                        />
                        <Button variant='outline' onClick={saveFilterConfig}>
                          {t('reports.filterConfigSave')}
                        </Button>
                      </div>
                      {Object.keys(savedConfigs).length === 0 ? (
                        <p className='text-xs text-muted-foreground'>
                          {t('reports.filterConfigMissing')}
                        </p>
                      ) : (
                        <div className='flex flex-wrap gap-2'>
                          {Object.keys(savedConfigs).map((name) => (
                            <Button
                              key={name}
                              variant='ghost'
                              onClick={() => applyFilterConfig(name)}
                              aria-label={`${t('reports.filterConfigApply')}：${name}`}
                            >
                              {name}
                            </Button>
                          ))}
                        </div>
                      )}
                    </fieldset>
                  </CardContent>
                </Card>

                <section data-testid='reports-result' className='flex flex-col gap-2'>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <h2 className='text-base font-medium'>{t('reports.result')}</h2>
                    <div className='flex flex-wrap items-center gap-2'>
                      <Button
                        variant={viewMode === 'table' ? 'secondary' : 'ghost'}
                        aria-pressed={viewMode === 'table'}
                        onClick={() => setViewMode('table')}
                      >
                        {t('reports.viewTable')}
                      </Button>
                      <Button
                        variant={viewMode === 'chart' ? 'secondary' : 'ghost'}
                        aria-pressed={viewMode === 'chart'}
                        onClick={() => setViewMode('chart')}
                      >
                        {t('reports.viewChart')}
                      </Button>
                      {viewMode === 'chart' ? (
                        <Select
                          items={[
                            { value: 'day', label: t('reports.chartGranularityDay') },
                            { value: 'month', label: t('reports.chartGranularityMonth') },
                            { value: 'year', label: t('reports.chartGranularityYear') },
                          ]}
                          value={granularity}
                          onValueChange={(next) => setGranularity(String(next) as ChartGranularity)}
                        >
                          <SelectTrigger
                            size='sm'
                            aria-label={t('reports.chartGranularity')}
                            data-testid='chart-granularity'
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value='day'>{t('reports.chartGranularityDay')}</SelectItem>
                            <SelectItem value='month'>{t('reports.chartGranularityMonth')}</SelectItem>
                            <SelectItem value='year'>{t('reports.chartGranularityYear')}</SelectItem>
                          </SelectContent>
                        </Select>
                      ) : null}
                    </div>
                  </div>
                  {resultError !== undefined ? (
                    <p role='alert' className='text-sm text-destructive'>
                      {t('reports.runFailed')}
                    </p>
                  ) : null}
                  {viewMode === 'chart' ? (
                    chartOption === null || chartOption.series.length === 0 ? (
                      <p className='text-sm text-muted-foreground'>{t('reports.emptyResult')}</p>
                    ) : (
                      <Suspense fallback={<p className='text-sm'>{t('reports.loading')}</p>}>
                        <ReportChart option={chartOption} />
                      </Suspense>
                    )
                  ) : (
                    <DataTable<Record<string, string | number | null>>
                      columns={columns}
                      data={activeResult?.items ?? []}
                      manualPagination
                      rowCount={activeResult?.total ?? 0}
                      paginationState={pageState}
                      onPaginationChange={(updater) => {
                        const next =
                          typeof updater === 'function' ? updater(pageState) : updater;
                        setPageState(next);
                        void generate(next.pageIndex, next.pageSize);
                      }}
                      pageSizeOptions={[20, 50, 100]}
                      loading={running}
                      listState={resolveListState(
                        { data: activeResult, error: resultError, isPending: running },
                        activeResult?.items.length ?? 0,
                      )}
                      onRetry={() => void generate(pageState.pageIndex, pageState.pageSize)}
                      emptyMessage={t('reports.emptyResult')}
                      showSelectedCount={false}
                    />
                  )}
                </section>
              </>
            ) : null}
          </div>
        </div>
      )}
    </ListPage>
  );
}
