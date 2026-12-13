import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  isUniqueConstraintViolation,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import { csvText, parseCsv } from '../helpers/csv.js';
import { type OperationLogCall } from '../helpers/operation-log-call.js';
import {
  recordOperation,
  type ChangeEntry,
  type OperationLogInput,
} from '../helpers/record-operation.js';

import { codeServiceToken, type CodeService } from './codes.js';
import {
  peopleQueryServiceToken,
  type PeopleQueryService,
} from './departments.js';

/**
 * R-023 W3-1 基础设置的读服务与写服务。
 *
 * 五类设置共用一张一张表自己的读写方法；工价单独一组，unitPrice 只在服务层读出来，
 * 由路由按 mesSettings.priceView 决定要不要放这个键（没有该动作就不是 null，是整键不出现）。
 * 六个开关/限制列原样读写，不解释语义、不进任何规则。
 * 停用已被引用的工序返回 in-use（422 MES_SETTING_IN_USE）；W3-3 工单表建好后在这里
 * 追加它的引用判定，本片只实现 processRouteSteps 这一条入口。
 */

export const MES_SETTING_KINDS = [
  'workCenters', 'operations', 'processRoutes', 'defectItems', 'workTimeSettings',
] as const;
export type MesSettingKind = (typeof MES_SETTING_KINDS)[number];
export type MesListKind = MesSettingKind | 'reportRules';
/** 工作时间页用的集合名（与迁移中的 collection 同名）。 */
export type WorkTimeKind = 'workTimeSettings';

/** R-079 接入批次⑥b：报表规则只记规则值（非敏感业务字段）。 */
const OPLOG_FIELDS = ['value'] as const;
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

export type MesRuleCode =
  | 'not-found'
  | 'code-taken'
  | 'work-time-code-taken'
  | 'empty-patch'
  | 'in-use'
  | 'invalid-value'
  | 'price-invalid'
  | 'bulk-invalid'
  | 'step-no-duplicate'
  | 'step-no-gap'
  | 'operation-not-active'
  | 'step-operation-duplicate'
  /** RS-MFG-004：导入文件缺必填列（行级问题走返回的 issues，不抛错）。 */
  | 'import-invalid';

export class MesRuleError extends Error {
  public constructor(
    readonly code: MesRuleCode,
    readonly detail?: string,
  ) {
    super(`MES setting rule violated: ${code}`);
    this.name = 'MesRuleError';
  }
}

function fail(code: MesRuleCode, detail?: string): never {
  throw new MesRuleError(code, detail);
}

export type MesRow = Record<string, unknown>;

