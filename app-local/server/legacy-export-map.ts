import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Knex } from 'knex';

/**
 * R-068 验收第 10 条：把四张迁移档案表导出成本机 CSV，交给客户核对「旧号 → 新号」。
 *
 * 只导固定列；`legacy_import_issues.legacy_value`、`legacy_import_batches.dir`
 * 与 `legacy_code_mappings.note` 不导出，避免把原始业务值或本机路径带出去。
 * `--domain` 只收窄对照表；取值映射、批次与待处理问题始终整表导出。
 */

export interface ExportMapOptions {
  readonly outDir: string;
  readonly domain?: string;
  readonly now?: Date;
}

export interface ExportMapFile {
  readonly name: string;
  readonly columns: readonly string[];
  readonly rows: number;
}

export interface ExportMapReport {
  readonly outDir: string;
  readonly domain: string | null;
  readonly files: readonly ExportMapFile[];
  readonly totalRows: number;
  readonly exportedAt: string;
}

type Cell = string | number | boolean | Date | null | undefined;

const MAPPING_COLUMNS = ['domain', 'legacy_key', 'new_code', 'new_table', 'new_id'] as const;
const VALUE_COLUMNS = ['map_type', 'legacy_value', 'new_value'] as const;
const BATCH_COLUMNS = ['idem_key', 'manifest_sha256', 'phase', 'started_at', 'finished_at', 'counts'] as const;
const ISSUE_COLUMNS = ['source_key', 'field', 'reason', 'status'] as const;

function csvCell(value: Cell): string {
  const raw = value instanceof Date
    ? value.toISOString()
    : value === null || value === undefined ? '' : String(value);
  // Excel 会把 = + - @ 开头的单元格当公式；前置单引号按文本导入。
  const guarded = /^[=+\-@]/u.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/u.test(guarded) ? `"${guarded.replace(/"/gu, '""')}"` : guarded;
}

function csvOf(columns: readonly string[], rows: readonly Readonly<Record<string, Cell>>[]): string {
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) lines.push(columns.map((column) => csvCell(row[column])).join(','));
  return `\uFEFF${lines.join('\n')}\n`;
}

function mappingScope(domain: string | undefined): {
  readonly domain?: string;
  readonly prefix?: string;
} {
  if (domain === undefined || domain === '') return {};
  if (domain === 'purchase_order' || domain === 'sales_order' || domain === 'stock_in' || domain === 'stock_out') {
    return { domain: 'doc', prefix: `${domain}:` };
  }
  if (domain === 'stock_opening') return { domain: 'stock_balance' };
  return { domain };
}

async function mappingRows(
  db: Knex,
  domain: string | undefined,
): Promise<Array<Record<string, Cell>>> {
  const scope = mappingScope(domain);
  const rows = await db('legacy_code_mappings')
    .modify((query) => {
      if (scope.domain !== undefined) void query.where('domain', '=', scope.domain);
      if (scope.prefix !== undefined) void query.where('legacy_key', 'like', `${scope.prefix}%`);
    })
    .orderBy('domain')
    .orderBy('legacy_key')
    .select<Array<Record<string, Cell>>>('domain', 'legacy_key', 'new_code', 'new_table', 'new_id');
  return rows.map((row) => ({
    domain: row.domain,
    legacy_key: row.legacy_key,
    new_code: row.new_code,
    new_table: row.new_table,
    new_id: row.new_id,
  }));
}

async function valueRows(db: Knex): Promise<Array<Record<string, Cell>>> {
  const rows = await db('legacy_value_maps')
    .orderBy('map_type')
    .orderBy('legacy_value')
    .select<Array<Record<string, Cell>>>('map_type', 'legacy_value', 'new_value');
  return rows.map((row) => ({
    map_type: row.map_type,
    legacy_value: row.legacy_value,
    new_value: row.new_value,
  }));
}

async function batchRows(db: Knex): Promise<Array<Record<string, Cell>>> {
  const rows = await db('legacy_import_batches')
    .orderBy('idem_key')
    .select<Array<Record<string, Cell>>>(
      'idem_key', 'manifest_sha256', 'phase', 'started_at', 'finished_at', 'counts',
    );
  return rows.map((row) => ({
    idem_key: row.idem_key,
    manifest_sha256: row.manifest_sha256,
    phase: row.phase,
    started_at: row.started_at,
    finished_at: row.finished_at,
    counts: row.counts === null || row.counts === undefined
      ? null
      : typeof row.counts === 'string' ? row.counts : JSON.stringify(row.counts),
  }));
}

async function issueRows(db: Knex): Promise<Array<Record<string, Cell>>> {
  const rows = await db('legacy_import_issues')
    .orderBy('source_key')
    .orderBy('field')
    .select<Array<Record<string, Cell>>>('source_key', 'field', 'reason', 'status');
  return rows.map((row) => ({
    source_key: row.source_key,
    field: row.field,
    reason: row.reason,
    status: row.status,
  }));
}

export async function exportLegacyMaps(db: Knex, options: ExportMapOptions): Promise<ExportMapReport> {
  const tables: Array<{ name: string; columns: readonly string[]; rows: Array<Record<string, Cell>> }> = [
    { name: 'legacy_code_mappings.csv', columns: MAPPING_COLUMNS, rows: await mappingRows(db, options.domain) },
    { name: 'legacy_value_maps.csv', columns: VALUE_COLUMNS, rows: await valueRows(db) },
    { name: 'legacy_import_batches.csv', columns: BATCH_COLUMNS, rows: await batchRows(db) },
    { name: 'legacy_import_issues.csv', columns: ISSUE_COLUMNS, rows: await issueRows(db) },
  ];
  await mkdir(options.outDir, { recursive: true });
  const files: ExportMapFile[] = [];
  let totalRows = 0;
  for (const table of tables) {
    await writeFile(path.join(options.outDir, table.name), csvOf(table.columns, table.rows), 'utf8');
    files.push({ name: table.name, columns: table.columns, rows: table.rows.length });
    totalRows += table.rows.length;
  }
  return {
    outDir: options.outDir,
    domain: options.domain ?? null,
    files,
    totalRows,
    exportedAt: (options.now ?? new Date()).toISOString(),
  };
}

export function formatExportMapReport(report: ExportMapReport): string {
  const lines = [
    `export-map out=${report.outDir} domain=${report.domain ?? 'all'} files=${report.files.length} rows=${report.totalRows}`,
  ];
  for (const file of report.files) lines.push(`${file.name} rows=${file.rows} columns=${file.columns.join(',')}`);
  return lines.join('\n');
}
