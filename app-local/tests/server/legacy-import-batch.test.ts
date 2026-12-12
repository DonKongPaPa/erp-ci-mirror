// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import {
  loadLegacyExport,
  runLegacyImport,
  type LegacyImportReport,
} from '../../server/legacy-import.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-068 工具片二 B：本机导入脚本的核心（映射 + 幂等）在真 Postgres 上的验收。
 *
 * 覆盖任务书要求的三条：
 *   1. plan / dry-run 不写库；
 *   2. 同一份导出件跑两遍 apply，第二遍新增 0 行；
 *   3. 一条映射不上的行进 legacy_import_issues，整批回滚（设计验收第 2 条）。
 * 另加一条：换一份导出批（幂等键变）再 apply，靠 legacy_code_mappings 跳过，
 * 数据行仍然不新增。
 *
 * 导出件是自造的最小样本；客户名、联系人、电话、地址都是编造的测试值。
 */
const TIMEOUT = 180_000;

const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ACTOR = 'legacy-import-test-actor';

const DATA_TABLES = [
  'items',
  'business_entities',
  'customers',
  'suppliers',
  'contacts',
  'customer_addresses',
  'biz_dict_entries',
  'boms',
  'bom_lines',
  'bom_operations',
  'stock_docs',
  'stock_doc_lines',
  'stock_balances',
] as const;

const ARCHIVE_TABLES = [
  'legacy_code_mappings',
  'legacy_import_batches',
  'legacy_import_issues',
] as const;

type Row = Record<string, unknown>;

interface FixtureOptions {
  readonly suffix: string;
  readonly exportBatch?: string;
  readonly itemUnit?: string;
  readonly itemUnits?: readonly string[];
  readonly itemCount?: number;
  readonly includeReferenceDomains?: boolean;
  readonly omitItemAddedTime?: boolean;
  readonly omitBomIsDefault?: boolean;
  readonly omitBomLineQty?: boolean;
  readonly openingQty?: number;
  readonly openingSecondItem?: boolean;
  readonly openingSecondQty?: number;
  readonly omitOpeningZero?: boolean;
  readonly itemPurchasePrice?: number;
  readonly omitCustomerAddedTime?: boolean;
  readonly customFieldsSource?: 'direct' | 'property';
  readonly customFieldCount?: number;
  readonly startedAt?: string;
  readonly omitBomCreatedAt?: boolean;
  readonly bomCreatedAt?: number;
  readonly emptyOpening?: boolean;
  readonly duplicateCustomerCode?: boolean;
}

interface Fixture {
  readonly dir: string;
  readonly manifest: string;
  readonly suffix: string;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function itemRows(options: FixtureOptions): Row[] {
  const count = options.itemCount ?? 1;
  return Array.from({ length: count }, (_, index) => ({
    id: Number(`${options.suffix.length}0${index + 1}`),
    code: `M-${options.suffix}-${index + 1}`,
    name: `测试物料${options.suffix}${index + 1}`,
    unit: options.itemUnits?.[index] ?? options.itemUnit ?? '件',
    categoryCode: `CAT${options.suffix}`,
    description: '1*2',
    orderPrice: options.itemPurchasePrice ?? 10.5,
    salePrice: '12.5',
    stockMin: 1,
    stockMax: 10,
    auxUnit: '件',
    unitRatio: 2,
    purchaseLeadDays: 3,
    diasbleFlag: 0,
    ...(options.omitItemAddedTime === true && index === 0 ? {} : { addedTime: 1_700_000_000_000 }),
  }));
}

function customerRows(options: FixtureOptions): Row[] {
  const count = options.customFieldCount ?? 1;
  const customFields = Array.from({ length: count }, (_, index) => ({
    name: `字段${index + 1}`,
    value: `值${index + 1}`,
  }));
  const row: Row = {
    id: Number(`${options.suffix.length}1`),
    customerNo: `C-${options.suffix}`,
    customerName: `测试客户${options.suffix}`,
    employeeName: `销售${options.suffix}`,
    tradeType: '内贸',
    groupId: 0,
    groupName: `客户组${options.suffix}`,
    contacterName: `联系人甲${options.suffix}`,
    telNo: '000-0000',
    address: `测试交货地址${options.suffix}`,
    registeredAddress: `测试注册地址${options.suffix}`,
    remarks: '测试客户备注',
    website: 'https://customer.example.invalid',
    sourceCode: 'SRC',
    levelCode: 'LV1',
    sizeCode: 'S1',
    legalPerson: '测试法人',
    followStatus: '成交',
    labels: ['标签甲'],
    socialMediaType: '微信',
    socialAccount: 'acct',
    department: '销售部',
    decisionRole: '决策人',
    ...(options.omitCustomerAddedTime === true ? {} : { addedTime: 1_700_000_000_000 }),
  };
  if (options.customFieldsSource === 'property') {
    row.property_value = JSON.stringify([customFields[0]]);
    if (customFields[1] !== undefined) row.property_value1 = '纯文本';
    for (let index = 2; index < customFields.length; index += 1) {
      row[`property_value${index}`] = customFields[index]!.value;
    }
  } else {
    row.customFields = customFields;
  }
  if (options.duplicateCustomerCode === true) {
    return [
      row,
      {
        ...row,
        id: Number(`${options.suffix.length}9`),
        customerName: `测试客户${options.suffix}副本`,
      },
    ];
  }
  return [row];
}

function supplierRows(options: FixtureOptions): Row[] {
  return [{
    id: Number(`${options.suffix.length}2`),
    code: `S-${options.suffix}`,
    name: `测试供应商${options.suffix}`,
    groupId: 1,
    groupName: `辅料组${options.suffix}`,
    contacterName: `联系人乙${options.suffix}`,
    contacterTitle: '经理',
    mobile: '000-1111',
    email: 'supplier@example.invalid',
    propertyValue1: '13%',
    remarks: '测试备注',
    licenseNo: `LIC-${options.suffix}`,
    registeredAddress: `测试注册地址${options.suffix}`,
    payeeAccountNo: '6222-0000-0000',
    payeeBankName: '测试银行',
    payeeBankCode: 'BANK1',
    buyerName: `采购${options.suffix}`,
    addedTime: 1_700_000_000_000,
  }];
}

function bomRows(options: FixtureOptions): Row[] {
  const row: Row = {
    sourceKey: `BOM-${options.suffix}`,
    bomNo: `BOM-${options.suffix}`,
    version: 'A',
    productCode: `M-${options.suffix}-1`,
    lines: [{
      itemCode: `M-${options.suffix}-1`,
      lossRate: 0.01,
      lineNo: 1,
    }],
    operations: [{
      sourceKey: `BOM-${options.suffix}-op-1`,
      stepNo: 10,
      operationCode: 'OP-1',
      name: '测试工序',
      unitWorkload: 1.5,
      unitPrice: 2.5,
      note: '工序备注',
    }],
  };
  if (options.omitBomCreatedAt !== true) row.createdAt = options.bomCreatedAt ?? 1_700_000_000_000;
  if (options.omitBomIsDefault !== true) row.isDefault = '是';
  if (options.omitBomLineQty !== true) (row.lines as Row[])[0]!.qty = 2;
  return [row];
}

function openingRows(options: FixtureOptions): Row[] {
  if (options.emptyOpening === true) return [];
  const rows: Row[] = [
    {
      sourceKey: `M-${options.suffix}-1|WH${options.suffix}`,
      itemCode: `M-${options.suffix}-1`,
      warehouseCode: `WH${options.suffix}`,
      qty: options.openingQty ?? 5,
      openingCost: 10.5,
    },
  ];
  if (options.openingSecondItem === true) {
    rows.push({
      sourceKey: `M-${options.suffix}-2|WH${options.suffix}`,
      itemCode: `M-${options.suffix}-2`,
      warehouseCode: `WH${options.suffix}`,
      qty: options.openingSecondQty ?? 3,
      openingCost: 7,
    });
  }
  if (options.omitOpeningZero !== true) {
    rows.push({
      sourceKey: `M-${options.suffix}-1|WH${options.suffix}#zero`,
      itemCode: `M-${options.suffix}-1`,
      warehouseCode: `WH${options.suffix}`,
      qty: 0,
    });
  }
  return rows;
}

async function writeFixture(options: FixtureOptions): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-import-'));
  const files: { domain: string; file: string; rows: Row[] }[] = [
    { domain: 'item', file: 'item.json', rows: itemRows(options) },
  ];
  if (options.includeReferenceDomains !== false) {
    files.push(
      { domain: 'customer', file: 'customer.json', rows: customerRows(options) },
      { domain: 'supplier', file: 'supplier.json', rows: supplierRows(options) },
      { domain: 'bom', file: 'bom.json', rows: bomRows(options) },
      { domain: 'stock_opening', file: 'stock_opening.json', rows: openingRows(options) },
    );
  }
  const domains: Row[] = [];
  for (const entry of files) {
    const text = `${JSON.stringify(entry.rows, null, 2)}\n`;
    await writeFile(path.join(root, entry.file), text, 'utf8');
    domains.push({
      domain: entry.domain,
      file: entry.file,
      sha256: sha256(text),
      rows: entry.rows.length,
      sourceKeyField: entry.domain === 'bom' || entry.domain === 'stock_opening' ? 'sourceKey' : 'id',
    });
  }
  const manifestPath = path.join(root, 'manifest.json');
  await writeFile(manifestPath, `${JSON.stringify({
    version: 1,
    exportBatch: options.exportBatch ?? `batch-${options.suffix}`,
    generatedAt: '2026-12-01T00:00:00.000Z',
    startedAt: options.startedAt ?? '2026-12-01T00:00:00.000Z',
    mappingFile: null,
    domains,
  }, null, 2)}\n`, 'utf8');
  return { dir: root, manifest: manifestPath, suffix: options.suffix };
}

