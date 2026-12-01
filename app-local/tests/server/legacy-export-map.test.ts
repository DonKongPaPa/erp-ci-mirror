// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { Knex } from 'knex';
import { expect, test } from 'vitest';

import {
  exportLegacyMaps,
  formatExportMapReport,
} from '../../server/legacy-export-map.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-068 验收第 10 条：四张迁移档案表导出成本机 CSV。
 * 只导固定列；原始业务值与批次目录不外泄。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

async function seed(db: Knex): Promise<void> {
  await db('legacy_code_mappings').insert([
    {
      id: 'map-item', domain: 'item', legacy_key: 'L1', new_code: 'I1',
      new_table: 'items', new_id: 'item-1', note: '客户甲',
    },
    {
      id: 'map-doc-po', domain: 'doc', legacy_key: 'purchase_order:PO-1', new_code: 'PO-1',
      new_table: 'purchase_orders', new_id: 'po-1', note: null,
    },
    {
      id: 'map-doc-in', domain: 'doc', legacy_key: 'stock_in:IN-1', new_code: 'IN-1',
      new_table: 'stock_docs', new_id: 'in-1', note: null,
    },
    {
      id: 'map-doc-out', domain: 'doc', legacy_key: 'stock_out:OUT-1', new_code: 'OUT-1',
      new_table: 'stock_docs', new_id: 'out-1', note: null,
    },
    {
      id: 'map-balance', domain: 'stock_balance', legacy_key: 'I1|WH1', new_code: null,
      new_table: 'stock_balances', new_id: 'item-1|wh-1', note: null,
    },
  ]);
  await db('legacy_value_maps').insert({
    id: 'value-currency', map_type: 'currency', legacy_value: 'RMB', new_value: 'CNY',
    note: '客户甲',
  });
  await db('legacy_import_batches').insert({
    id: 'batch-1', idem_key: 'idem-1', dir: '/secret/local/path', manifest_sha256: 'a'.repeat(64),
    phase: 'completed', checkpoint: JSON.stringify({ completed: ['L1'] }),
    counts: JSON.stringify({ readRows: 1, wouldCreate: 1 }), started_at: new Date('2026-12-01T00:00:00Z'),
    finished_at: new Date('2026-12-01T00:01:00Z'),
  });
  await db('legacy_import_issues').insert({
    id: 'issue-1', batch_id: 'batch-1', source_key: 'L2', field: 'unit',
    legacy_value: '客户甲', reason: 'LEGACY_VALUE_UNMAPPED', status: 'open',
  });
}

function textOf(bytes: Buffer): string {
  return bytes.toString('utf8').replace(/^\uFEFF/u, '');
}

