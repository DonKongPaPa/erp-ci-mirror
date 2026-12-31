import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

/**
 * R-075：已执行过的种子的内容散列。
 *
 * 框架只在全新安装时重放种子；执行过之后改源文件，它只警告校验和不匹配，不会重跑。
 * 所以这里逐字钉住文件内容：想加角色或权限集就写新种子，并把新文件也加进这张表。
 */
const EXECUTED_SEED_HASHES: Readonly<Record<string, string>> = {
  '202611240001_seed_business_permission_sets.ts':
    '8b24c0abbe25c747f43fb35eae4f4fd3f2d07f0fc41626935322963dac418e0d',
  '202611280001_seed_business_permission_sets_catchup.ts':
    '915cd1f645c8dacd2d2a3c427b72cc259f49868856dd42044f373e8536c87e43',
  '202611280003_seed_order_review_grants.ts':
    '63aa0da7404fd9a724142198eec68772ef524feed7d2d8b3ab426299624bc4fc',
  '202611280004_seed_finance_page_grants.ts':
    'dc602bb042b79ef1795f6dd4f5c3958b62ed6c25e5744b0c50be57f7abf2cc6a',
  '202611280006_seed_doc_print_grants.ts':
    '772a744596e1a05ce1121e958aa82f55f3c4d713f36e8e0d004737fb1e9e1304',
  '202611280007_seed_purchase_request_grants.ts':
    'e2dece0caef2aa018bbb6a99639e0116b2ef5447e31f523dbdf63385bc3d3f34',
  // R-022 复刻波 1：报价授权新种子，随本片入库后同样不可改。
  '202611280009_seed_quotation_grants.ts':
    'cceff5aba936d20bd9d6876ce417de8dea25538ad041ee3ce711140c998de0b3',
  '202611280010_seed_stocktaking_transfer_grants.ts':
    '4e6cca552126636f55e0081ed53df61ca205c787ee0b907727dbeab0ac0edcea',
  // R-021 波 2：请购单页面授权的新种子，随本片入库后同样不可改。
  '202611280012_seed_purchase_request_page_grants.ts':
    '987f44f94373a843987803963b5bde7c6369bf3907197eabda1c30bdb20458b4',
  // R-020 波 2：盘点单与调拨单页面授权的新种子，随本片入库后同样不可改。
  '202611280013_seed_stocktaking_transfer_page_grants.ts':
    'db44d78af12c1cb62b86dea10c1131024b22d0f64db5858cc25bc193908eef4f',
  // R-064 页面片：页面授权新种子，随本片入库后同样不可改。
  '202611280015_seed_order_review_page_grants.ts':
    'ab582d4d561158f9db12c3e9891bfb72457be508167fdcc638a8d54605d530b2',
  // R-022 波 2：报价单页面授权的新种子，排在 015 之后；随本片入库后同样不可改。
  '202611280016_seed_quotation_page_grants.ts':
    'decc8433ac042d6fad58dae1bfeb3b769cf5c1990234d60f0b2451b0bf923d0a',
  '202611280017_seed_finance_request_grants.ts':
    'b2536823bd829c4f22637cd26c6dc22bfa7565a9e2d67b98e19e8e56e3fcac90',
  // R-066 页面片：请款 / 报销页面授权的新种子，随本片入库后同样不可改。
  '202611280018_seed_finance_request_page_grants.ts':
    'dd8f6ce2725876095f2fbc91ab5437df57b47a42c294556ec9a25a5ca5fd3722',
  // R-065 复刻波 2：对账、核销、收入与开票授权的新种子，排在 018 之后。
  '202611280019_seed_finance_reconciliation_grants.ts':
    'daa6b040e65254bf0217c9241921a25f733cbfb658d55a3356691f19ae7493d5',
  // R-020 波 2 加片二：退货授权的新种子，随本片入库后同样不可改。
  '202611280020_seed_returns_grants.ts':
    '2d067329e2f47fae4828c9968d30070eedaed099ed446048b1066d3e00e8975b',
  // R-070 IQC：来料检验授权的新种子，随本片入库后同样不可改。
  '202611280021_seed_iqc_grants.ts':
    '134b9e56c9bd5635848378c7b5b9ab3ca4f6eabc51f639ef4b5921bb2dd0e765',
  // R-019 波 2：BOM 授权新种子，排在 018 之后；随本片入库后同样不可改。
  '202611280022_seed_bom_grants.ts':
    'e0f6e4a0364b7da8365bc96c68c549b54465d095ce78f00ff3bde4cd7dd6a958',
  // R-079：操作记录授权新种子，排在 022 之后、026 之前；随本片入库后同样不可改。
  '202611280024_seed_operation_log_grants.ts':
    'd47d6a47a7b9453602af3458da4da56c86eb3848388acda92c18e02708eb5084',
  // R-019 波 2 页面片：BOM 页面授权新种子，排在 022 之后；随本片入库后同样不可改。
  '202611280026_seed_bom_page_grants.ts':
    '8a9e740bef680e3862fd5e386fb8ff62619dddb39ce0317dc0543a3ae281b2f6',
  // R-020 波 2 加片二页面片：退货页面授权的新种子，随本片入库后同样不可改。
  '202611280027_seed_returns_page_grants.ts':
    'c7b383ff26023191e560c17459240b62e9564dd5c8acf6ecbb7d6d7a88658089',
  // R-065 第二片页面片：四张财务页面授权的新种子，排在 019 之后。
  '202611280028_seed_finance_reconciliation_page_grants.ts':
    'efe012649faa2d9bcbf384e87f711e6c9fda49fe8f5f94f227b5f487890e3574',
  // R-023 W3-1：MES 授权新种子，排在 026 之后；随本片入库后同样不可改。
  '202611280031_seed_mes_grants.ts':
    '97ecba31f9d7ef84c9cc436e3dafac3e7fcd6ea8a8186667dd4b0013d9a47ea6',
  // R-023 W3-1：报工规则默认值的新种子，排在 031 之后；随本片入库后同样不可改。
  '202611280032_seed_mes_report_rules.ts':
    '5da334a46704c075062aa282afb2cbfffc80ce94f7de4bc58569a8b985a7c9be',
  // R-019 波 3 加片二：缺料授权新种子，排在 032 之后；随本片入库后同样不可改。
  '202611280033_seed_material_shortage_grants.ts':
    'f220376d3e257b0dbae81d0b58e72c70dbef02fa0849623a8cd4f7e87dc4cf8e',
  // R-023 W3-3/4：工单与报工授权的新种子，排在 032 之后；随本片入库后同样不可改。
  '202611280034_seed_work_order_grants.ts':
    '9ce203100be5382ba8408170c4d6ad9f8401c3c9b2616f256d1a7b6f5de6aebb',
  // R-094 第一片：整单委外授权的新种子，排在 032 之后；随本片入库后同样不可改。
  '202611280035_seed_outsourcing_grants.ts':
    '96505d29ccfc486587ed22ea1de826cffd54da345c0af3fac93a108f06ae4d06',
  // R-092 第一片：单台码授权的新种子，排在 035 之后；随本片入库后同样不可改。
  '202611280036_seed_product_unit_grants.ts':
    '3a27b2b34ba35344a05403d3f87288741010222b95264eeb4d86ccb21a68995b',
  // R-020 复刻波 3：领料、退料与可入库窄读授权的新种子，排在 034 之后。
  '202611280037_seed_work_order_material_grants.ts':
    '165a0e51f585587d67d75f83b62bfe0beeb1e65368d0b3561011717a2da0ff83',
  // R-070 复刻波 3 加片二：FQC 可入库窄读与车间只读的新种子，排在 037 之后。
  '202611280038_seed_ipqc_fqc_grants.ts':
    '9e5ff31bcb5e751ee9298221c8a6e1f8c1cd5004de066e3625d8e55d12f38d2b',
  // R-067 第一片：工艺文件授权的新种子，排在在途的 038 之后；随本片入库后同样不可改。
  '202611280039_seed_process_document_grants.ts':
    '6071075b078b2d03c8cb0b51a91a598fe88a7bfd3a0b74ce48fdafdc4c78bf2d',
  // R-091 第一片：生产看板只读授权的新种子，排在 039 之后；随本片入库后同样不可改。
  '202611280040_seed_production_dashboard_grants.ts':
    'b2c383069af6aab2ee6a69b36f5634a54a20a2cb563fda699703840312a85d86',
  // R-080 一期第二片：更正申请授权的新种子，排在 040 之后；随本片入库后同样不可改。
  '202611280042_seed_document_correction_grants.ts':
    '9e3836fec1f6eb7ee1df84ed469620d50006285569b179cc5ce6be4894b188e2',
  // R-077 P-3：给 planning 补采购订单台账窄读与盘点只读的新种子，排在 040 之后。
  '202611280041_seed_planning_gap_grants.ts':
    'eb869feb5b70fcb2bc95249999a0570ed0b2f1eb8661c813c2a1050067699cb3',
  // 本片：只给仓管与车间补 items.view 的新种子，排在 040 之后；随本片入库后不可改。
  '202611280043_seed_item_view_for_warehouse_production_grants.ts':
    '998cacdc9b2f89a697c19bf2e49249ddd7598c027295ae93d5a6b209b03278ef',
  // R-077 P-4：给 planning 补 salesOrders.view 的新种子，排在 043 之后；随本片入库后不可改。
  '202611280044_seed_planning_review_grants.ts':
    '0ec969c13e5490963ec6fbb51492c511ebc03814b840159650bee7334647ce78',
  // 本片：收 staff 发起范围并给 purchase 补缺料 convert 的新种子，排在 044 之后；随本片入库后不可改。
  '202611300001_seed_initiator_scope_revocation.ts':
    'ef418a96cdb3b2cab10eb6230dda1e65f6be4a375c66aedac71b4aa8cd8b9fcb',
  // R-096 第三片：客户页页面授权的新种子，排在 030001 之后；随本片入库后不可改。
  '202611300002_seed_customers_page_grants.ts':
    '5b85e1a98e640f0c34f41850974e62dde2b89d87dc9ba0564d252042f1252363',
  // R-096 第四片：供应商页页面授权的新种子，排在 030002 之后；随本片入库后不可改。
  '202611300003_seed_suppliers_page_grants.ts':
    '80f132d435269cb3c9d05cd68d802d09bf6a308281ff143198ab3a82864a674b',
  // R-096 第五片之二：撤销旧往来单位页授权的新种子，排在 030003 之后；随本片入库后不可改。
  '202611300004_seed_partners_page_revocation.ts':
    '358cf8fc5e570fb5c1b411e5c4c99a241c5e4c7a62eefcbbd645c5ab80961a2b',
  // R-096 复刻补齐（第二批）：销售补客户详情开票 / 收款窄读的新种子，排在 202611300011 之后；随本片入库后不可改。
  '202612010001_seed_customer_finance_ledger_grant.ts':
    'a0ad0e82a968877488ddf8e0471f69421517aa656d2ade8f2a0bb81e6399675e',
  // R-022 复刻补齐第 7 条：销售补报价参数与公式授权的新种子，排在 202612010020 之后；随本片入库后不可改。
  '202612010021_seed_quotation_config_grants.ts':
    'a9c31413c15727099fbe2b6009e1762b4460ac741891953e0204827efb93e956',
  // R-023 复刻补齐（第三批）：内部生产完成授权的新种子，排在 202612010021 之后；随本片入库后不可改。
  '202612010022_seed_internal_production_complete_grant.ts':
    '1b3f8015770e06f9af220bb523ccd9376ea3dcf566ca8f273fe600082105367e',
  // 2026-12-13：仓管选往来单位补 suppliers.options / customers.options 窄读的新种子，排在 202612130001 之后；随本片入库后不可改。
  '202612130002_seed_partner_options_grants.ts':
    'c1d0b96cd5f12e7aa83e06b80be9e309e202f7a8b61876f326d02602fc6dd178',
  // R019-07：标签模板读授权的新种子，排在 202612130002 之后；随本片入库后不可改。
  '202612130003_seed_label_template_grants.ts':
    '5719e32728203cefe449673486b50c24b9fc429627decf7cfa55a2b45f0de302',
  // 2026-12-20 流程体验官 A2-F04 / A2-F01：给 planning 补 bizDict.view 与缺料页 access 的新种子，排在 202612130003 之后；随本片入库后不可改。
  '202612200001_seed_planning_bizdict_shortage_grants.ts':
    '97cb5a59cfda4159ebb2f0b389386e78f66c0f97f5526cb8dab6d3cf04c6292f',
  // 2026-12-21 体验官小修片 B：给 craft 补 boms.create 与 items 页 access 的新种子，排在 202612200001 之后；随本片入库后不可改。
  '202612210001_seed_craft_bom_create_items_page_grants.ts':
    'c82eb02b50a181109876c512d4f810bef4f19badd73b0ba93fdcd873f49aaf63',
  // 2026-12-22 待确认页 R133-02：给 craft 补只能新建物料的 items.create 的新种子，排在 202612210001 之后；随本片入库后不可改。
  '202612220001_seed_craft_items_create_grant.ts':
    '005ad5d052cb6984f80ac41abf83468c91ddda4bbaee48f63f61d60548a94fdd',
  // R-133：只给销售补 quotations.viewCost 的新种子，排在 202612210001 之后；随本片入库后不可改。
  '202612220002_seed_quotation_view_cost_grants.ts':
    '0f0dcbdc3e3499b785905f0752d636724b2016f2f2f3ab077039fe5fee7f7844',
  // R-132：给销售补两个客户单据打印动作的新种子，排在 202612210001 之后；随本片入库后不可改。
  '202612220003_seed_doc_print_customer_grants.ts':
    'ec7a0a861a6476a869f7835a95b2314be7fd4f2d3fe32c51455d60ee5e4d2e37',
  // R-022 R022-02：只给 planning 补 inventory.balanceView（按物料汇总的现存量只读）的新种子，排在 202612220003 之后；随本片入库后不可改。
  '202612230001_seed_planning_stock_balance_view_grants.ts':
    'cc2248f4b55426d18d5a8b06ccf1f3e15e76086442baf2ca0dbebad07f662f84',
  // R-003：给两个质量角色补来源单据窄读动作的新种子，排在 202612230001 之后；随本片入库后不可改。
  '202612230002_seed_quality_source_view_grants.ts':
    'e03dcff3e816e3d845911b72cc3e546b50cc63ce0e895d1ac4542d0b4e50d263',
  // R-099 设计更正：只给仓管补一步完工检验并入库窄动作的新种子，排在 202612230002 之后；随本片入库后不可改。
  '202612230004_seed_warehouse_fqc_and_receive_grants.ts':
    'c5dab9a2c46947fb86c3160cae232a365ee891c42907bc291646cac2b41227e3',
  // R-001 S1：群客户对应表、变更记录与微信接入设置页的授权新种子，排在 202612230004 之后；随本片入库后不可改。
  '202612230005_seed_wechat_group_grants.ts':
    'e6bd9582f4a80dbee9a33597aeabd6c678d80e5ab9f34c587026ee0ba17bb783',
  // R-155 S3：领料走通补仓管 view 与 production/planning 的仓库读、BOM 展开授权，排在 202612230005 之后；随本片入库后不可改。
  '202612310001_seed_production_issue_grants.ts':
    '604aee737caf6bda9f24743c1915ff740a287a268af871a90216d6367690f42a',
};