async function removeFixture(fixture: Fixture): Promise<void> {
  await rm(fixture.dir, { recursive: true, force: true });
}

async function seedReferences(db: Knex, suffix: string): Promise<void> {
  const now = new Date('2026-01-01T00:00:00.000Z');
  await db('units').insert({
    code: 'PCS',
    name: '件',
    decimals: 3,
    status: 'active',
    created_at: now,
    updated_at: now,
  }).onConflict('code').ignore();
  await db('item_categories').insert({
    id: `cat-${suffix}`,
    code: `CAT${suffix}`,
    name: `类目${suffix}`,
    parent_id: null,
    status: 'active',
    created_at: now,
    updated_at: now,
    sort: 0,
  }).onConflict('code').ignore();
  await db('warehouses').insert({
    id: `wh-${suffix}`,
    code: `WH${suffix}`,
    name: `主仓${suffix}`,
    status: 'active',
    note: '',
    created_at: now,
    updated_at: now,
  }).onConflict('code').ignore();
  await db('legacy_value_maps').insert({
    id: `map-${suffix}`,
    map_type: 'unit',
    legacy_value: '件',
    new_value: 'PCS',
  }).onConflict(['map_type', 'legacy_value']).ignore();
}

async function tableCounts(db: Knex, tables: readonly string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const row = await db(table).count<{ count: string }>('* as count').first();
    counts[table] = Number(row?.count ?? 0);
  }
  return counts;
}

async function expectNoDataChanges(
  db: Knex,
  before: Record<string, number>,
  tables: readonly string[],
): Promise<void> {
  const after = await tableCounts(db, tables);
  expect(after).toEqual(before);
}

async function dictCode(db: Knex, dictType: string, name: string): Promise<string> {
  const row = await db('biz_dict_entries')
    .where({ dict_type: dictType, name, status: 'active' })
    .first<{ code: string }>('code');
  expect({ dictType, name, found: row !== undefined }).toEqual({ dictType, name, found: true });
  return row!.code;
}

async function run(
  db: Knex | null,
  fixture: Fixture,
  mode: 'plan' | 'dry-run' | 'apply',
  domains?: readonly string[],
  frozenDate = '2026-12-15',
  allowEmptyOpening = false,
): Promise<LegacyImportReport> {
  const data = loadLegacyExport({
    dir: fixture.dir,
    manifest: fixture.manifest,
    domains,
  });
  return await runLegacyImport(db, data, {
    mode,
    actorId: ACTOR,
    frozenDate,
    allowEmptyOpening,
  });
}

