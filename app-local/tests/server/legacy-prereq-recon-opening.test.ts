// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import {
  loadLegacyExport,
  runLegacyImport,
  type LegacyImportReport,
} from '../../server/legacy-import.js';
import { BIZ_DICT_TYPES } from '../../server/providers/biz-dict.js';
import { reconcileLegacyImport } from '../../server/legacy-reconcile.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-068 冻结日演练暴露的四个缺口里，本文件覆盖三个：
 *   1. 前置主数据（单位 / 物品类目 / 仓库 / 取值映射）的模板、校验与幂等；
 *   2. 应收 / 应付期初（confirmed + source_system=legacy + 备注「期初」）；
 *   3. 期初成本必填（见 legacy-opening-cost.test.ts 的省略成本用例）。
 *
 * 样本全部是编造值；报告只回来源键、字段与错误码。
 */
const TIMEOUT = 180_000;
const ACTOR = 'prereq-recon-test-actor';
const FROZEN = '2026-12-17';
const NOW = '2026-01-01T00:00:00.000Z';

const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;

interface FixtureFile {
  readonly domain: string;
  readonly file: string;
  readonly rows: readonly Row[];
  readonly sourceKeyField?: string;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function writeFixture(files: readonly FixtureFile[], exportBatch = 'prereq-batch'): Promise<{
  dir: string;
  manifest: string;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-prereq-'));
  const domains: Row[] = [];
  for (const entry of files) {
    const text = `${JSON.stringify(entry.rows, null, 2)}\n`;
    await writeFile(path.join(root, entry.file), text, 'utf8');
    domains.push({
      domain: entry.domain,
      file: entry.file,
      sha256: sha256(text),
      rows: entry.rows.length,
      sourceKeyField: entry.sourceKeyField ?? 'sourceKey',
    });
  }
  const manifest = path.join(root, 'manifest.json');
  await writeFile(manifest, `${JSON.stringify({
    version: 1,
    exportBatch,
    generatedAt: '2026-12-01T00:00:00.000Z',
    startedAt: '2026-12-01T00:00:00.000Z',
    domains,
  }, null, 2)}\n`, 'utf8');
  return { dir: root, manifest };
}

async function run(
  db: Knex | null,
  fixture: { dir: string; manifest: string },
  mode: 'plan' | 'dry-run' | 'apply',
  allowEmptyOpening = false,
): Promise<LegacyImportReport> {
  return await runLegacyImport(db, loadLegacyExport({ dir: fixture.dir, manifest: fixture.manifest }), {
    mode,
    actorId: ACTOR,
    frozenDate: FROZEN,
    allowEmptyOpening,
  });
}

async function counts(db: Knex, tables: readonly string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of tables) {
    const row = await db(table).count<{ count: string }>('* as count').first();
    out[table] = Number(row?.count ?? 0);
  }
  return out;
}

const PREREQ_TABLES = ['units', 'item_categories', 'warehouses', 'legacy_value_maps', 'legacy_code_mappings'];

function prereqFiles(): readonly FixtureFile[] {
  return [
    {
      domain: 'unit',
      file: 'units.json',
      rows: [
        { sourceKey: '公斤', legacyValue: '公斤', code: 'KG', name: '公斤', decimals: 3 },
        { sourceKey: 'KG', legacyValue: 'KG', code: 'KG2', name: 'KG', decimals: 0 },
      ],
    },
    {
      domain: 'item_category',
      file: 'categories.json',
      rows: [
        { sourceKey: 'TOP', code: 'TOP', name: '一级类目' },
        { sourceKey: 'LEAF', code: 'LEAF', name: '叶子类目', parentCode: 'TOP' },
      ],
    },
    {
      domain: 'warehouse',
      file: 'warehouses.json',
      rows: [
        { sourceKey: '本地', legacyKey: '本地', code: 'WH-LOCAL', name: '本地' },
        { sourceKey: '二号仓', legacyKey: '二号仓', code: 'WH-2', name: '二号仓' },
      ],
    },
    {
      domain: 'value_map',
      file: 'value-maps.json',
      rows: [{ sourceKey: 'currency:RMB', mapType: 'currency', legacyValue: 'RMB', newValue: 'CNY' }],
    },
    {
      domain: 'item',
      file: 'items.json',
      rows: [{ id: 'L1', code: 'I-PREREQ', name: '前置物料', unit: '公斤', categoryCode: 'LEAF' }],
      sourceKeyField: 'id',
    },
  ];
}

