import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

import {
  MES_ENDPOINTS,
  type MesCrudKind,
  type MesRuleCode,
} from './page-id.js';

/** 服务端 W3-1 各表的行。六个开关列是可选且可空，页面原样回显、不解释语义。 */
export interface SettingsRow {
  readonly id: string;
  readonly code?: string;
  readonly docNo?: string;
  readonly name: string;
  readonly managerUserId?: string | null;
  /** R028-02 尾巴 B（D-148）：工作中心读端点带回负责人姓名，编辑表单据此回显；没配时为 null。 */
  readonly managerName?: string | null;
  readonly workerCount?: number | null;
  readonly defaultWorkCenterId?: string | null;
  readonly sortOrder?: number;
  readonly unitHourlyCapacity?: number | null;
  readonly equipmentRequired?: boolean | null;
  readonly handoverConfirm?: boolean | null;
  readonly inspectionFree?: boolean | null;
  readonly autoComplete?: boolean | null;
  readonly currentReportLimit?: string | null;
  readonly previousReportLimit?: string | null;
  readonly displayStatus?: string;
  readonly productId?: string;
  readonly active?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  /** RS-MFG-001/002/005：只有工作中心 / 工序 / 工艺流程的列表行带新建人摘要。 */
  readonly createdBy?: { readonly userId: string; readonly name: string } | null;
  /** RS-MFG-005：工艺流程列表的工序数量。 */
  readonly stepCount?: number;
}

export interface RuleRow {
  readonly id: string;
  readonly code: MesRuleCode;
  readonly value: string;
  readonly updatedAt?: string;
}

export interface PriceRow {
  readonly id: string;
  readonly itemId: string;
  readonly operationId: string;
  /** RS-MFG-009：读时联出的物料与工序摘要；取不到时为 null。 */
  readonly item?: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly spec: string | null;
    readonly unitCode: string;
  } | null;
  readonly operation?: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
  } | null;
  /** 没有 priceView 时服务端整键去掉，不是 null。 */
  readonly unitPrice?: number | null;
  readonly note: string | null;
  readonly updatedAt?: string;
}

export interface StepRow {
  readonly id?: string;
  readonly routeId?: string;
  readonly operationId: string;
  readonly stepNo: number;
  readonly note: string;
}

export interface ListQuery {
  readonly q?: string;
  /** RS-MFG-003：工序列表的两个筛选；导出沿用同一组。 */
  readonly workCenterId?: string;
  readonly displayStatus?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** RS-MFG-004：导入返回；issues 是行级问题，合法行照常写入。 */
export interface OperationImportResult {
  readonly created: number;
  readonly updated: number;
  readonly issues: readonly {
    readonly row: number;
    readonly code: string;
    readonly field: string;
    readonly message: string;
  }[];
}

export interface PriceQuery extends ListQuery {
  readonly itemId?: string;
  readonly operationId?: string;
  /** 只有持 priceView 的会话才传；否则一律不带上这个键。 */
  readonly includePrice?: boolean;
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '' && value !== false)
      search.set(key, String(value));
  }
  return search.toString();
}

/**
 * R-023 W3-1 的六个页面只认这七个端点。请求体只带服务端接受的键，
 * 报工规则按 code 改值，工价按 (itemId, operationId) upsert。
 */
export class MesSettingsClient {
  constructor(private readonly api: ApiClient) {}

  list(kind: MesCrudKind, query: ListQuery): Promise<EntityPage<SettingsRow>> {
    return this.api.request<EntityPage<SettingsRow>>({
      path: `${MES_ENDPOINTS[kind]}?${searchOf({ active: 'all', ...query })}`,
    });
  }

  create(
    kind: MesCrudKind,
    body: Record<string, unknown>,
  ): Promise<SettingsRow> {
    return this.api.request<SettingsRow>({
      path: MES_ENDPOINTS[kind],
      method: 'POST',
      json: body,
    });
  }

