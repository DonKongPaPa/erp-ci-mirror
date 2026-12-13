/**
 * 单据表单共用的下拉来源（R-072）：业务字典取值、人员选项、部门选项。
 * 两个选项端点都是收窄过的：人员只回标识、姓名、部门标识与部门名称，
 * 不按邮箱、手机号、工号匹配，也不回这些列。调用方按 `bizDict.view` / `bizOptions.view`
 * 判断有没有资格取数，这里只负责取数与拼成选项。
 */
import { useApiClient, type ApiClient } from '@nocobase/app-client';
import { useCallback, useEffect, useState } from 'react';

import type { EntityPage } from '#components/erp/list-state';

/** 下拉的一项。`disabled` 只让旧的停用取值仍显示得出名字。 */
export interface OptionChoice {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface OptionPage<T> {
  readonly items: readonly T[] | undefined;
  readonly error: unknown;
  readonly loading: boolean;
  readonly reload: () => void;
}

const PAGE_SIZE = 100;
/**
 * `person-options` 的 pageSize 上限是 20（R-072 的接口契约）。按 100 请求会 400，
 * 于是所有选人的下拉都取不到数；这里按端点上限分页。
 */
const PERSON_PAGE_SIZE = 20;
const MAX_PAGES = 10;
/**
 * 同一 path 的选项只取一次，60 秒内复用：一页表单里同名下拉常常挂好几份，
 * 卸载重挂也不该再发一遍。缓存按 ApiClient 实例分组，再按 path + pageSize 分键
 * （人员的 pageSize 是 20）；换会话不会读到上一个身份取过的名单。
 */
const CACHE_TTL_MS = 60_000;
interface CachedOptions {
  readonly data: readonly unknown[];
  readonly ts: number;
}
const optionCaches = new WeakMap<ApiClient, Map<string, CachedOptions>>();
const optionInflights = new WeakMap<
  ApiClient,
  Map<string, Promise<readonly unknown[]>>
>();

function cacheKeyOf(path: string, pageSize: number, q: string): string {
  return `${pageSize}\u0000${q}\u0000${path}`;
}

function cacheOf(api: ApiClient): Map<string, CachedOptions> {
  let cache = optionCaches.get(api);
  if (!cache) {
    cache = new Map();
    optionCaches.set(api, cache);
  }
  return cache;
}

function inflightOf(
  api: ApiClient,
): Map<string, Promise<readonly unknown[]>> {
  let inflight = optionInflights.get(api);
  if (!inflight) {
    inflight = new Map();
    optionInflights.set(api, inflight);
  }
  return inflight;
}

/** 先取第一页拿 total，剩下的页一次并发发出；整批结果进模块级缓存。 */
async function fetchOptionPages<T>(
  api: ApiClient,
  path: string,
  pageSize: number,
  q: string,
): Promise<readonly T[]> {
  const key = cacheKeyOf(path, pageSize, q);
  const cache = cacheOf(api);
  const inflight = inflightOf(api);
  const cached = cache.get(key);
  if (cached) {
    if (Date.now() - cached.ts < CACHE_TTL_MS) return cached.data as readonly T[];
    cache.delete(key);
  }
  const pending = inflight.get(key);
  if (pending) return pending as Promise<readonly T[]>;

  const separator = path.includes('?') ? '&' : '?';
  // q 走服务端：搜索词不进浏览器全量缓存的键之外，还得到达端点的 q 参数。
  // 不传 q 时请求与旧版逐字节一致，现有调用点不受影响。
  const querySuffix = q === '' ? '' : `&q=${encodeURIComponent(q)}`;
  const pagePath = (page: number): string =>
    `${path}${separator}page=${page}&pageSize=${pageSize}${querySuffix}`;
  const request = (async () => {
    // 第一页拿 total，剩下所有页一次并发发出：不再一页 await 完才发下一页。
    const first = await api.request<EntityPage<T>>({ path: pagePath(1) });
    const collected: T[] = [...first.items];
    // 没有 total 的端点一页回完；有 total 时按 remaining/pageSize 算剩余页数，最多 MAX_PAGES 页。
    const remaining =
      first.total === undefined || first.items.length === 0
        ? 0
        : Math.min(
            Math.ceil((first.total - collected.length) / pageSize),
            MAX_PAGES - 1,
          );
    if (remaining > 0) {
      const chunks = await Promise.all(
        Array.from({ length: remaining }, (_, index) =>
          api.request<EntityPage<T>>({ path: pagePath(index + 2) }),
        ),
      );
      for (const chunk of chunks) collected.push(...chunk.items);
    }
    cache.set(key, { data: collected, ts: Date.now() });
    return collected as readonly unknown[];
  })();
  inflight.set(key, request);
  const clear = (): void => {
    if (inflight.get(key) === request) inflight.delete(key);
  };
  void request.then(clear, clear);
  return request as Promise<readonly T[]>;
}

/** 按 value 去重：`department-options` 这类端点没有 total，重键兜底在选项层做。 */
function uniqueChoices(choices: readonly OptionChoice[]): OptionChoice[] {
  const seen = new Set<string>();
  return choices.filter((choice) => {
    if (seen.has(choice.value)) return false;
    seen.add(choice.value);
    return true;
  });
}

/**
 * 把一个列表端点按页读完；`enabled` 为假时不发请求。
 * `q` 是可选的服务端搜索词：传了就随 page/pageSize 一起发到端点，由端点过滤；
 * 不传时不改变任何现有调用点的请求形状。
 */
export function useOptionPage<T>(
  path: string,
  enabled: boolean,
  pageSize = PAGE_SIZE,
  q = '',
): OptionPage<T> {
  const api = useApiClient();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    path: string;
    data?: T[];
    error?: unknown;
  }>({ path: '' });

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      // reload 之后即使同一 path 已有缓存，也要重新取。
      if (revision > 0) cacheOf(api).delete(cacheKeyOf(path, pageSize, q));
      const data = await fetchOptionPages<T>(api, path, pageSize, q);
      if (!controller.signal.aborted) setResult({ path, data: [...data] });
    };
    void load().catch((error: unknown) => {
      if (!controller.signal.aborted) setResult({ path, error });
    });
    return () => controller.abort();
  }, [api, path, enabled, revision, pageSize, q]);

  const reload = useCallback(() => {
    cacheOf(api).delete(cacheKeyOf(path, pageSize, q));
    setRevision((value) => value + 1);
  }, [api, path, pageSize, q]);
  const current = result.path === path;
  const data = current ? result.data : undefined;
  const error = current ? result.error : undefined;
  return {
    items: data,
    error,
    loading: enabled && data === undefined && error === undefined,
    reload,
  };
}