test('plan 与 dry-run 不写任何表：行数与跑之前一致', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'plan';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({ suffix });
  try {
    const before = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);

    const plan = await run(null, fixture, 'plan');
    expect(plan.mode).toBe('plan');
    expect(plan.domains.map((domain) => domain.domain)).toEqual([
      'item', 'customer', 'supplier', 'bom', 'stock_opening',
    ]);
    expect(plan.domains.find((domain) => domain.domain === 'item')?.wouldCreate).toBe(1);
    await expectNoDataChanges(db, before, [...DATA_TABLES, ...ARCHIVE_TABLES]);

    const dryRun = await run(db, fixture, 'dry-run');
    expect(dryRun.mode).toBe('dry-run');
    expect(dryRun.domains.find((domain) => domain.domain === 'item')?.wouldCreate).toBe(1);
    expect(dryRun.domains.find((domain) => domain.domain === 'stock_opening')?.wouldCreate).toBe(1);
    // 零数量行只进 issues，不挡整批。
    expect(dryRun.issues.some((issue) => issue.code === 'LEGACY_ZERO_QTY_SKIPPED')).toBe(true);
    await expectNoDataChanges(db, before, [...DATA_TABLES, ...ARCHIVE_TABLES]);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('apply 跑两遍：同一份导出件第二遍不新增任何数据行', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'twice';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({ suffix });
  try {
    const before = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);
    const first = await run(db, fixture, 'apply');
    expect(first.issues.filter((issue) => issue.code === 'LEGACY_REQUIRED_EMPTY')).toEqual([]);
    const afterFirst = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);

    // 物料 1、客户 1、供应商 1、BOM 1、期初结存 1，各表至少增加一行。
    expect(afterFirst.items).toBe(before.items + 1);
    expect(afterFirst.customers).toBe(before.customers + 1);
    expect(afterFirst.suppliers).toBe(before.suppliers + 1);
    expect(afterFirst.boms).toBe(before.boms + 1);
    expect(afterFirst.bom_lines).toBe(before.bom_lines + 1);
    expect(afterFirst.bom_operations).toBe(before.bom_operations + 1);
    const operation = await db('bom_operations').first<{
      step_no: number;
      operation_code: string;
      name: string;
      unit_workload: string;
      unit_price: string;
      note: string;
    }>('step_no', 'operation_code', 'name', 'unit_workload', 'unit_price', 'note');
    expect(operation).toEqual({
      step_no: 10,
      operation_code: 'OP-1',
      name: '测试工序',
      unit_workload: '1.5000',
      unit_price: '2.50',
      note: '工序备注',
    });
    expect(afterFirst.stock_docs).toBe(before.stock_docs + 1);
    expect(afterFirst.stock_doc_lines).toBe(before.stock_doc_lines + 1);
    expect(afterFirst.stock_balances).toBe(before.stock_balances + 1);
    expect(afterFirst.legacy_import_batches).toBe(before.legacy_import_batches + 5);

    // C20：客户备注原样落 customers.note。
    const customer = await db('customers').first<{
      note: string | null;
      trade_type: string | null;
      website: string | null;
      source_code: string | null;
      level_code: string | null;
      size_code: string | null;
      legal_person: string | null;
      follow_up_status_code: string | null;
      tag_codes: unknown;
      custom_fields: unknown;
    }>('note', 'trade_type', 'website', 'source_code', 'level_code', 'size_code',
      'legal_person', 'follow_up_status_code', 'tag_codes', 'custom_fields');
    expect(customer?.note).toBe('测试客户备注');
    expect(customer?.website).toBe('https://customer.example.invalid');
    expect(customer?.legal_person).toBe('测试法人');
    expect(customer?.custom_fields).toEqual([{ name: '字段1', value: '值1' }]);

    const tradeTypeCode = await dictCode(db, 'trade_type', '内贸');
    const sourceCode = await dictCode(db, 'customer_source', 'SRC');
    const levelCode = await dictCode(db, 'customer_level', 'LV1');
    const sizeCode = await dictCode(db, 'company_scale', 'S1');
    const followUpCode = await dictCode(db, 'follow_up_status', '成交');
    const tagCode = await dictCode(db, 'customer_tag', '标签甲');
    expect(customer?.trade_type).toBe(tradeTypeCode);
    expect(customer?.source_code).toBe(sourceCode);
    expect(customer?.level_code).toBe(levelCode);
    expect(customer?.size_code).toBe(sizeCode);
    expect(customer?.follow_up_status_code).toBe(followUpCode);
    expect(customer?.tag_codes).toEqual([tagCode]);

    const socialCode = await dictCode(db, 'social_media_type', '微信');
    const decisionCode = await dictCode(db, 'decision_role', '决策人');
    const contact = await db('contacts').orderBy('owner_type').first<{
      social_media_type: string | null;
      social_account: string | null;
      department: string | null;
      decision_role: string | null;
    }>('social_media_type', 'social_account', 'department', 'decision_role');
    expect(contact).toEqual({
      social_media_type: socialCode,
      social_account: 'acct',
      department: '销售部',
      decision_role: decisionCode,
    });

    const mappings = await db('legacy_value_maps')
      .whereIn('map_type', [
        'biz_dict:trade_type', 'biz_dict:customer_source', 'biz_dict:customer_level',
        'biz_dict:company_scale', 'biz_dict:follow_up_status', 'biz_dict:customer_tag',
        'biz_dict:social_media_type', 'biz_dict:decision_role',
        'biz_dict:customer_group', 'biz_dict:supplier_group',
      ])
      .select<{ map_type: string; legacy_value: string; new_value: string }[]>(
        'map_type', 'legacy_value', 'new_value',
      );
    const mapping = (mapType: string, value: string): string | undefined =>
      mappings.find((row) => row.map_type === mapType && row.legacy_value === value)?.new_value;
    expect(mapping('biz_dict:trade_type', '内贸')).toBe(tradeTypeCode);
    expect(mapping('biz_dict:customer_source', 'SRC')).toBe(sourceCode);
    expect(mapping('biz_dict:customer_level', 'LV1')).toBe(levelCode);
    expect(mapping('biz_dict:company_scale', 'S1')).toBe(sizeCode);
    expect(mapping('biz_dict:follow_up_status', '成交')).toBe(followUpCode);
    expect(mapping('biz_dict:customer_tag', '标签甲')).toBe(tagCode);
    expect(mapping('biz_dict:social_media_type', '微信')).toBe(socialCode);
    expect(mapping('biz_dict:decision_role', '决策人')).toBe(decisionCode);

    const item = await db('items').first<{
      stock_min: string | null;
      stock_max: string | null;
      aux_unit_code: string | null;
      unit_ratio: string | null;
      purchase_lead_days: number | null;
    }>('stock_min', 'stock_max', 'aux_unit_code', 'unit_ratio', 'purchase_lead_days');
    expect(Number(item?.stock_min)).toBe(1);
    expect(Number(item?.stock_max)).toBe(10);
    expect(item?.aux_unit_code).toBe('PCS');
    expect(Number(item?.unit_ratio)).toBe(2);
    expect(item?.purchase_lead_days).toBe(3);

    const supplier = await db('suppliers').first<{
      payee_account_no: string | null;
      payee_bank_name: string | null;
      payee_bank_code: string | null;
      buyer_user_id: string | null;
    }>('payee_account_no', 'payee_bank_name', 'payee_bank_code', 'buyer_user_id');
    expect(supplier?.payee_account_no).toBe('6222-0000-0000');
    expect(supplier?.payee_bank_name).toBe('测试银行');
    expect(supplier?.payee_bank_code).toBe('BANK1');
    expect(supplier?.buyer_user_id).toBeNull();

    // contact / customer_address 也写对照表。
    const mappingDomains = await db('legacy_code_mappings').select<{ domain: string }[]>('domain');
    expect(mappingDomains.filter((row) => row.domain === 'contact')).toHaveLength(2);
    expect(mappingDomains.filter((row) => row.domain === 'customer_address')).toHaveLength(1);

    // 非阻塞 issue 也要落库：字段缺列、可选人员引用、零数量跳过。
    const storedIssues = await db('legacy_import_issues')
      .select<{ source_key: string; reason: string }[]>('source_key', 'reason');
    expect(storedIssues.map((row) => row.reason).sort()).toEqual(expect.arrayContaining([
      'LEGACY_COLUMN_MISSING',
      'LEGACY_OPTIONAL_REF_NOT_FOUND',
      'LEGACY_ZERO_QTY_SKIPPED',
    ]));
    expect(storedIssues.every((row) => row.source_key !== '')).toBe(true);

    // 批次记导出目录与清单 sha，不记域文件路径 / 文件 sha。
    const manifestSha = sha256(await readFile(fixture.manifest, 'utf8'));
    const batches = await db('legacy_import_batches')
      .select<{ dir: string; manifest_sha256: string }[]>('dir', 'manifest_sha256');
    expect(batches).toHaveLength(5);
    for (const batch of batches) {
      expect(batch.dir).toBe(fixture.dir);
      expect(batch.manifest_sha256).toBe(manifestSha);
    }

    // 报告补 idemKey / linkEdges / amountTotal。
    expect(first.idemKey).toMatch(/^[0-9a-f]{64}$/u);
    expect(first.linkEdges).toBe(0);
    expect(first.amountTotal).toBeNull();

    const second = await run(db, fixture, 'apply');
    const afterSecond = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);
    expect(afterSecond).toEqual(afterFirst);
    expect(second.domains.length).toBe(5);
    // 同幂等键直接回上次批次报告：不会重算成 create=0 / skip=N。
    expect(second.domains.find((domain) => domain.domain === 'item')?.wouldCreate)
      .toBe(first.domains.find((domain) => domain.domain === 'item')?.wouldCreate);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('换一份导出批再 apply：靠对照表判已迁，数据行仍不新增', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'repull';
  await seedReferences(db, suffix);
  const firstFixture = await writeFixture({
    suffix, exportBatch: `batch-${suffix}-a`, omitOpeningZero: true,
  });
  const secondFixture = await writeFixture({
    suffix, exportBatch: `batch-${suffix}-b`, omitOpeningZero: true,
  });
  try {
    await run(db, firstFixture, 'apply');
    const afterFirst = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);

    const second = await run(db, secondFixture, 'apply');
    const afterSecond = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);

    // 数据行一条不多；批次多了 5 条（每个域一条新批），issues 随批重记。
    for (const table of DATA_TABLES) {
      expect({ table, count: afterSecond[table] }).toEqual({ table, count: afterFirst[table] });
    }
    expect(afterSecond.legacy_import_batches).toBe(afterFirst.legacy_import_batches + 5);
    for (const domain of second.domains) {
      expect({ domain: domain.domain, wouldCreate: domain.wouldCreate })
        .toEqual({ domain: domain.domain, wouldCreate: 0 });
      expect({ domain: domain.domain, errorCount: domain.errorCount })
        .toEqual({ domain: domain.domain, errorCount: 0 });
    }
    const items = second.domains.find((domain) => domain.domain === 'item');
    expect(items?.wouldSkip).toBe(1);
    const opening = second.domains.find((domain) => domain.domain === 'stock_opening');
    expect(opening?.wouldCreate).toBe(0);
    expect(opening?.wouldUpdate).toBe(1);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('映射不上的行落 issues，该域整批回滚，其他域不受影响', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'bad';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({
    suffix,
    itemCount: 2,
    itemUnits: ['件', '不存在的单位'],
    includeReferenceDomains: true,
  });
  try {
    const before = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);
    const report = await run(db, fixture, 'apply', ['item', 'customer', 'supplier']);
    const after = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);

    // 物料整批回滚：一条都没写，对照表也没有物料的映射。
    expect(after.items).toBe(before.items);
    const itemMappings = await db('legacy_code_mappings').where({ domain: 'item' }).count<{ count: string }>('* as count').first();
    expect(Number(itemMappings?.count ?? 0)).toBe(0);

    // 其他域不受影响：客户与供应商照常迁入。
    expect(after.customers).toBe(before.customers + 1);
    expect(after.suppliers).toBe(before.suppliers + 1);

    // 问题落库：旧键 + 原因码。
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_VALUE_UNMAPPED' })
      .select('source_key', 'field', 'reason');
    expect(issues).toEqual([
      expect.objectContaining({ source_key: expect.any(String), field: 'unit', reason: 'LEGACY_VALUE_UNMAPPED' }),
    ]);
    expect(report.domains[0]?.errorCount).toBe(1);
    expect(report.issues.filter((issue) => issue.code === 'LEGACY_VALUE_UNMAPPED')).toEqual([
      expect.objectContaining({ code: 'LEGACY_VALUE_UNMAPPED', field: 'unit' }),
    ]);

    // 批次：物料 failed，其余 completed。
    const batches = await db('legacy_import_batches').select('phase');
    expect(batches.map((batch) => (batch as { phase: string }).phase).sort()).toEqual([
      'completed', 'completed', 'failed',
    ]);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);