test('前置主数据：dry-run 不写库；apply 落库并写对照表；换批次重导按对照表跳过', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const fixture = await writeFixture(prereqFiles());
  try {
    const before = await counts(db, PREREQ_TABLES);
    const dry = await run(db, fixture, 'dry-run');
    expect(dry.issues.filter((issue) => issue.code.startsWith('LEGACY_') && issue.code !== 'LEGACY_ZERO_QTY_SKIPPED')).toEqual([]);
    expect(dry.domains.map((domain) => domain.domain)).toEqual([
      'unit', 'item_category', 'warehouse', 'value_map', 'item',
    ]);
    expect(await counts(db, PREREQ_TABLES)).toEqual(before);

    const first = await run(db, fixture, 'apply');
    expect(first.domains.map((domain) => [domain.domain, domain.wouldCreate])).toEqual([
      ['unit', 2], ['item_category', 2], ['warehouse', 2], ['value_map', 1], ['item', 1],
    ]);
    const after = await counts(db, PREREQ_TABLES);
    expect(after.units).toBe(before.units + 2);
    expect(after.item_categories).toBe(before.item_categories + 2);
    expect(after.warehouses).toBe(before.warehouses + 2);
    expect(after.legacy_value_maps).toBe(before.legacy_value_maps + 3);
    expect(after.legacy_code_mappings).toBe(before.legacy_code_mappings + 7);

    const leaf = await db('item_categories').where({ code: 'LEAF' }).first<{ parent_id: string | null }>('parent_id');
    const top = await db('item_categories').where({ code: 'TOP' }).first<{ id: string }>('id');
    expect(leaf?.parent_id).toBe(top?.id);
    expect(await db('units').where({ code: 'KG' }).first('name', 'decimals')).toEqual({ name: '公斤', decimals: 3 });
    const item = await db('items').where({ code: 'I-PREREQ' }).first<{ unit_code: string; category_code: string }>(
      'unit_code', 'category_code',
    );
    expect(item).toEqual({ unit_code: 'KG', category_code: 'LEAF' });

    // 同一份导出件再 apply：回上次批次报告，不新增行。
    await run(db, fixture, 'apply');
    expect(await counts(db, PREREQ_TABLES)).toEqual(after);

    // 换批次（幂等键变）再 apply：靠对照表跳过，行数仍不变。
    const second = await writeFixture(prereqFiles(), 'prereq-batch-2');
    const reseeded = await run(db, second, 'apply');
    expect(reseeded.domains.map((domain) => [domain.domain, domain.wouldCreate, domain.wouldSkip])).toEqual([
      ['unit', 0, 2], ['item_category', 0, 2], ['warehouse', 0, 2], ['value_map', 0, 1], ['item', 0, 1],
    ]);
    expect(await counts(db, PREREQ_TABLES)).toEqual(after);
    await rm(second.dir, { recursive: true, force: true });
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

test('前置主数据校验：父类目缺失、映射冲突、同批编号重复都整批挡下', async ({ connection }) => {
  const db = await connection.client<Knex>();

  const missingParent = await writeFixture([{
    domain: 'item_category',
    file: 'categories.json',
    rows: [{ sourceKey: 'LEAF', code: 'LEAF-X', name: '叶子', parentCode: 'MISSING' }],
  }]);
  try {
    const report = await run(db, missingParent, 'dry-run');
    expect(report.domains[0]?.errorCount).toBe(1);
    expect(report.issues).toEqual([expect.objectContaining({
      sourceKey: 'LEAF', field: 'parentCode', code: 'LEGACY_REF_NOT_FOUND',
    })]);
    expect(await db('item_categories').where({ code: 'LEAF-X' }).first()).toBeUndefined();
  } finally {
    await rm(missingParent.dir, { recursive: true, force: true });
  }

  await db('legacy_value_maps').insert({
    id: 'map-conflict', map_type: 'unit', legacy_value: '公斤-冲突', new_value: 'KG-A',
  });
  const conflict = await writeFixture([{
    domain: 'unit',
    file: 'units.json',
    rows: [{ sourceKey: '公斤-冲突', legacyValue: '公斤-冲突', code: 'KG-B', name: '公斤' }],
  }]);
  try {
    const report = await run(db, conflict, 'dry-run');
    expect(report.issues).toEqual([expect.objectContaining({
      sourceKey: '公斤-冲突', field: 'legacyValue', code: 'LEGACY_MAPPING_CONFLICT',
    })]);
    expect(await db('units').where({ code: 'KG-B' }).first()).toBeUndefined();
  } finally {
    await rm(conflict.dir, { recursive: true, force: true });
  }

  const duplicate = await writeFixture([{
    domain: 'warehouse',
    file: 'warehouses.json',
    rows: [
      { sourceKey: 'A', legacyKey: 'A', code: 'WH-DUP', name: '仓一' },
      { sourceKey: 'B', legacyKey: 'B', code: 'WH-DUP', name: '仓二' },
    ],
  }]);
  try {
    const report = await run(db, duplicate, 'dry-run');
    expect(report.domains[0]?.errorCount).toBe(1);
    expect(report.issues.some((issue) => issue.code === 'LEGACY_CODE_DUPLICATE' && issue.field === 'code')).toBe(true);
    expect(await db('warehouses').where({ code: 'WH-DUP' }).first()).toBeUndefined();
  } finally {
    await rm(duplicate.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

test('取值映射模板：七个基础 map_type 与全部 biz_dict 字典类型都放行', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const rows: Row[] = [
    ...['order_status', 'stock_status', 'finance_status', 'unit', 'tax_rate', 'currency', 'doc_reason']
      .map((type) => ({ mapType: type, legacyValue: `旧值-${type}`, newValue: 'V' })),
    ...BIZ_DICT_TYPES.map((type) => ({
      mapType: `biz_dict:${type}`,
      legacyValue: `旧值-${type}`,
      newValue: 'V',
    })),
  ];
  const fixture = await writeFixture([{ domain: 'value_map', file: 'value-maps.json', rows }]);
  try {
    const report = await run(db, fixture, 'dry-run');
    expect(report.domains[0]?.errorCount).toBe(0);
    expect(report.issues).toEqual([]);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

async function seedPartners(db: Knex): Promise<void> {
  await db('business_entities').insert([
    { id: 'pe-c1', name: '客户一', entity_type: 'company', created_at: NOW, updated_at: NOW },
    { id: 'pe-c2', name: '客户二', entity_type: 'company', created_at: NOW, updated_at: NOW },
    { id: 'pe-s1', name: '供应商一', entity_type: 'company', created_at: NOW, updated_at: NOW },
  ]).onConflict('id').ignore();
  await db('customers').insert([
    { id: 'c1', entity_id: 'pe-c1', code: 'C1', created_by_id: ACTOR, created_at: NOW, updated_at: NOW },
    { id: 'c2', entity_id: 'pe-c2', code: 'C2', created_by_id: ACTOR, created_at: NOW, updated_at: NOW },
  ]).onConflict('code').ignore();
  await db('suppliers').insert({
    id: 's1', entity_id: 'pe-s1', code: 'S1', status: 'active', created_by_id: ACTOR,
    created_at: NOW, updated_at: NOW,
  }).onConflict('code').ignore();
}

function reconFiles(arRows: readonly Row[], apRows: readonly Row[]): readonly FixtureFile[] {
  return [
    { domain: 'receivable_opening', file: 'receivable-opening.json', rows: arRows },
    { domain: 'payable_opening', file: 'payable-opening.json', rows: apRows },
  ];
}

test('应收应付期初：dry-run 不写；apply 建已确认期初；重复 apply 不重复；新导出件更新金额并删掉消失行；对账一致', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedPartners(db);
  const first = await writeFixture(reconFiles(
    [
      { sourceKey: 'C1', partnerCode: 'C1', periodAmount: 123.45 },
      { sourceKey: 'C2', partnerCode: 'C2', periodAmount: 0 },
    ],
    [{ sourceKey: 'S1', partnerCode: 'S1', periodAmount: 67.89 }],
  ));
  const second = await writeFixture(reconFiles(
    [{ sourceKey: 'C1', partnerCode: 'C1', periodAmount: 200 }],
    [{ sourceKey: 'S1', partnerCode: 'S1', periodAmount: 67.89 }],
  ), 'prereq-batch-2');
  try {
    const before = await counts(db, ['receivable_recons', 'payable_recons', 'legacy_code_mappings']);
    const dry = await run(db, first, 'dry-run');
    expect(dry.domains.map((domain) => [domain.domain, domain.wouldCreate])).toEqual([
      ['receivable_opening', 2], ['payable_opening', 1],
    ]);
    expect(await counts(db, ['receivable_recons', 'payable_recons', 'legacy_code_mappings'])).toEqual(before);

    const applied = await run(db, first, 'apply');
    expect(applied.domains.map((domain) => [domain.domain, domain.wouldCreate])).toEqual([
      ['receivable_opening', 2], ['payable_opening', 1],
    ]);
    const ar = await db('receivable_recons')
      .orderBy('customer_id')
      .select<{ doc_no: string; customer_id: string; period_amount: string; status: string; remark: string; source_system: string; recon_date: string }[]>(
        'doc_no', 'customer_id', 'period_amount', 'status', 'remark', 'source_system',
        db.raw('recon_date::text as recon_date'),
      );
    expect(ar).toEqual([
      expect.objectContaining({ customer_id: 'c1', period_amount: '123.45', status: 'confirmed', remark: '期初', source_system: 'legacy' }),
      expect.objectContaining({ customer_id: 'c2', period_amount: '0.00', status: 'confirmed', remark: '期初', source_system: 'legacy' }),
    ]);
    expect(ar.every((row) => row.recon_date === FROZEN)).toBe(true);
    const ap = await db('payable_recons').first<{ supplier_id: string; period_amount: string; status: string }>(
      'supplier_id', 'period_amount', 'status',
    );
    expect(ap).toEqual({ supplier_id: 's1', period_amount: '67.89', status: 'confirmed' });

    const repeat = await run(db, first, 'apply');
    expect(repeat.domains.map((domain) => domain.wouldCreate)).toEqual(
      applied.domains.map((domain) => domain.wouldCreate),
    );
    expect(await counts(db, ['receivable_recons', 'payable_recons'])).toEqual({
      receivable_recons: before.receivable_recons + 2,
      payable_recons: before.payable_recons + 1,
    });

    const corrected = await run(db, second, 'apply');
    expect(corrected.domains.find((domain) => domain.domain === 'receivable_opening')?.wouldUpdate).toBe(2);
    const after = await db('receivable_recons')
      .orderBy('customer_id')
      .select<{ customer_id: string; period_amount: string; doc_no: string }[]>('customer_id', 'period_amount', 'doc_no');
    expect(after).toEqual([{ customer_id: 'c1', period_amount: '200.00', doc_no: after[0]?.doc_no }]);
    expect(after[0]?.doc_no).toMatch(/^AROPEN-20261217-[0-9A-F]{8}$/u);

    const report = await reconcileLegacyImport(db, {
      master: loadLegacyExport({ dir: second.dir, manifest: second.manifest }),
    });
    const byDomain = new Map(report.domains.map((domain) => [domain.domain, domain] as const));
    for (const domain of ['receivable_opening', 'payable_opening']) {
      const entry = byDomain.get(domain);
      expect(entry, `${domain} 应在对账报告里`).toBeDefined();
      expect(entry?.rowDiff).toBe(0);
      expect(entry?.amount).toBe('match');
      expect(entry?.codes).toEqual([]);
    }
    expect(report.codes).toEqual([]);
  } finally {
    await rm(first.dir, { recursive: true, force: true });
    await rm(second.dir, { recursive: true, force: true });
  }
}, TIMEOUT);

test('应收期初：往来单位找不到、金额超过两位小数、已存在期初时空导出件，都整批挡下', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seedPartners(db);

  const unknown = await writeFixture([{
    domain: 'receivable_opening',
    file: 'receivable-opening.json',
    rows: [{ sourceKey: 'C9', partnerCode: 'C9', periodAmount: 1 }],
  }]);
  try {
    const report = await run(db, unknown, 'dry-run');
    expect(report.issues).toEqual([expect.objectContaining({
      sourceKey: 'opening:receivable:2026-12-17:C9', field: 'partnerCode', code: 'LEGACY_REF_NOT_FOUND',
    })]);
    expect(await db('receivable_recons').first()).toBeUndefined();
  } finally {
    await rm(unknown.dir, { recursive: true, force: true });
  }

  const fractional = await writeFixture([{
    domain: 'receivable_opening',
    file: 'receivable-opening.json',
    rows: [{ sourceKey: 'C1', partnerCode: 'C1', periodAmount: 12.345 }],
  }]);
  try {
    const report = await run(db, fractional, 'dry-run');
    expect(report.issues).toEqual([expect.objectContaining({
      sourceKey: 'opening:receivable:2026-12-17:C1', field: 'periodAmount', code: 'LEGACY_VALUE_INVALID',
    })]);
  } finally {
    await rm(fractional.dir, { recursive: true, force: true });
  }

  const populated = await writeFixture([{
    domain: 'receivable_opening',
    file: 'receivable-opening.json',
    rows: [{ sourceKey: 'C1', partnerCode: 'C1', periodAmount: 10 }],
  }]);
  const empty = await writeFixture([{
    domain: 'receivable_opening',
    file: 'receivable-opening.json',
    rows: [],
  }], 'prereq-empty');
  try {
    await run(db, populated, 'apply');
    const guarded = await run(db, empty, 'dry-run');
    expect(guarded.issues).toEqual([expect.objectContaining({ code: 'LEGACY_EMPTY_OPENING' })]);
    const allowed = await run(db, empty, 'dry-run', true);
    expect(allowed.issues).toEqual([]);
    const cleared = await run(db, empty, 'apply', true);
    expect(cleared.domains[0]?.wouldUpdate).toBe(1);
    expect(await db('receivable_recons').first()).toBeUndefined();
  } finally {
    await rm(populated.dir, { recursive: true, force: true });
    await rm(empty.dir, { recursive: true, force: true });
  }
}, TIMEOUT);