/** R-072 的字典取值；页面只用在用的，已停用且被老单据引用的由调用方补成不可选项。 */
export interface DictEntry {
  readonly id: string;
  readonly dictType: string;
  readonly code: string;
  readonly name: string;
  readonly rate: number | null;
  readonly isDefault: boolean;
  readonly sort: number;
}

export function useDictEntries(
  dictType: string,
  enabled: boolean,
): OptionPage<DictEntry> {
  return useOptionPage<DictEntry>(
    `biz-dict/entries?dictType=${encodeURIComponent(dictType)}&status=active`,
    enabled,
  );
}

/** 字典下拉：接口按 sort、code 升序，默认项在最前（R-072 的「设常用」）。 */
export function dictChoices(
  entries: readonly DictEntry[] | undefined,
): OptionChoice[] {
  return uniqueChoices(
    [...(entries ?? [])]
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sort - b.sort)
      .map((entry) => ({ value: entry.code, label: entry.name })),
  );
}

/**
 * 字典默认 code（按 code 取值的字典用，如 settlement / project）。
 * 税率请改用 `defaultDictRate`：tax_rate 的 code 是 TR-xx，不是给明细填的数值。
 */
export function defaultDictCode(entries: readonly DictEntry[] | undefined): string {
  const sorted = [...(entries ?? [])].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sort - b.sort,
  );
  return sorted[0]?.code ?? '';
}

function sortedByDefault(entries: readonly DictEntry[] | undefined): DictEntry[] {
  return [...(entries ?? [])].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sort - b.sort,
  );
}

/** 默认税率档位：沿用「设常用优先、sort 次之」的排序，但取 rate（R-072 不变量 2）。 */
export function defaultDictRate(entries: readonly DictEntry[] | undefined): string {
  const rate = sortedByDefault(entries)[0]?.rate;
  return rate === null || rate === undefined ? '' : String(rate);
}

/** 税率档位下拉：value 是字典的 rate（数值字符串），label 是字典名称；无数值的项不成档位。 */
export function taxRateChoices(
  entries: readonly DictEntry[] | undefined,
): OptionChoice[] {
  return uniqueChoices(
    sortedByDefault(entries)
      .filter((entry) => entry.rate !== null && entry.rate !== undefined)
      .map((entry) => ({ value: String(entry.rate), label: entry.name })),
  );
}

export interface PersonOption {
  readonly userId: string;
  readonly name: string;
  readonly departmentId: string | null;
  readonly departmentName: string | null;
}

/** 选人下拉的显示文字：姓名，带部门名称时用「姓名 · 部门」。 */
export function personOptionLabel(person: PersonOption): string {
  const name = person.name === '' ? person.userId : person.name;
  return person.departmentName === null || person.departmentName === ''
    ? name
    : `${name} · ${person.departmentName}`;
}

/** 打字到发请求之间的等待；与设计约定的 250–300 毫秒一致。 */
export const PERSON_SEARCH_DEBOUNCE_MS = 275;