test('同一冻结日的期初换批：并进已有期初单，已有键更新数量、新键加行', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'openmerge';
  await seedReferences(db, suffix);
  const firstFixture = await writeFixture({
    suffix, itemCount: 2, openingQty: 5, omitOpeningZero: true,
  });
  const secondFixture = await writeFixture({
    suffix,
    itemCount: 2,
    openingQty: 7,
    openingSecondItem: true,
    openingSecondQty: 3,
    omitOpeningZero: true,
    exportBatch: `batch-${suffix}-b`,
  });
  try {
    await run(db, firstFixture, 'apply');
    const second = await run(db, secondFixture, 'apply');

    const openingReport = second.domains.find((domain) => domain.domain === 'stock_opening');
    expect(openingReport?.wouldCreate).toBe(1);
    expect(openingReport?.wouldUpdate).toBe(1);
    expect(openingReport?.errorCount).toBe(0);

    const docs = await db('stock_docs')
      .where({ source_system: 'legacy' })
      .select<{ id: string; doc_no: string; total_qty: string }[]>('id', 'doc_no', 'total_qty');
    expect(docs).toHaveLength(1);
    expect(docs[0]!.doc_no).toBe('OPENING-20261215');
    expect(Number(docs[0]!.total_qty)).toBe(10);

    const lines = await db('stock_doc_lines')
      .where({ doc_id: docs[0]!.id })
      .select<{ item_id: string; qty: string }[]>('item_id', 'qty');
    expect(lines).toHaveLength(2);

    const items = await db('items')
      .whereIn('code', [`M-${suffix}-1`, `M-${suffix}-2`])
      .select<{ id: string; code: string }[]>('id', 'code');
    const itemByCode = new Map(items.map((item) => [item.code, item.id] as const));
    const balances = await db('stock_balances')
      .whereIn('item_id', [...itemByCode.values()])
      .select<{ item_id: string; qty: string }[]>('item_id', 'qty');
    expect(balances).toHaveLength(2);
    const qtyByItem = new Map(balances.map((row) => [row.item_id, Number(row.qty)] as const));
    expect(qtyByItem.get(itemByCode.get(`M-${suffix}-1`)!)).toBe(7);
    expect(qtyByItem.get(itemByCode.get(`M-${suffix}-2`)!)).toBe(3);

    const batches = await db('legacy_import_batches').select<{ phase: string }[]>('phase');
    expect(batches.every((batch) => batch.phase === 'completed')).toBe(true);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('BOM 必填 isDefault / qty 缺失进 issues，BOM 批失败但物料照常迁入', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'bombreq';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({
    suffix,
    omitBomIsDefault: true,
    omitBomLineQty: true,
  });
  try {
    const report = await run(db, fixture, 'apply', ['item', 'bom']);
    const items = await db('items').count<{ count: string }>('* as count').first();
    expect(Number(items?.count ?? 0)).toBe(1);
    const boms = await db('boms').count<{ count: string }>('* as count').first();
    expect(Number(boms?.count ?? 0)).toBe(0);
    const bomReport = report.domains.find((domain) => domain.domain === 'bom');
    expect(bomReport?.errorCount).toBe(2);
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_REQUIRED_EMPTY' })
      .select<{ field: string }[]>('field');
    expect(issues.map((row) => row.field).sort()).toEqual(['isDefault', 'qty']);
    const failed = await db('legacy_import_batches').where({ phase: 'failed' }).first('id');
    expect(failed).toBeDefined();
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('旧数据缺审计时间时取导出批 startedAt，不用迁移运行时间', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'audittime';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({ suffix, omitItemAddedTime: true, includeReferenceDomains: false });
  try {
    await run(db, fixture, 'apply', ['item']);
    const item = await db('items').first<{ created_at: Date; updated_at: Date }>('created_at', 'updated_at');
    expect(item?.created_at.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(item?.updated_at.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('trial-01 布局：逐页复核 sha256 与行数，输出带 startedAt', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-trial-'));
  try {
    const row = itemRows({ suffix: 'trial' })[0]!;
    const pageText = `${JSON.stringify({ list: [row] })}\n`;
    const domainDir = path.join(root, '物品');
    await mkdir(domainDir, { recursive: true });
    await writeFile(path.join(domainDir, 'page-0001.json'), pageText, 'utf8');
    await writeFile(path.join(domainDir, 'manifest.json'), `${JSON.stringify({
      domain: '物品',
      rowCount: 1,
      startedAt: '2026-12-01T00:00:00.000Z',
      pages: [{ page: 1, file: 'page-0001.json', rows: 1, sha256: sha256(pageText) }],
      response: { listKey: 'list' },
    }, null, 2)}\n`, 'utf8');

    const data = loadLegacyExport({ dir: root });
    expect(data.domains).toHaveLength(1);
    expect(data.domains[0]!.domain).toBe('item');
    expect(data.domains[0]!.rows).toHaveLength(1);
    expect(data.domains[0]!.startedAt).toBe('2026-12-01T00:00:00.000Z');

    await writeFile(path.join(domainDir, 'page-0001.json'), '{"list":[]}\n', 'utf8');
    expect(() => loadLegacyExport({ dir: root })).toThrow(/sha256/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, TIMEOUT);

test('CSV 导出件：BOM 头、sha256 与行数复核', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-csv-'));
  try {
    const csv = '\uFEFFid,code,name,unit,categoryCode\n901,CSV-1,测试物料CSV,件,CATcsv\n';
    await writeFile(path.join(root, 'item.csv'), csv, 'utf8');
    const manifestPath = path.join(root, 'manifest.json');
    const writeManifest = async (rows: number): Promise<void> => {
      await writeFile(manifestPath, `${JSON.stringify({
        version: 1,
        exportBatch: 'csv-batch',
        startedAt: '2026-12-01T00:00:00.000Z',
        domains: [{ domain: 'item', file: 'item.csv', sha256: sha256(csv), rows, sourceKeyField: 'id' }],
      }, null, 2)}\n`, 'utf8');
    };
    await writeManifest(1);
    const data = loadLegacyExport({ dir: root, manifest: manifestPath });
    expect(data.domains[0]!.rows).toHaveLength(1);
    expect(data.domains[0]!.rows[0]!.code).toBe('CSV-1');
    const report = await runLegacyImport(null, data, { mode: 'plan' });
    expect(report.domains[0]!.readRows).toBe(1);

    await writeManifest(2);
    expect(() => loadLegacyExport({ dir: root, manifest: manifestPath })).toThrow(/行数/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, TIMEOUT);


test('冻结日不同：新建一张期初单，旧单保留', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'opendate';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({ suffix, omitOpeningZero: true });
  try {
    await run(db, fixture, 'apply', undefined, '2026-12-15');
    const second = await run(db, fixture, 'apply', undefined, '2026-12-16');
    const docs = await db('stock_docs')
      .where({ source_system: 'legacy' })
      .select<{ doc_no: string }[]>('doc_no');
    expect(docs.map((doc) => doc.doc_no).sort()).toEqual(['OPENING-20261215', 'OPENING-20261216']);
    const opening = second.domains.find((domain) => domain.domain === 'stock_opening');
    expect(opening?.wouldCreate).toBe(1);
    expect(opening?.wouldUpdate).toBe(0);
    expect(opening?.errorCount).toBe(0);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('意外写错误：该域 failed，后面的域照常完成', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'harderr';
  await seedReferences(db, suffix);
  // 1e30 过得了行级校验，但 insert 时超出 items.base_purchase_price numeric(18,4)。
  const fixture = await writeFixture({ suffix, itemPurchasePrice: 1e30 });
  try {
    const report = await run(db, fixture, 'apply', ['item', 'customer']);
    const items = await db('items').count<{ count: string }>('* as count').first();
    expect(Number(items?.count ?? 0)).toBe(0);
    const customers = await db('customers').count<{ count: string }>('* as count').first();
    expect(Number(customers?.count ?? 0)).toBe(1);
    expect(report.domains[0]?.errorCount).toBeGreaterThanOrEqual(1);
    expect(report.domains[1]?.errorCount).toBe(0);
    const phases = await db('legacy_import_batches').select<{ phase: string }[]>('phase');
    expect(phases.map((batch) => batch.phase).sort()).toEqual(['completed', 'failed']);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);


test('导入后的客户：带原值 PATCH 200，列表回字典名称', async ({ connection, testApp }) => {
  const db = await connection.client<Knex>();
  const suffix = 'dictapi';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({ suffix });
  try {
    await run(db, fixture, 'apply', ['customer']);
    const customer = await db('customers').first<{ id: string }>('id');
    expect(customer).toBeDefined();

    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const detailResponse = await admin.fetch(`/customers/${customer!.id}`, { method: 'GET' });
    expect(detailResponse.status).toBe(200);
    const detail = await detailResponse.json() as {
      tradeType: string | null;
      sourceCode: string | null;
      levelCode: string | null;
      sizeCode: string | null;
      followUpStatusCode: string | null;
      tagCodes: string[] | null;
      legalPerson: string | null;
      alias: string | null;
      website: string | null;
      customFields: { name: string; value: string }[] | null;
      note: string | null;
    };

    const patchResponse = await admin.fetch(`/customers/${customer!.id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost',
        'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
      },
      body: JSON.stringify({
        tradeType: detail.tradeType,
        sourceCode: detail.sourceCode,
        levelCode: detail.levelCode,
        sizeCode: detail.sizeCode,
        followUpStatusCode: detail.followUpStatusCode,
        tagCodes: detail.tagCodes,
        legalPerson: detail.legalPerson,
        alias: detail.alias,
        website: detail.website,
        customFields: detail.customFields,
        note: detail.note,
      }),
    });
    if (patchResponse.status !== 200) {
      throw new Error(`PATCH 期望 200，实际 ${patchResponse.status}：${await patchResponse.text()}`);
    }

    const listResponse = await admin.fetch('/customers?page=1&pageSize=20', { method: 'GET' });
    expect(listResponse.status).toBe(200);
    const list = await listResponse.json() as {
      items: { id: string; group: string | null; source: string | null; level: string | null; followUpStatus: string | null }[];
    };
    const row = list.items.find((entry) => entry.id === customer!.id);
    const groupCode = await dictCode(db, 'customer_group', `客户组${suffix}`);
    expect(row).toEqual(expect.objectContaining({
      group: groupCode,
      source: 'SRC',
      level: 'LV1',
      followUpStatus: '成交',
    }));
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);


test('customFields 来源键：property_value / property_value1，不再只认 customFields', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'propfields';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({
    suffix,
    customFieldsSource: 'property',
    customFieldCount: 2,
  });
  try {
    await run(db, fixture, 'apply', ['customer']);
    const customer = await db('customers').first<{ custom_fields: unknown }>('custom_fields');
    expect(customer?.custom_fields).toEqual([
      { name: '字段1', value: '值1' },
      { name: 'property_value1', value: '纯文本' },
    ]);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('customFields 超过 10 组：进 issues，只存前 10 组', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'fieldslimit';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({
    suffix,
    customFieldCount: 11,
  });
  try {
    await run(db, fixture, 'apply', ['customer']);
    const customer = await db('customers').first<{ custom_fields: unknown[] }>('custom_fields');
    expect(customer?.custom_fields).toHaveLength(10);
    const issues = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_LIMIT_EXCEEDED' })
      .select<{ field: string }[]>('field');
    expect(issues).toEqual([{ field: 'customFields' }]);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('客户审计时间缺失：实体 / 客户 / 联系人 / 地址都取导出批 startedAt', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'custtime';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({
    suffix,
    omitCustomerAddedTime: true,
  });
  try {
    await run(db, fixture, 'apply', ['customer']);
    const timestamp = '2026-12-01T00:00:00.000Z';
    const entity = await db('business_entities').first<{ created_at: Date; updated_at: Date }>('created_at', 'updated_at');
    const customer = await db('customers').first<{ created_at: Date; updated_at: Date }>('created_at', 'updated_at');
    const contact = await db('contacts').first<{ created_at: Date; updated_at: Date }>('created_at', 'updated_at');
    const address = await db('customer_addresses').first<{ created_at: Date; updated_at: Date }>('created_at', 'updated_at');
    for (const row of [entity, customer, contact, address]) {
      expect(row?.created_at.toISOString()).toBe(timestamp);
      expect(row?.updated_at.toISOString()).toBe(timestamp);
    }
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);


test('BOM 生效日缺失时按本地时区取导出批 startedAt 的日期', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'localdate';
  await seedReferences(db, suffix);
  const startedAt = '2026-12-01T16:30:00.000Z';
  const fixture = await writeFixture({
    suffix,
    startedAt,
    omitBomCreatedAt: true,
    includeReferenceDomains: true,
  });
  try {
    await run(db, fixture, 'apply', ['item', 'bom']);
    const expectedDate = (() => {
      const value = new Date(startedAt);
      return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    })();
    const bom = await db('boms').first<{ effective_from: unknown }>('effective_from');
    const actual = bom?.effective_from;
    const actualDate = actual instanceof Date
      ? `${actual.getFullYear()}-${String(actual.getMonth() + 1).padStart(2, '0')}-${String(actual.getDate()).padStart(2, '0')}`
      : String(actual).slice(0, 10);
    expect(actualDate).toBe(expectedDate);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);


test('期初重拉：新导出件里消失的旧行删行、余额清零、单头重算', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'openremove';
  await seedReferences(db, suffix);
  const firstFixture = await writeFixture({
    suffix,
    itemCount: 2,
    openingQty: 5,
    openingSecondItem: true,
    openingSecondQty: 3,
    omitOpeningZero: true,
  });
  const secondFixture = await writeFixture({
    suffix,
    itemCount: 2,
    openingQty: 5,
    openingSecondItem: false,
    omitOpeningZero: true,
    exportBatch: `batch-${suffix}-b`,
  });
  try {
    await run(db, firstFixture, 'apply');
    await run(db, secondFixture, 'apply');

    const docs = await db('stock_docs')
      .where({ source_system: 'legacy' })
      .select<{ id: string; doc_no: string; total_qty: string }[]>('id', 'doc_no', 'total_qty');
    expect(docs).toHaveLength(1);
    expect(Number(docs[0]!.total_qty)).toBe(5);
    const lines = await db('stock_doc_lines')
      .where({ doc_id: docs[0]!.id })
      .select<{ item_id: string; qty: string }[]>('item_id', 'qty');
    expect(lines).toHaveLength(1);

    const items = await db('items')
      .whereIn('code', [`M-${suffix}-1`, `M-${suffix}-2`])
      .select<{ id: string; code: string }[]>('id', 'code');
    const itemByCode = new Map(items.map((item) => [item.code, item.id] as const));
    const balances = await db('stock_balances')
      .whereIn('item_id', [...itemByCode.values()])
      .select<{ item_id: string; qty: string }[]>('item_id', 'qty');
    const qtyByItem = new Map(balances.map((row) => [row.item_id, Number(row.qty)] as const));
    expect(qtyByItem.get(itemByCode.get(`M-${suffix}-1`)!)).toBe(5);
    expect(qtyByItem.get(itemByCode.get(`M-${suffix}-2`)!)).toBe(0);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('期初重拉：新导出件里修正为 0 的行把余额写成 0，不按跳过处理', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'openzero';
  await seedReferences(db, suffix);
  const firstFixture = await writeFixture({
    suffix,
    itemCount: 2,
    openingQty: 5,
    openingSecondItem: true,
    openingSecondQty: 3,
    omitOpeningZero: true,
  });
  const secondFixture = await writeFixture({
    suffix,
    itemCount: 2,
    openingQty: 5,
    openingSecondItem: true,
    openingSecondQty: 0,
    omitOpeningZero: true,
    exportBatch: `batch-${suffix}-b`,
  });
  try {
    await run(db, firstFixture, 'apply');
    const second = await run(db, secondFixture, 'apply');

    const docs = await db('stock_docs')
      .where({ source_system: 'legacy' })
      .select<{ id: string; total_qty: string }[]>('id', 'total_qty');
    expect(docs).toHaveLength(1);
    expect(Number(docs[0]!.total_qty)).toBe(5);
    const lines = await db('stock_doc_lines')
      .where({ doc_id: docs[0]!.id })
      .select<{ item_id: string; qty: string }[]>('item_id', 'qty');
    expect(lines).toHaveLength(1);

    const items = await db('items')
      .whereIn('code', [`M-${suffix}-1`, `M-${suffix}-2`])
      .select<{ id: string; code: string }[]>('id', 'code');
    const itemByCode = new Map(items.map((item) => [item.code, item.id] as const));
    const balances = await db('stock_balances')
      .whereIn('item_id', [...itemByCode.values()])
      .select<{ item_id: string; qty: string }[]>('item_id', 'qty');
    const qtyByItem = new Map(balances.map((row) => [row.item_id, Number(row.qty)] as const));
    expect(qtyByItem.get(itemByCode.get(`M-${suffix}-1`)!)).toBe(5);
    expect(qtyByItem.get(itemByCode.get(`M-${suffix}-2`)!)).toBe(0);

    const opening = second.domains.find((domain) => domain.domain === 'stock_opening');
    expect(opening?.errorCount).toBe(0);
    expect(opening?.wouldUpdate).toBe(2);
    const skipped = await db('legacy_import_issues')
      .where({ reason: 'LEGACY_ZERO_QTY_SKIPPED' })
      .count<{ count: string }>('* as count')
      .first();
    expect(Number(skipped?.count ?? 0)).toBe(0);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);


test('BOM 旧创建时间按本地时区取日期，跨日界不差一天', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'bomlocal';
  await seedReferences(db, suffix);
  const createdAt = Date.parse('2026-12-01T16:30:00.000Z');
  const fixture = await writeFixture({
    suffix,
    bomCreatedAt: createdAt,
    includeReferenceDomains: true,
  });
  try {
    await run(db, fixture, 'apply', ['item', 'bom']);
    const expectedDate = (() => {
      const value = new Date(createdAt);
      return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    })();
    const bom = await db('boms').first<{ effective_from: unknown }>('effective_from');
    const actual = bom?.effective_from;
    const actualDate = actual instanceof Date
      ? `${actual.getFullYear()}-${String(actual.getMonth() + 1).padStart(2, '0')}-${String(actual.getDate()).padStart(2, '0')}`
      : String(actual).slice(0, 10);
    expect(actualDate).toBe(expectedDate);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);


test('同一冻结日的期初导出件为空：默认阻塞、不清行与余额', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'emptyopen';
  await seedReferences(db, suffix);
  const firstFixture = await writeFixture({
    suffix,
    itemCount: 2,
    openingQty: 5,
    openingSecondItem: true,
    openingSecondQty: 3,
    omitOpeningZero: true,
  });
  const secondFixture = await writeFixture({
    suffix,
    itemCount: 2,
    emptyOpening: true,
    exportBatch: `batch-${suffix}-b`,
  });
  try {
    await run(db, firstFixture, 'apply');
    const second = await run(db, secondFixture, 'apply', ['stock_opening']);
    const docs = await db('stock_docs')
      .where({ source_system: 'legacy' })
      .select<{ id: string; total_qty: string }[]>('id', 'total_qty');
    expect(docs).toHaveLength(1);
    expect(Number(docs[0]!.total_qty)).toBe(8);
    const lines = await db('stock_doc_lines').where({ doc_id: docs[0]!.id });
    expect(lines).toHaveLength(2);
    const opening = second.domains.find((domain) => domain.domain === 'stock_opening');
    expect(opening?.errorCount).toBe(1);
    expect(second.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'LEGACY_EMPTY_OPENING', field: 'rows' }),
    ]));
    const batches = await db('legacy_import_batches').where({ phase: 'failed' });
    expect(batches.length).toBe(1);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('空期初导出件显式放行：清空行与余额，单头归零', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'emptyallow';
  await seedReferences(db, suffix);
  const firstFixture = await writeFixture({
    suffix,
    itemCount: 2,
    openingQty: 5,
    openingSecondItem: true,
    openingSecondQty: 3,
    omitOpeningZero: true,
  });
  const secondFixture = await writeFixture({
    suffix,
    itemCount: 2,
    emptyOpening: true,
    exportBatch: `batch-${suffix}-b`,
  });
  try {
    await run(db, firstFixture, 'apply');
    const second = await run(db, secondFixture, 'apply', ['stock_opening'], '2026-12-15', true);
    const docs = await db('stock_docs')
      .where({ source_system: 'legacy' })
      .select<{ id: string; total_qty: string }[]>('id', 'total_qty');
    expect(docs).toHaveLength(1);
    expect(Number(docs[0]!.total_qty)).toBe(0);
    const lines = await db('stock_doc_lines').where({ doc_id: docs[0]!.id });
    expect(lines).toHaveLength(0);
    const balances = await db('stock_balances').select<{ qty: string }[]>('qty');
    expect(balances.every((row) => Number(row.qty) === 0)).toBe(true);
    const opening = second.domains.find((domain) => domain.domain === 'stock_opening');
    expect(opening?.errorCount).toBe(0);
    const completed = await db('legacy_import_batches').where({ phase: 'completed' });
    expect(completed.length).toBeGreaterThanOrEqual(1);
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('字典同名不同码：复用已有在用项，不重建、不换码', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'dictreuse';
  await seedReferences(db, suffix);
  // P0 的种子预录了贸易类型「内贸」，这一条要自己摆一条同名不同码的旧项；
  // 先清掉该类型的种子行，否则库里会有两条同名项，断言与复用的目标都变了。
  await db('biz_dict_entries').where({ dict_type: 'trade_type' }).delete();
  const now = new Date('2026-01-01T00:00:00.000Z');
  await db('biz_dict_entries').insert({
    id: `dict-${suffix}`,
    dict_type: 'trade_type',
    code: 'EXIST-TRADE',
    name: '内贸',
    is_default: false,
    sort: 0,
    status: 'active',
    created_by_id: ACTOR,
    created_at: now,
    updated_at: now,
  });
  const firstFixture = await writeFixture({ suffix, includeReferenceDomains: true });
  const secondFixture = await writeFixture({
    suffix,
    includeReferenceDomains: true,
    exportBatch: `batch-${suffix}-b`,
  });
  try {
    await run(db, firstFixture, 'apply', ['customer']);
    const customer = await db('customers').first<{ trade_type: string | null }>('trade_type');
    expect(customer?.trade_type).toBe('EXIST-TRADE');
    let entries = await db('biz_dict_entries').where({ dict_type: 'trade_type' });
    expect(entries).toHaveLength(1);
    expect((entries[0] as { code: string }).code).toBe('EXIST-TRADE');
    const mapping = await db('legacy_value_maps')
      .where({ map_type: 'biz_dict:trade_type', legacy_value: '内贸' })
      .first<{ new_value: string }>('new_value');
    expect(mapping?.new_value).toBe('EXIST-TRADE');

    await run(db, secondFixture, 'apply', ['customer']);
    entries = await db('biz_dict_entries').where({ dict_type: 'trade_type' });
    expect(entries).toHaveLength(1);
    const after = await db('customers').first<{ trade_type: string | null }>('trade_type');
    expect(after?.trade_type).toBe('EXIST-TRADE');
  } finally {
    await removeFixture(firstFixture);
    await removeFixture(secondFixture);
  }
}, TIMEOUT);

test('客户域阻塞时不留字典项与 legacy_value_maps', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'dictblock';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({
    suffix,
    duplicateCustomerCode: true,
    includeReferenceDomains: true,
  });
  // 测试库带着 seed_expense_types 的 11 项支出类型，字典表不是空的；只比导入前后的增量。
  const dictsBefore = Number(
    (await db('biz_dict_entries').count<{ count: string }>('* as count').first())?.count ?? 0,
  );
  const mapsBefore = Number(
    (await db('legacy_value_maps')
      .where('map_type', 'like', 'biz_dict:%')
      .count<{ count: string }>('* as count')
      .first())?.count ?? 0,
  );
  try {
    const report = await run(db, fixture, 'apply', ['customer']);
    const customers = await db('customers').count<{ count: string }>('* as count').first();
    expect(Number(customers?.count ?? 0)).toBe(0);
    const dicts = await db('biz_dict_entries').count<{ count: string }>('* as count').first();
    expect(Number(dicts?.count ?? 0), '失败导入不能新增字典项').toBe(dictsBefore);
    const maps = await db('legacy_value_maps')
      .where('map_type', 'like', 'biz_dict:%')
      .count<{ count: string }>('* as count')
      .first();
    expect(Number(maps?.count ?? 0), '失败导入不能新增 biz_dict 映射').toBe(mapsBefore);
    expect(report.domains[0]?.errorCount).toBe(1);
    const failed = await db('legacy_import_batches').where({ phase: 'failed' }).first('id');
    expect(failed).toBeDefined();
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);

test('导出件的 sha256 与行数不符时直接停，一条不写', async ({ connection }) => {
  const db = await connection.client<Knex>();
  const suffix = 'sha';
  await seedReferences(db, suffix);
  const fixture = await writeFixture({ suffix });
  try {
    const manifest = JSON.parse(await readFile(fixture.manifest, 'utf8')) as {
      domains: { file: string; sha256: string }[];
    };
    const target = manifest.domains[0]!;
    const itemPath = path.join(fixture.dir, target.file);
    await writeFile(itemPath, `${JSON.stringify([{ id: 1, code: 'X', name: 'X', unit: '件' }])}\n`, 'utf8');
    const before = await tableCounts(db, [...DATA_TABLES, ...ARCHIVE_TABLES]);
    await expect(run(db, fixture, 'dry-run')).rejects.toThrow(/sha256/u);
    await expectNoDataChanges(db, before, [...DATA_TABLES, ...ARCHIVE_TABLES]);
  } finally {
    await removeFixture(fixture);
  }
}, TIMEOUT);