const RULE =
  '种子执行过就不可改；新增角色或权限集写新的种子文件；改既有角色的授权走升级命令（`cli/authz/upgrade-*.ts`）；确需改已执行的种子，在同一次合并里更新这里的散列并写明为什么';

const SEEDS_DIR = fileURLToPath(
  new URL('../../database/main/seeds/', import.meta.url),
);

const sha256 = (content: Buffer | string): string =>
  createHash('sha256').update(content).digest('hex');

/**
 * 纯函数：对给定目录里钉住的种子逐个核对内容散列。临时目录里的假文件用来证明
 * 「散列对不上会红」，不需要真改仓库里的种子。
 */
function assertExecutedSeedHashes(
  directory: string,
  expected: Readonly<Record<string, string>> = EXECUTED_SEED_HASHES,
): void {
  for (const [name, pinned] of Object.entries(expected)) {
    let content: Buffer;
    try {
      content = readFileSync(path.join(directory, name));
    } catch {
      throw new Error(`${RULE}\n已执行的种子文件不见了：${name}`);
    }
    const actual = sha256(content);
    if (actual !== pinned) {
      throw new Error(
        `${RULE}\n${name} 的内容散列变了：期望 ${pinned}，实际 ${actual}`,
      );
    }
  }
}

test('R-075: the executed seed files still match their pinned hashes', () => {
  expect(() => assertExecutedSeedHashes(SEEDS_DIR)).not.toThrow();
});

test('R-075: a changed seed file is rejected with the immutability rule', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'hs-r075-seeds-'));
  try {
    const name = '202611240001_seed_business_permission_sets.ts';
    writeFileSync(path.join(directory, name), 'changed seed content\n');
    expect(() =>
      assertExecutedSeedHashes(directory, { [name]: '0'.repeat(64) }),
    ).toThrow(RULE);
    expect(() =>
      assertExecutedSeedHashes(directory, { [name]: '0'.repeat(64) }),
    ).toThrow(name);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('R-075: a missing executed seed file is rejected with the immutability rule', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'hs-r075-seeds-'));
  try {
    const name = '202611280001_seed_business_permission_sets_catchup.ts';
    expect(() =>
      assertExecutedSeedHashes(directory, { [name]: '0'.repeat(64) }),
    ).toThrow(RULE);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