export interface MesListQuery {
  readonly active?: 'active' | 'inactive' | 'all';
  readonly q?: string;
  /** RS-MFG-003：工序列表的两个可选筛选；其余列表忽略。 */
  readonly workCenterId?: string;
  readonly displayStatus?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** RS-MFG-004：批量配置只改这九个字段，其余键一律拒绝。 */
export const OPERATION_BULK_FIELDS = [
  'defaultWorkCenterId', 'unitHourlyCapacity', 'equipmentRequired', 'handoverConfirm',
  'inspectionFree', 'autoComplete', 'currentReportLimit', 'previousReportLimit',
  'displayStatus',
] as const;
export type OperationBulkField = (typeof OPERATION_BULK_FIELDS)[number];
export type OperationBulkPatch = Partial<Record<OperationBulkField, unknown>>;
export interface OperationBulkItem {
  readonly id: string;
  readonly sortOrder: number;
}

/** RS-MFG-004：工序导入的返回；issues 是行级问题，合法行照常写库。 */
export interface OperationImportIssue {
  readonly row: number;
  readonly code:
    | 'MES_IMPORT_REQUIRED'
    | 'MES_IMPORT_DUPLICATE'
    | 'MES_IMPORT_WORK_CENTER'
    | 'MES_IMPORT_VALUE';
  readonly field: string;
  readonly message: string;
}
export interface OperationImportResult {
  readonly created: number;
  readonly updated: number;
  readonly issues: readonly OperationImportIssue[];
}

export interface MesPriceQuery {
  readonly itemId?: string;
  readonly operationId?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface MesPriceInput {
  readonly itemId: string;
  readonly operationId: string;
  readonly unitPrice?: number | null;
  readonly note?: string | null;
}

export interface MesStepInput {
  readonly operationId: string;
  readonly stepNo: number;
  readonly note?: string | null;
}

export interface MesStepQuery {
  readonly page: number;
  readonly pageSize: number;
}

export interface MesStepList {
  readonly items: readonly MesRow[];
  readonly total: number;
}


/** R-079 接入：路由传来的会话操作人，与业务写入同事务追加一行。 */
export interface OperationContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
}

const DEFECT_WHITELIST: readonly string[] = ['code', 'name', 'active'];

async function logOperation(
  knex: Knex,
  op: OperationContext | undefined,
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields'>,
): Promise<void> {
  if (op === undefined) return;
  await recordOperation(knex, op.actor, {
    ...input,
    requestId: op.requestId,
    whitelist: DEFECT_WHITELIST,
    sensitiveFields: [],
  });
}

/** ⑥a 接入的三类设置与步骤、工价：字段口径与登记表逐行一致。 */
const LOGGED_KINDS: Readonly<Record<string, {
  readonly verb: string; readonly whitelist: readonly string[]; readonly sensitiveFields: readonly string[];
}>> = {
  workCenters: {
    verb: 'work_center',
    whitelist: ['code', 'name', 'managerUserId', 'workerCount', 'active'],
    sensitiveFields: ['managerUserId'],
  },
  operations: {
    verb: 'operation',
    whitelist: ['code', 'name', 'defaultWorkCenterId', 'sortOrder', 'unitHourlyCapacity',
      'equipmentRequired', 'handoverConfirm', 'inspectionFree', 'autoComplete',
      'currentReportLimit', 'previousReportLimit', 'displayStatus', 'active'],
    sensitiveFields: ['unitHourlyCapacity'],
  },
  processRoutes: {
    verb: 'process_route',
    whitelist: ['docNo', 'name', 'productId', 'active'],
    sensitiveFields: [],
  },
  processRouteSteps: {
    verb: 'route_steps',
    whitelist: ['stepCount', 'steps'],
    sensitiveFields: [],
  },
  operationPrices: {
    verb: 'operation_price',
    whitelist: ['itemId', 'operationId', 'note'],
    sensitiveFields: ['unitPrice'],
  },
  workTimeSettings: {
    verb: 'work_time_setting',
    whitelist: ['code', 'workdays', 'workTime', 'active'],
    sensitiveFields: [],
  },
};

/** docType 按实体集合名区分，动作码只写动词（与全局查询页的动作词条一致）。 */
const DOC_TYPE_OF: Readonly<Record<string, string>> = {
  workCenters: 'workCenters',
  operations: 'operations',
  processRoutes: 'processRoutes',
  processRouteSteps: 'processRouteSteps',
  operationPrices: 'operationPrices',
  workTimeSettings: 'workTimeSetting',
};

async function logWired(
  knex: Knex,
  op: OperationContext | undefined,
  kind: string,
  docId: string,
  action: string,
  changed: readonly ChangeEntry[],
  whitelist: readonly string[],
  sensitiveFields: readonly string[],
): Promise<void> {
  if (op === undefined || LOGGED_KINDS[kind] === undefined) return;
  await recordOperation(knex, op.actor, {
    docType: DOC_TYPE_OF[kind] ?? kind, docId, action,
    changeSummary: { changed },
    requestId: op.requestId,
    whitelist,
    sensitiveFields,
  });
}

/**
 * RS-MFG-004：导入导出共用同一组列。表头同时认中文列名与英文键，未知列忽略；
 * 新建人 / 新建时间是导出时的只读列，导入时忽略。导出列与工序列表一致。
 */
export const OPERATION_IMPORT_HEADERS: Readonly<Record<string, string>> = {
  工序编号: 'code',
  编码: 'code',
  code: 'code',
  工序名称: 'name',
  名称: 'name',
  name: 'name',
  默认工作中心: 'defaultWorkCenterCode',
  工作中心编号: 'defaultWorkCenterCode',
  defaultWorkCenterCode: 'defaultWorkCenterCode',
  排序: 'sortOrder',
  sortOrder: 'sortOrder',
  单位工时产能: 'unitHourlyCapacity',
  unitHourlyCapacity: 'unitHourlyCapacity',
  设备必选: 'equipmentRequired',
  equipmentRequired: 'equipmentRequired',
  交接确认: 'handoverConfirm',
  handoverConfirm: 'handoverConfirm',
  免检: 'inspectionFree',
  inspectionFree: 'inspectionFree',
  自动完工: 'autoComplete',
  autoComplete: 'autoComplete',
  当前工序报工限制: 'currentReportLimit',
  currentReportLimit: 'currentReportLimit',
  前道工序报工限制: 'previousReportLimit',
  previousReportLimit: 'previousReportLimit',
  展示状态: 'displayStatus',
  displayStatus: 'displayStatus',
  状态: 'active',
  active: 'active',
};

export const OPERATION_EXPORT_HEADERS: readonly string[] = [
  '工序编号', '工序名称', '默认工作中心', '排序', '单位工时产能',
  '设备必选', '交接确认', '免检', '自动完工',
  '当前工序报工限制', '前道工序报工限制', '展示状态', '新建人', '新建时间', '状态',
];

const IMPORT_MESSAGE: Readonly<Record<OperationImportIssue['code'], string>> = {
  MES_IMPORT_REQUIRED: '必填列为空',
  MES_IMPORT_DUPLICATE: '文件内编码重复',
  MES_IMPORT_WORK_CENTER: '工作中心不存在',
  MES_IMPORT_VALUE: '取值不合法',
};

export interface MesSettingsReader {
  list(kind: MesListKind, query: MesListQuery): Promise<{
    readonly items: readonly MesRow[];
    readonly total: number;
  }>;
  create(kind: MesSettingKind, input: MesRow, actorId: string, op?: OperationContext): Promise<MesRow>;
  update(kind: MesSettingKind, id: string, patch: MesRow, op?: OperationContext): Promise<MesRow>;
  updateRule(code: string, value: string, actorId: string, log?: OperationLogCall): Promise<MesRow>;
  listPrices(query: MesPriceQuery): Promise<{
    readonly items: readonly MesRow[];
    readonly total: number;
  }>;
  upsertPrice(input: MesPriceInput, actorId: string, op?: OperationContext): Promise<MesRow>;
  /** 工艺路线步骤：整单替换，服务层守住「属于本路线、stepNo 唯一且连续、工序在用」。 */
  listSteps(routeId: string, query: MesStepQuery): Promise<MesStepList>;
  saveSteps(routeId: string, steps: readonly MesStepInput[], op?: OperationContext): Promise<MesStepList>;
  /** 停用前的引用判定入口：现在只看 processRouteSteps，W3-3 工单在这里追加。 */
  assertOperationDeactivatable(operationId: string): Promise<void>;
  /** RS-MFG-004：统一配置只改选中行的九个字段；ids 或 patch 非法回 422 MES_BULK_INVALID。 */
  bulkUpdateOperations(
    ids: readonly string[],
    patch: OperationBulkPatch,
    op?: OperationContext,
  ): Promise<readonly MesRow[]>;
  /** RS-MFG-004：整批保存排序；sortOrder 重复或行不存在回 422 MES_BULK_INVALID。 */
  reorderOperations(
    items: readonly OperationBulkItem[],
    op?: OperationContext,
  ): Promise<readonly MesRow[]>;
  /** RS-MFG-004：工序导出的 CSV；列与列表一致，按同一组筛选导出全部匹配行。 */
  exportOperations(query: MesListQuery): Promise<string>;
  /** RS-MFG-004：工序导入；按编码 upsert 或新建，行级问题回 issues、合法行照常写入。 */
  importOperations(csv: string, op?: OperationContext): Promise<OperationImportResult>;
}

const COLUMNS: Readonly<Record<MesListKind, readonly string[]>> = {
  workCenters: [
    'id', 'code', 'name', 'managerUserId', 'workerCount', 'active', 'createdAt', 'updatedAt',
  ],
  operations: [
    'id', 'code', 'name', 'defaultWorkCenterId', 'sortOrder', 'unitHourlyCapacity',
    'equipmentRequired', 'handoverConfirm', 'inspectionFree', 'autoComplete',
    'currentReportLimit', 'previousReportLimit', 'displayStatus', 'active',
    'createdAt', 'updatedAt',
  ],
  processRoutes: ['id', 'docNo', 'name', 'productId', 'active', 'createdAt', 'updatedAt'],
  defectItems: ['id', 'code', 'name', 'active', 'createdAt'],
  workTimeSettings: ['id', 'code', 'workdays', 'workTime', 'active', 'createdAt', 'updatedAt'],
  reportRules: ['id', 'code', 'value', 'updatedAt'],
};

const WRITE_KEYS: Readonly<Record<MesSettingKind, readonly string[]>> = {
  workCenters: ['name', 'managerUserId', 'workerCount', 'active'],
  operations: [
    'name', 'defaultWorkCenterId', 'sortOrder', 'unitHourlyCapacity',
    'equipmentRequired', 'handoverConfirm', 'inspectionFree', 'autoComplete',
    'currentReportLimit', 'previousReportLimit', 'displayStatus', 'active',
  ],
  processRoutes: ['name', 'productId', 'active'],
  defectItems: ['name', 'active'],
  workTimeSettings: ['code', 'workdays', 'workTime', 'active'],
};

const HAS_UPDATED_AT: Readonly<Record<MesSettingKind, boolean>> = {
  workCenters: true,
  operations: true,
  processRoutes: true,
  defectItems: false,
  workTimeSettings: true,
};

const CODE_FIELD: Readonly<Record<MesSettingKind, string>> = {
  workCenters: 'code',
  operations: 'code',
  processRoutes: 'docNo',
  defectItems: 'code',
  workTimeSettings: 'code',
};

/** 服务端发号的两类：不良品项 BL、工艺流程 GY。 */
const SERVER_CODES: Readonly<Partial<Record<MesSettingKind, string>>> = {
  processRoutes: 'GY',
  defectItems: 'BL',
};

const asText = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value);