/**
 * R028-02：人员选项改成服务端搜索。
 *
 * `term` 是用户正在输入的原文；去空白后为空时不发请求（返回空列表），
 * 防抖 250–300 毫秒后带 q 取一页。缓存沿用 `useOptionPage` 的按关键字缓存
 * （同一 ApiClient、同一 q，60 秒内复用）。不再有不带 q 的请求。
 */
export function usePersonOptions(
  enabled: boolean,
  term: string,
): OptionPage<PersonOption> {
  // 初值取当前输入：挂载时已经有关键字（例如按登录人姓名回填）就立即搜，
  // 其余情况由下面的定时器在防抖后写入；清空输入时派生值直接为空，
  // 不靠 effect 里同步 setState（那会触发级联渲染，lint 也不允许）。
  const [debounced, setDebounced] = useState(term.trim());
  useEffect(() => {
    const next = term.trim();
    if (next === '') return;
    const timer = setTimeout(() => setDebounced(next), PERSON_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [term]);
  const query = term.trim() === '' ? '' : debounced;
  const page = useOptionPage<PersonOption>(
    'person-options',
    enabled && query !== '',
    PERSON_PAGE_SIZE,
    query,
  );
  // 防抖窗口里也算「正在搜」：页面据此等结果，不要先按空结果渲染一次。
  const debouncing = enabled && term.trim() !== '' && query !== term.trim();
  if (!enabled || query === '') {
    return {
      items: [],
      error: undefined,
      loading: debouncing,
      reload: page.reload,
    };
  }
  return { ...page, loading: page.loading || debouncing };
}

/**
 * 按标识取一人的摘要，给筛选控件回显用（R028-02 尾巴 C / D-149）。
 *
 * 地址栏只留标识，刷新后控件要显示那个人的姓名。走 `person-options` 的显式
 * `userId` 入参 —— 不是不带 q 的枚举，一次一个标识；`enabled` 为假或标识为空时
 * 不发请求。取不到（停用、离职、范围外、没有授权）时返回 undefined，控件留在占位。
 */
export function usePersonOption(
  userId: string,
  enabled: boolean,
): PersonOption | undefined {
  const page = useOptionPage<PersonOption>(
    `person-options?userId=${encodeURIComponent(userId)}`,
    enabled && userId !== '',
    // D1：回显走同一个端点，pageSize 上限也是 20；不传就落到默认的 100，
    // 端点回 400，控件退回「请选择」。
    PERSON_PAGE_SIZE,
  );
  return page.items?.[0];
}

export function personChoices(
  people: readonly PersonOption[] | undefined,
): OptionChoice[] {
  return uniqueChoices(
    (people ?? []).map((person) => ({
      value: person.userId,
      label: personOptionLabel(person),
    })),
  );
}

/**
 * 单据详情已经带出的人/往来单位摘要，用它补下拉里缺的项。
 *
 * 选项端点只回在职员工、在用供应商；老单据引用的标识可能已经停用，或者暂时取不到选项。
 * 这时 Select 没有对应项就会把裸标识画给用户；把详情里的姓名/名称补成不可选项，
 * 人能看到是谁，又不会把一个停用对象当成新的可选项。
 */
export function withKnownChoices(
  choices: readonly OptionChoice[],
  known: readonly (OptionChoice | null | undefined)[],
): OptionChoice[] {
  const present = new Set(choices.map((choice) => choice.value));
  const extras = known.filter(
    (choice): choice is OptionChoice =>
      choice !== null && choice !== undefined && choice.value !== '' && !present.has(choice.value),
  );
  return [...choices, ...extras.map((choice) => ({ ...choice, disabled: true }))];
}

/** 详情里的 `handler` / `taker` 摘要转成一个补项。 */
export function personChoiceFrom(
  person: { readonly userId: string; readonly name: string } | null | undefined,
): OptionChoice | undefined {
  return person === null || person === undefined
    ? undefined
    : { value: person.userId, label: person.name };
}

/** 详情里的往来单位摘要转成一个补项；`code` 有值时和下拉的写法一致。 */
export function partnerChoiceFrom(
  partner:
    | { readonly id: string; readonly name: string; readonly code?: string | null }
    | null
    | undefined,
): OptionChoice | undefined {
  return partner === null || partner === undefined
    ? undefined
    : {
        value: partner.id,
        label: partner.code ? `${partner.code} ${partner.name}` : partner.name,
      };
}

export interface DepartmentOption {
  readonly id: string;
  readonly name: string;
}

export function useDepartmentOptions(
  enabled: boolean,
): OptionPage<DepartmentOption> {
  return useOptionPage<DepartmentOption>('department-options', enabled);
}

export function departmentChoices(
  departments: readonly DepartmentOption[] | undefined,
): OptionChoice[] {
  return uniqueChoices(
    (departments ?? []).map((one) => ({
      value: one.id,
      label: one.name,
    })),
  );
}
