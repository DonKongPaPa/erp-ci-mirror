/**
 * 对账表单的客户 / 供应商搜索下拉。
 *
 * 为什么不用共享的 `PartnerSearchSelect`：它读 `customers/options` 与 `suppliers/options`，
 * 需要客户 / 供应商档案的 view；财务页的人不一定有。这里走对账自己的窄读
 * `GET /reconciliation/partners?kind=…&q=…`，按对账单 view 授权，只回 id / code / name。
 * 控件仍是共享的 `SearchSelect`（Combobox 基元 + 服务端搜索）。
 */
import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

import {
  SearchSelect,
  type SearchChoice,
  type SearchSelectLabels,
} from '#components/erp/search-select';
import { archiveSelectLabels } from '#components/erp/select-labels';

import { ReconciliationClient, type PartnerRef } from './client.js';

const DEBOUNCE_MS = 250;

interface PartnerResult {
  readonly query: string;
  readonly rows: readonly PartnerRef[];
  readonly error?: unknown;
}

export function PartnerSelect({
  id,
  partnerKind,
  resourceId,
  value,
  onChange,
  selected,
  disabled,
  required,
  error: validationError,
  ariaLabel,
}: {
  readonly id?: string;
  readonly partnerKind: 'customer' | 'supplier';
  readonly resourceId: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly selected?: PartnerRef | null;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly error?: string;
  readonly ariaLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new ReconciliationClient(api), [api]);
  const view = useCan({ resource: { type: 'composite', id: resourceId }, action: 'view' });
  const [term, setTerm] = useState('');
  const [debounced, setDebounced] = useState('');
  const [result, setResult] = useState<PartnerResult | null>(null);
  const [retry, setRetry] = useState(0);
  const [picked, setPicked] = useState<PartnerRef | null>(null);
  const [presetRows, setPresetRows] = useState<readonly PartnerRef[]>([]);

  const trimmed = term.trim();
  // 预填 / 绑定带出的客户只有标识、没有摘要时（例如从客户详情带 customerId 跳来），
  // 取一页名单只为把当前值翻成名称；可搜索选项本身仍按关键字走服务端 q。
  const needsPresetLookup = value !== '' && selected?.id !== value &&
    picked?.id !== value && trimmed === '';

  useEffect(() => {
    if (!view.can || !needsPresetLookup) return;
    const controller = new AbortController();
    void client.partners(partnerKind, { pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) setPresetRows(page.items);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [client, partnerKind, view.can, needsPresetLookup]);

  useEffect(() => {
    if (trimmed === '') return;
    const timer = setTimeout(() => setDebounced(trimmed), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmed]);

  const query = trimmed === '' ? '' : debounced;
  const debouncing = trimmed !== '' && query !== trimmed;

  useEffect(() => {
    if (!view.can || query === '') return;
    const controller = new AbortController();
    void client.partners(partnerKind, { q: query, pageSize: 50 })
      .then((page) => {
        if (!controller.signal.aborted) setResult({ query, rows: page.items });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setResult({ query, rows: [], error: cause });
      });
    return () => controller.abort();
  }, [client, partnerKind, query, view.can, retry]);

  const current = query === '' || result?.query !== query ? null : result;
  const rows = useMemo<readonly PartnerRef[]>(
    () => (trimmed === '' ? [] : current?.rows ?? []),
    [trimmed, current],
  );
  const loadError = trimmed === '' ? undefined : current?.error;
  const loading = view.can && trimmed !== '' && (debouncing || current === null);

  const merged = useMemo(() => {
    const list = [...rows];
    const extras = [
      selected,
      picked,
      presetRows.find((row) => row.id === value) ?? null,
    ].filter(
      (row): row is PartnerRef =>
        row !== null && row !== undefined && row.id === value,
    );
    for (const row of extras) {
      if (!list.some((one) => one.id === row.id)) list.unshift(row);
    }
    return list;
  }, [rows, selected, picked, presetRows, value]);

  const choices = useMemo<SearchChoice[]>(
    () => merged.map((row) => {
      const label = `${row.code} ${row.name}`.trim();
      return { value: row.id, label, search: label };
    }),
    [merged],
  );

  const labels = useMemo<SearchSelectLabels>(() => ({
    ...archiveSelectLabels(t, ariaLabel),
    searchPrompt: t('erp.archiveSelect.search'),
  }), [t, ariaLabel]);

  return (
    <SearchSelect
      id={id}
      value={value}
      onChange={(next) => {
        setPicked(next === '' ? null : rows.find((row) => row.id === next) ?? null);
        onChange(next);
      }}
      choices={choices}
      loading={loading}
      loadError={loadError}
      onRetry={() => {
        setResult(null);
        setRetry((count) => count + 1);
      }}
      disabled={disabled}
      required={required}
      validationError={validationError}
      labels={labels}
      onSearch={(next) => {
        setResult(null);
        setTerm(next);
      }}
    />
  );
}