test('导出四张表：固定列、无原始值、按域收窄对照表', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-export-map-'));
  try {
    const report = await exportLegacyMaps(db, { outDir: path.join(root, 'po'), domain: 'purchase_order' });
    expect(report.files.map((file) => file.name).sort()).toEqual([
      'legacy_code_mappings.csv',
      'legacy_import_batches.csv',
      'legacy_import_issues.csv',
      'legacy_value_maps.csv',
    ]);
    expect(report.files.find((file) => file.name === 'legacy_code_mappings.csv')?.rows).toBe(1);
    expect(report.files.find((file) => file.name === 'legacy_value_maps.csv')?.rows).toBe(1);
    expect(report.totalRows).toBe(4);

    for (const file of report.files) {
      const raw = await readFile(path.join(root, 'po', file.name));
      expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    }

    const mappings = textOf(await readFile(path.join(root, 'po', 'legacy_code_mappings.csv')));
    expect(mappings).toContain('domain,legacy_key,new_code,new_table,new_id');
    expect(mappings).toContain('doc,purchase_order:PO-1,PO-1,purchase_orders,po-1');
    expect(mappings).not.toContain('map-item');
    expect(mappings).not.toContain('stock_in:IN-1');
    expect(mappings).not.toContain('客户甲');

    const values = textOf(await readFile(path.join(root, 'po', 'legacy_value_maps.csv')));
    expect(values).toContain('currency,RMB,CNY');
    expect(values).not.toContain('客户甲');

    const batches = textOf(await readFile(path.join(root, 'po', 'legacy_import_batches.csv')));
    expect(batches).toContain('idem-1');
    expect(batches).toContain('"{""readRows"":1');
    expect(batches).not.toContain('/secret/local/path');

    const issues = textOf(await readFile(path.join(root, 'po', 'legacy_import_issues.csv')));
    expect(issues).toContain('source_key,field,reason,status');
    expect(issues).toContain('L2,unit,LEGACY_VALUE_UNMAPPED,open');
    expect(issues).not.toContain('客户甲');

    expect(formatExportMapReport(report)).toContain('domain=purchase_order');
    expect(formatExportMapReport(report)).not.toContain('客户甲');
    expect(formatExportMapReport(report)).not.toContain('/secret/local/path');

    const item = await exportLegacyMaps(db, { outDir: path.join(root, 'item'), domain: 'item' });
    expect(item.files.find((file) => file.name === 'legacy_code_mappings.csv')?.rows).toBe(1);
    const itemMappings = textOf(await readFile(path.join(root, 'item', 'legacy_code_mappings.csv')));
    expect(itemMappings.split('\n')[0]).toBe('domain,legacy_key,new_code,new_table,new_id');
    expect(itemMappings).toContain('item,L1,I1,items,item-1');
    expect(itemMappings).not.toContain('purchase_order:PO-1');
    // item 映射行带 note=客户甲；note 列若被导出，这里会命中。
    expect(itemMappings).not.toContain('客户甲');
    expect(itemMappings).not.toContain('note');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('--domain 分支：stock_opening / stock_in / stock_out', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await seed(db);
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-export-map-domain-'));
  try {
    const opening = await exportLegacyMaps(db, { outDir: path.join(root, 'opening'), domain: 'stock_opening' });
    expect(opening.files.find((file) => file.name === 'legacy_code_mappings.csv')?.rows).toBe(1);
    const openingText = textOf(await readFile(path.join(root, 'opening', 'legacy_code_mappings.csv')));
    expect(openingText).toContain('stock_balance,I1|WH1,,stock_balances,item-1|wh-1');
    expect(openingText).not.toContain('doc,');
    expect(openingText).not.toContain('item,L1');

    const stockIn = await exportLegacyMaps(db, { outDir: path.join(root, 'in'), domain: 'stock_in' });
    expect(stockIn.files.find((file) => file.name === 'legacy_code_mappings.csv')?.rows).toBe(1);
    const stockInText = textOf(await readFile(path.join(root, 'in', 'legacy_code_mappings.csv')));
    expect(stockInText).toContain('doc,stock_in:IN-1,IN-1,stock_docs,in-1');
    expect(stockInText).not.toContain('purchase_order:PO-1');
    expect(stockInText).not.toContain('stock_out:OUT-1');

    const stockOut = await exportLegacyMaps(db, { outDir: path.join(root, 'out'), domain: 'stock_out' });
    expect(stockOut.files.find((file) => file.name === 'legacy_code_mappings.csv')?.rows).toBe(1);
    const stockOutText = textOf(await readFile(path.join(root, 'out', 'legacy_code_mappings.csv')));
    expect(stockOutText).toContain('doc,stock_out:OUT-1,OUT-1,stock_docs,out-1');
    expect(stockOutText).not.toContain('purchase_order:PO-1');
    expect(stockOutText).not.toContain('stock_in:IN-1');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('CSV 转义：逗号、引号与换行按 RFC 4180', async ({ connection }) => {
  const db = await connection.client<Knex>();
  await db('legacy_value_maps').insert({
    id: 'value-tricky', map_type: 'currency', legacy_value: 'A,"B"\nC', new_value: 'X,Y',
    note: null,
  });
  await db('legacy_value_maps').insert({
    id: 'value-formula', map_type: 'currency', legacy_value: '=1+1', new_value: '@SUM(A1)',
    note: null,
  });
  await db('legacy_value_maps').insert({
    id: 'value-formula-2', map_type: 'currency', legacy_value: '+1', new_value: '-1',
    note: null,
  });
  const root = await mkdtemp(path.join(os.tmpdir(), 'r068-export-map-csv-'));
  try {
    await exportLegacyMaps(db, { outDir: root });
    const text = textOf(await readFile(path.join(root, 'legacy_value_maps.csv')));
    expect(text).toContain('"A,""B""\nC","X,Y"');
    expect(text).toContain("'=1+1,'@SUM(A1)");
    expect(text).toContain("'+1,'-1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