const decimal = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  return Number(value);
};

const pick = (row: MesRow, keys: readonly string[]): MesRow =>
  Object.fromEntries(keys.map((key) => [key, row[key]]));

function view(kind: MesListKind, row: MesRow): MesRow {
  const item = pick(row, COLUMNS[kind]);
  item.createdAt = iso(item.createdAt);
  if (Object.prototype.hasOwnProperty.call(item, 'updatedAt')) {
    item.updatedAt = iso(item.updatedAt);
  }
  if (kind === 'operations') {
    item.unitHourlyCapacity = decimal(row.unitHourlyCapacity);
  }
  return item;
}

function priceView(row: MesRow): MesRow {
  return {
    id: row.id,
    itemId: row.itemId,
    operationId: row.operationId,
    unitPrice: decimal(row.unitPrice),
    note: row.note ?? null,
    updatedAt: iso(row.updatedAt),
  };
}

function stepView(row: MesRow): MesRow {
  return {
    id: row.id,
    routeId: row.routeId,
    operationId: row.operationId,
    stepNo: Number(row.stepNo),
    note: row.note ?? null,
  };
}

export class DatabaseMesSettingsService implements MesSettingsReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly people: PeopleQueryService,
  ) {}

  private async knex(tx: DatabaseConnection): Promise<Knex> {
    return await tx.client<Knex>();
  }

  public async list(kind: MesListKind, query: MesListQuery): Promise<{
    readonly items: readonly MesRow[];
    readonly total: number;
  }> {
    const filter: Record<string, string | number | boolean | null> = {};
    if (kind !== 'reportRules' && query.active !== undefined && query.active !== 'all') {
      filter.active = query.active === 'active';
    }
    // RS-MFG-003：工序列表的精确匹配筛选；不带时行为不变。
    if (kind === 'operations') {
      if (query.workCenterId !== undefined) filter.defaultWorkCenterId = query.workCenterId;
      if (query.displayStatus !== undefined) filter.displayStatus = query.displayStatus;
    }
    const rows = await this.database.repository<MesRow>(kind).findMany({
      filter: Object.keys(filter).length === 0 ? undefined : filter as never,
    });
    const term = query.q?.toLowerCase();
    const matched = await this.enrich(
      kind,
      rows
        .filter((row) => {
          if (term === undefined || term === '') return true;
          const code = asText(row.code ?? row.docNo);
          return code.toLowerCase().includes(term) || asText(row.name).toLowerCase().includes(term);
        })
        .map((row) => view(kind, row))
        .sort((left, right) => {
          const leftOrder = Number(left.sortOrder ?? 0);
          const rightOrder = Number(right.sortOrder ?? 0);
          if (leftOrder !== rightOrder) return leftOrder - rightOrder;
          const leftCode = String(left.code ?? left.docNo ?? left.id);
          const rightCode = String(right.code ?? right.docNo ?? right.id);
          return leftCode < rightCode ? -1 : leftCode > rightCode ? 1 : 0;
        }),
      rows,
    );
    return {
      items: matched.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
      total: matched.length,
    };
  }

  /**
   * RS-MFG-001/002/005：列表行读时补新建人摘要与工艺流程的工序数量。
   * 新建人只回标识与姓名；原始行的 createdById 不直接出现在响应里。
   */
  private async enrich(
    kind: MesListKind,
    items: readonly MesRow[],
    rows: readonly MesRow[],
  ): Promise<MesRow[]> {
    let enriched = [...items];
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    if (
      kind === 'workCenters' ||
      kind === 'operations' ||
      kind === 'processRoutes'
    ) {
      const ids = new Set(
        enriched
          .map((item) => byId.get(String(item.id))?.createdById)
          .filter((id): id is string => typeof id === 'string' && id !== ''),
      );
      const users = await Promise.all(
        [...ids].map(async (id) =>
          await this.database
            .repository<{ readonly id: string; readonly name?: string | null }>('user')
            .findOne({ filter: { id } as never })),
      );
      const names = new Map(
        users
          .filter((user) => user !== undefined)
          .map((user) => [String(user.id), user.name ?? String(user.id)]),
      );
      enriched = enriched.map((item) => {
        const raw = byId.get(String(item.id))?.createdById;
        const createdById = typeof raw === 'string' ? raw : '';
        return {
          ...item,
          createdBy:
            createdById === ''
              ? null
              : {
                  userId: createdById,
                  name: names.get(createdById) ?? createdById,
                },
        };
      });
    }
    if (kind === 'processRoutes') {
      const steps = await this.database
        .repository<{ readonly routeId: string }>('processRouteSteps')
        .findMany();
      const counts = new Map<string, number>();
      for (const step of steps) {
        const id = String(step.routeId);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      enriched = enriched.map((item) => ({
        ...item,
        stepCount: counts.get(String(item.id)) ?? 0,
      }));
    }
    if (kind === 'workCenters') {
      // R028-02 尾巴 B（D-148）：选人端点收窄后编辑页不能再枚举名单，
      // 负责人姓名随读端点带回。姓名走共用的账号读服务，不另开查询；
      // 没配负责人也回 managerName: null，键集不随数据变化。
      const managerIds = [
        ...new Set(
          enriched
            .map((item) => item.managerUserId)
            .filter((id): id is string => typeof id === 'string' && id !== ''),
        ),
      ];
      const managers =
        managerIds.length === 0 ? [] : await this.people.byIds(managerIds);
      const managerNames = new Map(
        managers.map((person) => [person.id, person.name] as const),
      );
      enriched = enriched.map((item) => {
        const managerUserId =
          typeof item.managerUserId === 'string' && item.managerUserId !== ''
            ? item.managerUserId
            : null;
        return {
          ...item,
          managerName:
            managerUserId === null
              ? null
              : (managerNames.get(managerUserId) ?? null),
        };
      });
    }
    return enriched;
  }

  public async create(
    kind: MesSettingKind,
    input: MesRow,
    actorId: string,
    op?: OperationContext,
  ): Promise<MesRow> {
    try {
      return await this.database.transaction(async (tx) => {
        const now = new Date().toISOString();
        const codeField = CODE_FIELD[kind];
        const codeFromServer = SERVER_CODES[kind];
        const code = codeFromServer === undefined
          ? input[codeField]
          : await this.codes.nextCode(tx, codeFromServer);
        if (typeof code !== 'string' || code.trim() === '') {
          fail('invalid-value', codeField);
        }
        if (kind !== 'workTimeSettings' &&
            (typeof input.name !== 'string' || input.name.trim() === '')) {
          fail('invalid-value', 'name');
        }
        if (kind === 'processRoutes' &&
            (typeof input.productId !== 'string' || input.productId === '')) {
          fail('invalid-value', 'productId');
        }
        const values: Record<string, unknown> = {
          id: randomUUID(),
          [codeField]: code,
          ...(kind === 'workTimeSettings' ? {} : { name: input.name }),
          ...(kind === 'defectItems' || kind === 'workTimeSettings' ? {} : { createdById: actorId }),
          createdAt: now,
          ...(HAS_UPDATED_AT[kind] ? { updatedAt: now } : {}),
        };
        if (kind === 'workCenters') {
          values.managerUserId = input.managerUserId ?? null;
          values.workerCount = input.workerCount ?? null;
          values.active = true;
        }
        if (kind === 'operations') {
          for (const key of ['defaultWorkCenterId', 'unitHourlyCapacity']) {
            values[key] = input[key] ?? null;
          }
          for (const key of [
            'equipmentRequired', 'handoverConfirm', 'inspectionFree', 'autoComplete',
          ]) {
            values[key] = input[key] ?? null;
          }
          for (const key of ['currentReportLimit', 'previousReportLimit']) {
            values[key] = input[key] ?? null;
          }
          values.sortOrder = input.sortOrder ?? 0;
          values.displayStatus = input.displayStatus ?? 'active';
          values.active = true;
        }
        if (kind === 'processRoutes') {
          values.productId = input.productId;
          values.active = true;
        }
        if (kind === 'defectItems') {
          values.active = true;
        }
        if (kind === 'workTimeSettings') {
          values.workdays = input.workdays ?? null;
          values.workTime = input.workTime ?? null;
          values.active = input.active !== false;
        }
        const { record } = await tx.repository<MesRow>(kind).createOne({ values: values as never });
        const logKind = LOGGED_KINDS[kind];
        if (logKind !== undefined) {
          const changed: ChangeEntry[] = [
            { field: CODE_FIELD[kind], after: code },
            { field: 'name', after: input.name },
          ];
          if (kind === 'processRoutes') {
            changed.push({ field: 'productId', after: input.productId });
          }
          if (kind === 'workCenters' && input.workerCount !== undefined) {
            changed.push({ field: 'workerCount', after: input.workerCount });
          }
          if (kind === 'operations') {
            for (const field of ['sortOrder', 'unitHourlyCapacity', 'equipmentRequired',
              'handoverConfirm', 'inspectionFree', 'autoComplete', 'currentReportLimit',
              'previousReportLimit', 'displayStatus'] as const) {
              if (input[field] !== undefined) changed.push({ field, after: input[field] });
            }
          }
          await logWired(await this.knex(tx), op, kind, String(record.id),
            'create', changed, logKind.whitelist, logKind.sensitiveFields);
        }
        if (kind === 'defectItems') {
          // 上面对非工作时间类别已经校验过 name 是字符串；这里显式收窄，避免跨条件窄化丢失。
          const name = typeof input.name === 'string' ? input.name.trim() : '';
          await logOperation(await tx.client<Knex>(), op, {
            docType: 'defectItems', docId: String(record.id), action: 'create',
            changeSummary: { changed: [
              { field: 'code', after: code },
              { field: 'name', after: name },
              { field: 'active', after: true },
            ] },
          });
        }
        return view(kind, record);
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        // 设计契约：工作时间重复 code 回 409 WORK_TIME_CODE_TAKEN，与其它设置的 MES_CODE_TAKEN 区分。
        fail(
          kind === 'workTimeSettings' ? 'work-time-code-taken' : 'code-taken',
          CODE_FIELD[kind],
        );
      }
      throw error;
    }
  }

  public async update(
    kind: MesSettingKind,
    id: string,
    patch: MesRow,
    op?: OperationContext,
  ): Promise<MesRow> {
    const keys = Object.keys(patch);
    if (keys.length === 0) fail('empty-patch');
    for (const key of keys) {
      if (!WRITE_KEYS[kind].includes(key)) fail('invalid-value', key);
    }
    return await this.database.transaction(async (tx) => {
      const repo = tx.repository<MesRow>(kind);
      const row = await repo.findOne({ filter: { id } as never });
      if (row === undefined) fail('not-found', id);
      if (kind === 'operations' && patch.active === false) {
        await this.assertOperationDeactivatableIn(tx, id);
      }
      const { record } = await repo.updateOne({
        filter: { id } as never,
        values: {
          ...patch,
          ...(HAS_UPDATED_AT[kind] ? { updatedAt: new Date().toISOString() } : {}),
        } as never,
      });
      if (kind === 'defectItems') {
        await logOperation(await tx.client<Knex>(), op, {
          docType: 'defectItems', docId: id, action: 'update', changeSummary: { changed: [
            ...Object.entries(patch).map(([field, after]) => ({
              field,
              ...((row as unknown as Record<string, unknown>)[field] === undefined
                ? {} : { before: (row as unknown as Record<string, unknown>)[field] }),
              after,
            })),
          ] },
        });
      }
      const logKind = LOGGED_KINDS[kind];
      if (logKind !== undefined) {
        const changed: ChangeEntry[] = Object.keys(patch).map((field) => ({
          field, before: row[field], after: patch[field],
        }));
        await logWired(await this.knex(tx), op, kind, id,
          'update', changed, logKind.whitelist, logKind.sensitiveFields);
      }
      return view(kind, record);
    });
  }

  public async updateRule(
    code: string,
    value: string,
    actorId: string,
    log?: OperationLogCall,
  ): Promise<MesRow> {
    return await this.database.transaction(async (tx) => {
      const repo = tx.repository<MesRow>('reportRules');
      const row = await repo.findOne({ filter: { code } as never });
      if (row === undefined) fail('not-found', code);
      const before = textOrNull(row.value) ?? '';
      const { record } = await repo.updateOne({
        filter: { code } as never,
        values: { value, updatedById: actorId, updatedAt: new Date().toISOString() } as never,
      });
      if (log !== undefined) {
        await recordOperation(await tx.client<Knex>(), log.actor, {
          docType: 'mesSettings', docId: textOrNull(record.id) ?? code, docNo: code,
          action: 'update',
          changeSummary: { changed: [
            { field: 'value', before, after: value },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: [],
        });
      }
      return view('reportRules', record);
    });
  }

  public async listPrices(query: MesPriceQuery): Promise<{
    readonly items: readonly MesRow[];
    readonly total: number;
  }> {
    const filter: Record<string, string | number | boolean | null> = {};
    if (query.itemId !== undefined) filter.itemId = query.itemId;
    if (query.operationId !== undefined) filter.operationId = query.operationId;
    const rows = await this.database.repository<MesRow>('operationPrices').findMany({
      filter: Object.keys(filter).length === 0 ? undefined : filter as never,
    });
    const pageRows = rows
      .map(priceView)
      .sort((left, right) =>
        String(left.itemId) < String(right.itemId)
          ? -1
          : String(left.itemId) > String(right.itemId)
            ? 1
            : String(left.operationId) < String(right.operationId)
              ? -1
              : String(left.operationId) > String(right.operationId)
                ? 1
                : 0,
      )
      .slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
    // RS-MFG-009：工价行读时联物料与工序摘要，页面不再显示裸标识。
    const itemIds = new Set(pageRows.map((row) => String(row.itemId)));
    const operationIds = new Set(pageRows.map((row) => String(row.operationId)));
    const [items, operations] = await Promise.all([
      Promise.all([...itemIds].map(async (id) =>
        await this.database.repository<MesRow>('items')
          .findOne({ filter: { id } as never }))),
      Promise.all([...operationIds].map(async (id) =>
        await this.database.repository<MesRow>('operations')
          .findOne({ filter: { id } as never }))),
    ]);
    const itemById = new Map(
      items
        .filter((item) => item !== undefined)
        .map((item) => [String(item.id), {
          id: item.id,
          code: item.code,
          name: item.name,
          spec: item.spec ?? null,
          unitCode: item.unitCode,
        }]),
    );
    const operationById = new Map(
      operations
        .filter((operation) => operation !== undefined)
        .map((operation) => [String(operation.id), {
          id: operation.id,
          code: operation.code,
          name: operation.name,
        }]),
    );
    return {
      items: pageRows.map((row) => ({
        ...row,
        item: itemById.get(String(row.itemId)) ?? null,
        operation: operationById.get(String(row.operationId)) ?? null,
      })),
      total: rows.length,
    };
  }

  public async upsertPrice(input: MesPriceInput, actorId: string, op?: OperationContext): Promise<MesRow> {
    // 工价可空，但填了就不能是负数；null/undefined 表示还没定价。
    if (input.unitPrice !== undefined && input.unitPrice !== null &&
        (!Number.isFinite(input.unitPrice) || input.unitPrice < 0)) {
      fail('price-invalid', 'unitPrice');
    }
    try {
      return await this.database.transaction(async (tx) => {
        const repo = tx.repository<MesRow>('operationPrices');
        const existing = await repo.findOne({
          filter: { itemId: input.itemId, operationId: input.operationId } as never,
        });
        const values: Record<string, unknown> = {
          unitPrice: input.unitPrice ?? null,
          note: input.note ?? null,
          updatedById: actorId,
          updatedAt: new Date().toISOString(),
        };
        let record: MesRow;
        let before: unknown;
        if (existing === undefined) {
          const created = await repo.createOne({
            values: {
              id: randomUUID(),
              itemId: input.itemId,
              operationId: input.operationId,
              ...values,
            } as never,
          });
          record = created.record;
        } else {
          before = existing.unitPrice;
          const updated = await repo.updateOne({
            filter: { id: existing.id } as never,
            values: values as never,
          });
          record = updated.record;
        }
        await logWired(await this.knex(tx), op, 'operationPrices', input.itemId,
          'upsert', [
            { field: 'itemId', after: input.itemId },
            { field: 'operationId', after: input.operationId },
            ...(input.unitPrice === undefined
              ? [] : [{ field: 'unitPrice', before, after: input.unitPrice }]),
            ...(input.note === undefined ? [] : [{ field: 'note', after: input.note }]),
          ],
          ['itemId', 'operationId', 'note'], ['unitPrice']);
        return priceView(record);
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        fail('code-taken', 'operationPrices');
      }
      throw error;
    }
  }

  public async listSteps(routeId: string, query: MesStepQuery): Promise<MesStepList> {
    const route = await this.database.repository<MesRow>('processRoutes').findOne({
      filter: { id: routeId } as never,
    });
    if (route === undefined) fail('not-found', routeId);
    const rows = await this.database.repository<MesRow>('processRouteSteps').findMany({
      filter: { routeId } as never,
    });
    const items = rows
      .map(stepView)
      .sort((left, right) => Number(left.stepNo) - Number(right.stepNo));
    return {
      items: items.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
      total: items.length,
    };
  }

  public async saveSteps(
    routeId: string,
    steps: readonly MesStepInput[],
    op?: OperationContext,
  ): Promise<MesStepList> {
    try {
      return await this.database.transaction(async (tx) => {
        const route = await tx.repository<MesRow>('processRoutes').findOne({
          filter: { id: routeId } as never,
        });
        if (route === undefined) fail('not-found', routeId);

        const stepNos = new Set<number>();
        const operationIds = new Set<string>();
        for (const step of steps) {
          if (!Number.isInteger(step.stepNo) || step.stepNo < 1) {
            fail('invalid-value', 'stepNo');
          }
          if (stepNos.has(step.stepNo)) fail('step-no-duplicate', String(step.stepNo));
          stepNos.add(step.stepNo);
          if (operationIds.has(step.operationId)) {
            fail('step-operation-duplicate', step.operationId);
          }
          operationIds.add(step.operationId);
          const operation = await tx.repository<MesRow>('operations').findOne({
            filter: { id: step.operationId } as never,
          });
          if (operation === undefined || operation.active !== true) {
            fail('operation-not-active', step.operationId);
          }
        }
        // stepNo 从 1 连续到行数；缺号即违反 ix_route_steps_route 的不变量。
        for (let expected = 1; expected <= steps.length; expected += 1) {
          if (!stepNos.has(expected)) fail('step-no-gap', String(expected));
        }

        const repo = tx.repository<MesRow>('processRouteSteps');
        // 只替换这条路线自己的行；别的路线一步都不动。
        await repo.deleteMany({ filter: { routeId } as never });
        const created: MesRow[] = [];
        for (const step of steps) {
          const { record } = await repo.createOne({
            values: {
              id: randomUUID(),
              routeId,
              operationId: step.operationId,
              stepNo: step.stepNo,
              note: step.note ?? null,
            } as never,
          });
          created.push(record);
        }
        const items = created
          .map(stepView)
          .sort((left, right) => Number(left.stepNo) - Number(right.stepNo));
        await logWired(await this.knex(tx), op, 'processRouteSteps', routeId,
          'replace', [
            { field: 'stepCount', after: created.length },
            { field: 'steps', after: created.map((step) => String(step.id)) },
          ], ['stepCount', 'steps'], []);
        return { items, total: items.length };
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        fail('step-operation-duplicate', 'routeId+operationId');
      }
      throw error;
    }
  }

  public async assertOperationDeactivatable(operationId: string): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.assertOperationDeactivatableIn(tx, operationId);
    });
  }

  private async assertOperationDeactivatableIn(
    tx: DatabaseConnection,
    operationId: string,
  ): Promise<void> {
    const steps = await tx.repository<MesRow>('processRouteSteps').findMany({
      filter: { operationId } as never,
    });
    if (steps.length > 0) fail('in-use', operationId);
    // W3-3 的 workOrderOperations 建表后在这里追加同样的引用判定；本片只做上面这一条。
  }

  /** RS-MFG-004：ids 与 patch 的非法组合统一回 bulk-invalid，由路由映射成 422 MES_BULK_INVALID。 */
  public async bulkUpdateOperations(
    ids: readonly string[],
    patch: OperationBulkPatch,
    op?: OperationContext,
  ): Promise<readonly MesRow[]> {
    const rowIds = [...new Set(ids)];
    if (rowIds.length === 0 || rowIds.some((id) => typeof id !== 'string' || id === '')) {
      fail('bulk-invalid', 'ids');
    }
    const keys = Object.keys(patch).filter((key): key is OperationBulkField =>
      (OPERATION_BULK_FIELDS as readonly string[]).includes(key));
    if (keys.length === 0 || keys.length !== Object.keys(patch).length) {
      fail('bulk-invalid', 'patch');
    }
    return await this.database.transaction(async (tx) => {
      const repo = tx.repository<MesRow>('operations');
      const updated: MesRow[] = [];
      for (const id of rowIds) {
        const row = await repo.findOne({ filter: { id } as never });
        if (row === undefined) fail('bulk-invalid', id);
        const { record } = await repo.updateOne({
          filter: { id } as never,
          values: {
            ...patch,
            updatedAt: new Date().toISOString(),
          } as never,
        });
        const logKind = LOGGED_KINDS.operations;
        await logWired(await this.knex(tx), op, 'operations', id, 'bulkUpdate',
          keys.map((field) => ({ field, before: row[field], after: patch[field] })),
          logKind.whitelist, logKind.sensitiveFields);
        updated.push(view('operations', record));
      }
      return updated;
    });
  }

  /** RS-MFG-004：整批保存排序；sortOrder 必须是不重复的整数，行必须都在。 */
  public async reorderOperations(
    items: readonly OperationBulkItem[],
    op?: OperationContext,
  ): Promise<readonly MesRow[]> {
    if (items.length === 0) fail('bulk-invalid', 'items');
    const seen = new Set<number>();
    for (const item of items) {
      if (typeof item.id !== 'string' || item.id === '') fail('bulk-invalid', 'id');
      if (!Number.isInteger(item.sortOrder)) fail('bulk-invalid', 'sortOrder');
      if (seen.has(item.sortOrder)) fail('bulk-invalid', String(item.sortOrder));
      seen.add(item.sortOrder);
    }
    return await this.database.transaction(async (tx) => {
      const repo = tx.repository<MesRow>('operations');
      const updated: MesRow[] = [];
      for (const item of items) {
        const row = await repo.findOne({ filter: { id: item.id } as never });
        if (row === undefined) fail('bulk-invalid', item.id);
        const { record } = await repo.updateOne({
          filter: { id: item.id } as never,
          values: {
            sortOrder: item.sortOrder,
            updatedAt: new Date().toISOString(),
          } as never,
        });
        await logWired(await this.knex(tx), op, 'operations', item.id, 'reorder',
          [{ field: 'sortOrder', before: row.sortOrder, after: item.sortOrder }],
          ['sortOrder'], []);
        updated.push(view('operations', record));
      }
      return updated;
    });
  }

  /**
   * RS-MFG-004：导出全部匹配行（列表的筛选与排序），不是只导当前页。
   * 列与列表一致；默认工作中心导出编号供回导，开关列原样写 yes/no/空。
   */
  public async exportOperations(query: MesListQuery): Promise<string> {
    const pageSize = 500;
    const items: MesRow[] = [];
    for (let page = 1; ; page += 1) {
      const result = await this.list('operations', { ...query, page, pageSize });
      items.push(...result.items);
      if (result.items.length === 0 || items.length >= result.total) break;
    }
    const centers = await this.database.repository<MesRow>('workCenters').findMany();
    const codeOf = new Map(centers.map((row) => [String(row.id), asText(row.code)]));
    const bool = (value: unknown): string =>
      value === true ? 'yes' : value === false ? 'no' : '';
    const rowOf = (row: MesRow): (string | number)[] => [
      asText(row.code),
      asText(row.name),
      codeOf.get(asText(row.defaultWorkCenterId)) ?? '',
      Number(row.sortOrder ?? 0),
      decimal(row.unitHourlyCapacity) ?? '',
      bool(row.equipmentRequired),
      bool(row.handoverConfirm),
      bool(row.inspectionFree),
      bool(row.autoComplete),
      asText(row.currentReportLimit),
      asText(row.previousReportLimit),
      asText(row.displayStatus),
      typeof row.createdBy === 'object' && row.createdBy !== null
        ? asText((row.createdBy as MesRow).name)
        : '',
      asText(row.createdAt),
      row.active === false ? 'inactive' : 'active',
    ];
    return csvText(OPERATION_EXPORT_HEADERS, items.map(rowOf));
  }

  /**
   * RS-MFG-004：按编码 upsert 或新建。文件缺编码 / 名称列整份拒绝（422）；
   * 行级问题只跳过该行，合法行在同一个事务里写入并逐行落操作记录。
   */
  public async importOperations(
    csv: string,
    op?: OperationContext,
  ): Promise<OperationImportResult> {
    const parsed = parseCsv(csv);
    const columns = parsed.headers.map((header) => OPERATION_IMPORT_HEADERS[header.trim()]);
    if (!columns.includes('code') || !columns.includes('name')) {
      fail('import-invalid', 'headers');
    }
    const centers = await this.database.repository<MesRow>('workCenters').findMany();
    const centerByCode = new Map(centers.map((row) => [asText(row.code), String(row.id)]));
    const issues: OperationImportIssue[] = [];
    const issue = (
      row: number,
      code: OperationImportIssue['code'],
      field: string,
    ): void => {
      issues.push({ row, code, field, message: IMPORT_MESSAGE[code] });
    };
    type ParsedRow = {
      readonly row: number;
      readonly code: string;
      readonly name: string;
      readonly defaultWorkCenterId: string | null;
      /** null 表示这次不改排序（更新时保留库里的值）。 */
      readonly sortOrder: number | null;
      readonly unitHourlyCapacity: number | null;
      readonly equipmentRequired: boolean | null;
      readonly handoverConfirm: boolean | null;
      readonly inspectionFree: boolean | null;
      readonly autoComplete: boolean | null;
      readonly currentReportLimit: string | null;
      readonly previousReportLimit: string | null;
      readonly displayStatus: string | null;
      readonly active: boolean | null;
    };
    const seen = new Set<string>();
    const rows: ParsedRow[] = [];

    for (const [index, cells] of parsed.rows.entries()) {
      const rowNumber = index + 2;
      if (cells.every((cell) => cell.trim() === '')) continue;
      const value = new Map<string, string>();
      columns.forEach((key, at) => {
        if (key !== undefined && !value.has(key)) value.set(key, (cells[at] ?? '').trim());
      });
      const code = value.get('code') ?? '';
      const name = value.get('name') ?? '';
      if (code === '') {
        issue(rowNumber, 'MES_IMPORT_REQUIRED', 'code');
        continue;
      }
      if (seen.has(code)) {
        issue(rowNumber, 'MES_IMPORT_DUPLICATE', 'code');
        continue;
      }
      seen.add(code);
      if (name === '') {
        issue(rowNumber, 'MES_IMPORT_REQUIRED', 'name');
        continue;
      }
      const centerCode = value.get('defaultWorkCenterCode') ?? '';
      let defaultWorkCenterId: string | null = null;
      if (centerCode !== '') {
        const found = centerByCode.get(centerCode);
        if (found === undefined) {
          issue(rowNumber, 'MES_IMPORT_WORK_CENTER', 'defaultWorkCenterCode');
          continue;
        }
        defaultWorkCenterId = found;
      }
      let invalid = false;
      const integerOf = (key: string): number | null => {
        const raw = value.get(key) ?? '';
        if (raw === '') return null;
        const parsedNumber = Number(raw);
        if (!Number.isInteger(parsedNumber)) {
          issue(rowNumber, 'MES_IMPORT_VALUE', key);
          invalid = true;
          return null;
        }
        return parsedNumber;
      };
      const decimalOf = (key: string): number | null => {
        const raw = value.get(key) ?? '';
        if (raw === '') return null;
        const parsedNumber = Number(raw);
        if (!Number.isFinite(parsedNumber) || parsedNumber < 0) {
          issue(rowNumber, 'MES_IMPORT_VALUE', key);
          invalid = true;
          return null;
        }
        return parsedNumber;
      };
      const booleanOf = (key: string, emptyValue: boolean | null): boolean | null => {
        const raw = (value.get(key) ?? '').toLowerCase();
        if (raw === '') return emptyValue;
        if (['yes', 'true', '1', '是'].includes(raw)) return true;
        if (['no', 'false', '0', '否'].includes(raw)) return false;
        issue(rowNumber, 'MES_IMPORT_VALUE', key);
        invalid = true;
        return emptyValue;
      };
      const limitOf = (key: string): string | null => {
        const raw = value.get(key) ?? '';
        if (raw.length > 64) {
          issue(rowNumber, 'MES_IMPORT_VALUE', key);
          invalid = true;
          return null;
        }
        return raw === '' ? null : raw;
      };
      const sortOrder = integerOf('sortOrder');
      const unitHourlyCapacity = decimalOf('unitHourlyCapacity');
      const equipmentRequired = booleanOf('equipmentRequired', null);
      const handoverConfirm = booleanOf('handoverConfirm', null);
      const inspectionFree = booleanOf('inspectionFree', null);
      const autoComplete = booleanOf('autoComplete', null);
      const currentReportLimit = limitOf('currentReportLimit');
      const previousReportLimit = limitOf('previousReportLimit');
      const displayStatus = limitOf('displayStatus');
      if (displayStatus !== null && !['active', 'inactive'].includes(displayStatus)) {
        issue(rowNumber, 'MES_IMPORT_VALUE', 'displayStatus');
        invalid = true;
      }
      const activeRaw = (value.get('active') ?? '').toLowerCase();
      let active: boolean | null = null;
      if (['yes', 'true', '1', '是', 'active'].includes(activeRaw)) active = true;
      else if (['no', 'false', '0', '否', 'inactive'].includes(activeRaw)) active = false;
      else if (activeRaw !== '') {
        issue(rowNumber, 'MES_IMPORT_VALUE', 'active');
        invalid = true;
      }
      if (invalid) continue;
      rows.push({
        row: rowNumber,
        code,
        name,
        defaultWorkCenterId,
        sortOrder,
        unitHourlyCapacity,
        equipmentRequired,
        handoverConfirm,
        inspectionFree,
        autoComplete,
        currentReportLimit,
        previousReportLimit,
        displayStatus,
        active,
      });
    }

    let created = 0;
    let updated = 0;
    await this.database.transaction(async (tx) => {
      const knex = await this.knex(tx);
      const now = new Date().toISOString();
      for (const row of rows) {
        const existing = await knex<{ id: string; code: string }>('operations')
          .where({ code: row.code })
          .first();
        const isNew = existing === undefined;
        const values: Record<string, unknown> = {
          name: row.name,
          default_work_center_id: row.defaultWorkCenterId,
          unit_hourly_capacity: row.unitHourlyCapacity,
          equipment_required: row.equipmentRequired,
          handover_confirm: row.handoverConfirm,
          inspection_free: row.inspectionFree,
          auto_complete: row.autoComplete,
          current_report_limit: row.currentReportLimit,
          previous_report_limit: row.previousReportLimit,
          ...(row.sortOrder === null ? {} : { sort_order: row.sortOrder }),
          ...(row.displayStatus === null ? {} : { display_status: row.displayStatus }),
          ...(row.active === null ? {} : { active: row.active }),
          updated_at: now,
        };
        const logFields: readonly [string, unknown][] = [
          ['name', row.name],
          ['defaultWorkCenterId', row.defaultWorkCenterId],
          ['sortOrder', row.sortOrder],
          ['unitHourlyCapacity', row.unitHourlyCapacity],
          ['equipmentRequired', row.equipmentRequired],
          ['handoverConfirm', row.handoverConfirm],
          ['inspectionFree', row.inspectionFree],
          ['autoComplete', row.autoComplete],
          ['currentReportLimit', row.currentReportLimit],
          ['previousReportLimit', row.previousReportLimit],
          ['displayStatus', row.displayStatus],
          ['active', row.active],
        ];
        const changed: ChangeEntry[] = logFields
          .filter(([, after]) => after !== null && after !== undefined)
          .map(([field, after]) => ({ field, after: after as never }));
        let id: string;
        if (isNew) {
          id = randomUUID();
          await knex('operations').insert({
            id,
            code: row.code,
            created_by_id: op?.actor.actorId ?? '',
            created_at: now,
            active: row.active === null ? true : row.active,
            sort_order: row.sortOrder ?? 0,
            display_status: row.displayStatus ?? 'active',
            ...values,
          });
          created += 1;
        } else {
          id = String(existing.id);
          await knex('operations').where({ id }).update(values);
          updated += 1;
        }
        await logWired(knex, op, 'operations', id, 'import', changed,
          LOGGED_KINDS.operations.whitelist, LOGGED_KINDS.operations.sensitiveFields);
      }
    });
    return { created, updated, issues };
  }
}

export const mesSettingsToken: ServiceToken<DatabaseMesSettingsService> =
  createServiceToken<DatabaseMesSettingsService>('app/mes-settings-reader');

export default class MesSettingsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.mes-settings';

  public override register(): void {
    this.app.container.singleton(mesSettingsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const people = this.app.container.resolve(peopleQueryServiceToken);
      return new DatabaseMesSettingsService(database, codes, people);
    });
  }
}