  update(
    kind: MesCrudKind,
    id: string,
    body: Record<string, unknown>,
  ): Promise<SettingsRow> {
    return this.api.request<SettingsRow>({
      path: `${MES_ENDPOINTS[kind]}/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: body,
    });
  }

  rules(query: ListQuery): Promise<EntityPage<RuleRow>> {
    return this.api.request<EntityPage<RuleRow>>({
      path: `${MES_ENDPOINTS.reportRules}?${searchOf(query)}`,
    });
  }

  updateRule(code: string, value: string): Promise<RuleRow> {
    return this.api.request<RuleRow>({
      path: `${MES_ENDPOINTS.reportRules}/${encodeURIComponent(code)}`,
      method: 'PATCH',
      json: { value },
    });
  }

  prices(query: PriceQuery): Promise<EntityPage<PriceRow>> {
    return this.api.request<EntityPage<PriceRow>>({
      path: `${MES_ENDPOINTS.operationPrices}?${searchOf(query)}`,
    });
  }

  upsertPrice(body: Record<string, unknown>): Promise<PriceRow> {
    return this.api.request<PriceRow>({
      path: MES_ENDPOINTS.operationPrices,
      method: 'POST',
      json: body,
    });
  }

  /**
   * 工序行的读写端点。服务端 W3-1 只登记了 processRouteSteps 表的权限，没有开 HTTP 路由；
   * 这里按设计需要的契约调用，端点缺失时页面给出可读的失败提示，不在前端补一套假数据。
   */
  steps(routeId: string): Promise<EntityPage<StepRow>> {
    return this.api.request<EntityPage<StepRow>>({
      path: `${MES_ENDPOINTS.processRoutes}/${encodeURIComponent(routeId)}/steps`,
    });
  }

  saveSteps(
    routeId: string,
    steps: readonly StepRow[],
  ): Promise<EntityPage<StepRow>> {
    return this.api.request<EntityPage<StepRow>>({
      path: `${MES_ENDPOINTS.processRoutes}/${encodeURIComponent(routeId)}/steps`,
      method: 'PATCH',
      json: {
        steps: steps.map(({ operationId, stepNo, note }) => ({
          operationId,
          stepNo,
          note,
        })),
      },
    });
  }

  /**
   * RS-MFG-004：统一配置只改选中行；patch 只带填了的字段，空值不出现在请求里。
   * 服务端对空 ids、空 patch、未知行回 422 MES_BULK_INVALID。
   */
  bulkUpdateOperations(
    ids: readonly string[],
    patch: Record<string, unknown>,
  ): Promise<EntityPage<SettingsRow>> {
    return this.api.request<EntityPage<SettingsRow>>({
      path: `${MES_ENDPOINTS.operations}/bulk-update`,
      method: 'POST',
      json: { ids: [...ids], patch },
    });
  }

  /** RS-MFG-004：整批保存排序；sortOrder 由页面按当前顺序生成，服务端拒重复值。 */
  reorderOperations(
    items: readonly { readonly id: string; readonly sortOrder: number }[],
  ): Promise<EntityPage<SettingsRow>> {
    return this.api.request<EntityPage<SettingsRow>>({
      path: `${MES_ENDPOINTS.operations}/reorder`,
      method: 'POST',
      json: { items: [...items] },
    });
  }

  /** RS-MFG-004：按同一组筛选导出全部匹配工序；返回 CSV 文本（带 BOM）。 */
  async exportOperations(
    query: Omit<ListQuery, 'page' | 'pageSize'>,
  ): Promise<string> {
    const csv = await this.api.request<string>({
      path: `${MES_ENDPOINTS.operations}/export?${searchOf({ active: 'all', ...query })}`,
    });
    // fetch 的 text() 会按 UTF-8 规范剥掉 BOM；下载前补回，表格软件才认中文。
    return `\uFEFF${csv.replace(/^\uFEFF/u, '')}`;
  }

  /** RS-MFG-004：整份 CSV 交给服务端按编码 upsert；行级问题随结果返回。 */
  importOperations(csv: string): Promise<OperationImportResult> {
    return this.api.request<OperationImportResult>({
      path: `${MES_ENDPOINTS.operations}/import`,
      method: 'POST',
      json: { csv },
    });
  }
}
