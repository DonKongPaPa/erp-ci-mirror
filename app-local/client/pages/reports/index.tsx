import { resolveListState, useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';

import { DataTable } from '#components/data-table';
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
import { ListPage, ListSearch } from '#components/erp/list-page';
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
  formatCell,
  matchesReportName,
  REPORT_CATEGORIES,
  type ReportBrief,
  type ReportColumn,
  type ReportFilterSpec,
  type ReportResult,
  type ReportSchema,
  type RunReportInput,
} from './model.js';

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
        labels={archiveLabels(t, label)}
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

/** 空串 / 空数组 / 空区间都是「全部」，不提交给服务端。 */
const isAll = (value: FilterValue | undefined): boolean => {
  if (value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return value.from === '' && value.to === '';
};

/**
 * R-078 报表中心通用页：左侧按四组列服务端给得起的报表，右侧一份通用表单。
 * 筛选控件按 schema 里的 filter 类型给；所有键都来自服务端白名单，页面不自己造键。
 */
export default function ReportsPage(): ReactElement {
  const { t, i18n } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [searchParams, setSearchParams] = useSearchParams();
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
  const [dimensions, setDimensions] = useState<readonly string[]>([]);
  const [measures, setMeasures] = useState<readonly string[]>([]);
  const [pageState, setPageState] = useState({ pageIndex: 0, pageSize: 20 });
  const [result, setResult] = useState<Keyed<ReportResult> | null>(null);
  const [running, setRunning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [favoriting, setFavoriting] = useState(false);
  const [resultError, setResultError] = useState<unknown>();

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
        setFilters({});
        setDimensions([...next.dimensions]);
        setMeasures([...next.measures]);
        setPageState({ pageIndex: 0, pageSize: 20 });
        setResult(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSchemaErrorKey(selectedKey);
      });
    return () => controller.abort();
  }, [api, selectedKey, view.isPending, view.can]);

  const activeSchema = schema?.key === selectedKey ? schema.value : null;
  const activeResult = result?.key === selectedKey ? result.value : null;
  const schemaPending = selectedKey !== null && activeSchema === null && schemaErrorKey !== selectedKey;

  const inputOf = (pageIndex: number, pageSize: number): RunReportInput => ({
    filters: Object.fromEntries(
      Object.entries(filters).filter(([, value]) => !isAll(value)),
    ),
    dimensions: [...dimensions],
    measures: [...measures],
    page: pageIndex + 1,
    pageSize,
  });

  const generate = async (pageIndex: number, pageSize: number): Promise<void> => {
    if (selectedKey === null) return;
    setRunning(true);
    setResultError(undefined);
    try {
      const next = await api.request<ReportResult>({
        path: `reports/${encodeURIComponent(selectedKey)}/run`,
        method: 'POST',
        json: inputOf(pageIndex, pageSize),
      });
      setResult({ key: selectedKey, value: next });
    } catch (cause: unknown) {
      setResultError(cause);
    } finally {
      setRunning(false);
    }
  };

  const download = async (): Promise<void> => {
    if (selectedKey === null) return;
    setExporting(true);
    try {
      const csv = await api.request<string>({
        path: `reports/${encodeURIComponent(selectedKey)}/export`,
        method: 'POST',
        json: inputOf(0, 100),
      });
      const url = URL.createObjectURL(
        new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selectedKey}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL?.(url);
      toaster.show({ type: 'success', title: t('reports.exportSuccess') });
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
            {formatCell(row.original[column.key], column.type, i18n.language)}
          </span>
        ),
      })),
    [activeResult, t, i18n.language],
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
                      {activeSchema.dimensions.map((dimension) => (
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
                          onClick={() =>
                            void generate(pageState.pageIndex, pageState.pageSize)
                          }
                        >
                          {t('reports.generate')}
                        </PendingButton>
                      ) : null}
                      {exportAllowed.can ? (
                        <PendingButton busy={exporting} variant='outline' onClick={() => void download()}>
                          {t('reports.export')}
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
                  </CardContent>
                </Card>

                <section data-testid='reports-result' className='flex flex-col gap-2'>
                  <h2 className='text-base font-medium'>{t('reports.result')}</h2>
                  {resultError !== undefined ? (
                    <p role='alert' className='text-sm text-destructive'>
                      {t('reports.runFailed')}
                    </p>
                  ) : null}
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
                </section>
              </>
            ) : null}
          </div>
        </div>
      )}
    </ListPage>
  );
}
