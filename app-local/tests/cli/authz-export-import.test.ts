// @vitest-environment node
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { bindAppCommand, runAppCommand } from '@nocobase/app-testing/cli';
import { expect, test, vi } from 'vitest';

import AuthzExport from '../../cli/authz/export.js';
import AuthzImport from '../../cli/authz/import.js';
import AuthzUpgradeR002 from '../../cli/authz/upgrade-r002.js';
import AuthzUpgradeR014 from '../../cli/authz/upgrade-r014.js';
import AuthzUpgradeR014Page from '../../cli/authz/upgrade-r014-page.js';
import AuthzUpgradeR019Page from '../../cli/authz/upgrade-r019-page.js';
import AuthzUpgradeR019Bom from '../../cli/authz/upgrade-r019-bom.js';
import AuthzUpgradeR019BomPages from '../../cli/authz/upgrade-r019-bom-pages.js';
import AuthzUpgradeR019CraftBomCreateItemsPage from '../../cli/authz/upgrade-r019-craft-bom-create-items-page.js';
import AuthzUpgradeR019CraftItemsCreate from '../../cli/authz/upgrade-r019-craft-items-create.js';
import AuthzUpgradeR019Price from '../../cli/authz/upgrade-r019-price.js';
import AuthzUpgradeR019Shortage from '../../cli/authz/upgrade-r019-shortage.js';
import AuthzUpgradeR020 from '../../cli/authz/upgrade-r020.js';
import AuthzUpgradeR020Receive from '../../cli/authz/upgrade-r020-receive.js';
import AuthzUpgradeR020Stocktake from '../../cli/authz/upgrade-r020-stocktake.js';
import AuthzUpgradeR020Returns from '../../cli/authz/upgrade-r020-returns.js';
import AuthzUpgradeR020ReturnsPages from '../../cli/authz/upgrade-r020-returns-pages.js';
import AuthzUpgradeR020Page from '../../cli/authz/upgrade-r020-page.js';
import AuthzUpgradeR021 from '../../cli/authz/upgrade-r021.js';
import AuthzUpgradeR021Price from '../../cli/authz/upgrade-r021-price.js';
import AuthzUpgradeR021Page from '../../cli/authz/upgrade-r021-page.js';
import AuthzUpgradeR021PurchaseRequest from '../../cli/authz/upgrade-r021-purchase-request.js';
import AuthzUpgradeR022Quotation from '../../cli/authz/upgrade-r022-quotation.js';
import AuthzUpgradeR025 from '../../cli/authz/upgrade-r025.js';
import AuthzUpgradeR076 from '../../cli/authz/upgrade-r076.js';
import AuthzUpgradeR132 from '../../cli/authz/upgrade-r132.js';
import AuthzUpgradeR078Reports from '../../cli/authz/upgrade-r078-reports.js';
import AuthzUpgradeR078Pages from '../../cli/authz/upgrade-r078-pages.js';
import AuthzUpgradeR026 from '../../cli/authz/upgrade-r026.js';
import AuthzUpgradeR065 from '../../cli/authz/upgrade-r065.js';
import AuthzUpgradeR065Pages from '../../cli/authz/upgrade-r065-pages.js';
import AuthzUpgradeR066 from '../../cli/authz/upgrade-r066.js';
import AuthzUpgradeR070Iqc from '../../cli/authz/upgrade-r070-iqc.js';
import AuthzUpgradeR070IqcPages from '../../cli/authz/upgrade-r070-iqc-pages.js';
import AuthzUpgradeR071InspectionResultsPages from '../../cli/authz/upgrade-r071-inspection-results-pages.js';
import AuthzUpgradeR023Mes from '../../cli/authz/upgrade-r023-mes.js';
import AuthzUpgradeR023WorkOrders from '../../cli/authz/upgrade-r023-work-orders.js';
import AuthzUpgradeR092ProductUnits from '../../cli/authz/upgrade-r092-product-units.js';
import AuthzUpgradeR020WorkOrderMaterials from '../../cli/authz/upgrade-r020-work-order-materials.js';
import AuthzUpgradeR070IpqcFqc from '../../cli/authz/upgrade-r070-ipqc-fqc.js';
import AuthzUpgradeR091Dashboard from '../../cli/authz/upgrade-r091-dashboard.js';
import AuthzUpgradeR077PlanningBizDictShortage from '../../cli/authz/upgrade-r077-planning-bizdict-shortage.js';
import AuthzUpgradeR077PlanningGap from '../../cli/authz/upgrade-r077-planning-gap.js';
import AuthzUpgradeR077PlanningReview from '../../cli/authz/upgrade-r077-planning-review.js';
import AuthzUpgradeR077ItemView from '../../cli/authz/upgrade-r077-item-view.js';
import AuthzUpgradeR064 from '../../cli/authz/upgrade-r064.js';
import AuthzUpgradeR072 from '../../cli/authz/upgrade-r072.js';
import AuthzUpgradeR079OperationLog from '../../cli/authz/upgrade-r079-operation-log.js';
import AuthzUpgradeR017InitiatorScope from '../../cli/authz/upgrade-r017-initiator-scope.js';
import AuthzUpgradeR028AfterSales from '../../cli/authz/upgrade-r028-after-sales.js';
import AuthzUpgradeR096CustomerPage from '../../cli/authz/upgrade-r096-customer-page.js';
import AuthzUpgradeR096SupplierPage from '../../cli/authz/upgrade-r096-supplier-page.js';
import AuthzUpgradeR133QuotationViewCost from '../../cli/authz/upgrade-r133-quotation-view-cost.js';
import AuthzUpgradeR134StockBalanceView from '../../cli/authz/upgrade-r134-stock-balance-view.js';
import AuthzUpgradeR135QualitySourceView from '../../cli/authz/upgrade-r135-quality-source-view.js';
import AuthzUpgradeR136WarehouseFqcAndReceive from '../../cli/authz/upgrade-r136-warehouse-fqc-and-receive.js';
import AuthzUpgradeR137WechatGroups from '../../cli/authz/upgrade-r137-wechat-groups.js';
import cliPlugins from '../../cli/plugins.js';
import {
  appRoot,
  authorization,
  configuredAccess,
  createUser,
  effectivePermissionSets,
  minimalDocument,
  openEnvironment,
  runCommand,
  snapshot,
  temporaryDirectory,
  TEST_TIMEOUT,
} from '../helpers/authz-transfer.js';

test('R-013: the authz commands are registered under their own topic', () => {
  const plugin = cliPlugins.plugins.find((entry) => entry.topic === 'authz');
  expect(plugin).toBeDefined();
  expect(Object.keys(plugin!.commands).sort()).toEqual([
    'export',
    'import',
    'upgrade-r002',
    'upgrade-r003',
    // 2026-11-30 界面审计：质量员派单规则窄读。
    'upgrade-r003-quality-inspector-routing-rules',
    'upgrade-r003-quality-manager-routing-rules',
    'upgrade-r014',
    'upgrade-r014-page',
    // R-071 条目 10 / R-015：给已有环境的采购补供应商报价四动作与页面授权。
    'upgrade-r015-supplier-quotation',
    'upgrade-r017-assign',
    // R017-07：给 dept_manager 补请购写动作（仅本人）与请购单页面授权。
    'upgrade-r017-dept-manager-requests',
    // R017-07 后续：部门主管详情只读、采购写动作、三个角色物料下拉只读。
    'upgrade-r017-followup-grants',
    // 发起范围收窄：只撤 staff 的请购写、缺料转请购与请购单页面授权。
    'upgrade-r017-initiator-scope',
    // R017-07 撤回：撤 staff 的物料只读并记撤销账本。
    'upgrade-r017-revoke-staff-item-view',
    'upgrade-r019-bom',
    'upgrade-r019-bom-pages',
    'upgrade-r019-craft-bom-create-items-page',
    'upgrade-r019-craft-items-create',
    'upgrade-r019-page',
    'upgrade-r019-price',
    'upgrade-r019-shortage',
    'upgrade-r020',
    'upgrade-r020-finance-sales-returns-page-revocation',
    'upgrade-r020-page',
    'upgrade-r020-receive',
    'upgrade-r020-returns',
    'upgrade-r020-returns-pages',
    'upgrade-r020-stocktake',
    // R-020 复刻波 3：给五个现成角色补领料、退料与可入库窄读动作。
    'upgrade-r020-work-order-materials',
    'upgrade-r021',
    'upgrade-r021-page',
    'upgrade-r021-price',
    'upgrade-r021-purchase-from-sales',
    'upgrade-r021-purchase-request',
    'upgrade-r022-quotation',
    // R-023 复刻补齐第三批：给能下达内部生产单的两个角色补 complete。
    'upgrade-r023-internal-complete',
    'upgrade-r023-mes',
    // R-023 W3-3/4：给六个现成角色补工单与报工动作，可单独跑、可重跑。
    'upgrade-r023-work-orders',
    'upgrade-r025',
    'upgrade-r026',
    'upgrade-r028-after-sales',
    'upgrade-r064',
    'upgrade-r065',
    'upgrade-r065-pages',
    'upgrade-r065-reconcile',
    'upgrade-r066',
    'upgrade-r067-process-doc-changes-item-view',
    'upgrade-r067-process-docs',
    'upgrade-r070-ipqc-fqc',
    'upgrade-r070-iqc',
    'upgrade-r070-iqc-pages',
    // R-071 检验侧条目 6：检验结果页的页面授权，给质量员、质量主管与采购。
    'upgrade-r071-inspection-results-pages',
    'upgrade-r072',
    'upgrade-r076',
    // R-077 P-3：给 planning 补采购台账窄读与盘点只读。
    'upgrade-r077-item-view',
    // 2026-12-20 流程体验官 A2-F04 / A2-F01：给 planning 补 bizDict.view 与缺料页 access。
    'upgrade-r077-planning-bizdict-shortage',
    'upgrade-r077-planning-gap',
    // R-077 P-4：给 planning 补销售订单 view（打开详情与评审页签）。
    'upgrade-r077-planning-review',
    'upgrade-r078-pages',
    'upgrade-r078-reports',
    'upgrade-r079-operation-log',
    // R-080 一期第二片：给业务角色补更正申请动作，可单独跑、可重跑。
    'upgrade-r080-correction',
    // 命令列表按名字排序输出；这三条是波 3 的片带进来的，期望清单也按名字排。
    'upgrade-r091-dashboard',
    // R-092：给计划、仓管、车间补单台码动作，可单独跑、可重跑。
    'upgrade-r092-product-units',
    'upgrade-r094-outsourcing',
    'upgrade-r096',
    // R-096 第三片：只给销售补客户页页面授权；已执行的 upgrade-r096 不改。
    'upgrade-r096-customer-page',
    'upgrade-r096-partners-page-revocation',
    // R-096 第四片：只给采购补供应商页页面授权。
    'upgrade-r096-supplier-page',
    // R-132：给已有环境的销售补报价单与销售订单的客户打印动作。
    'upgrade-r132',
    // R-133：给销售（唯一持有 quotations.view 的演示角色）补 quotations.viewCost。
    'upgrade-r133-quotation-view-cost',
    // R-022 R022-02：给已有环境的计划补 inventory.balanceView（按物料汇总的现存量只读）。
    'upgrade-r134-stock-balance-view',
    // R-003：给两个质量角色补三个来源单据窄读动作。
    'upgrade-r135-quality-source-view',
    // R-099 设计更正：只给仓管补一步完工检验并入库的窄动作 workOrders.fqcAndReceive。
    'upgrade-r136-warehouse-fqc-and-receive',
    // R-001 S1：给质量主管 / 质量员 / root 补群客户对应表、变更记录与微信接入设置页的授权。
    'upgrade-r137-wechat-groups',
  ]);
  expect(plugin!.commands.export).toBe(AuthzExport);
  expect(plugin!.commands.import).toBe(AuthzImport);
  // R-002 的升级步骤：合并之后在已有环境里跑一次，只补两个质量角色的确认记录范围。
  expect(plugin!.commands['upgrade-r002']).toBe(AuthzUpgradeR002);
  expect(AuthzUpgradeR002.description).toContain('fqcScreeningReviews');
  // R-026 的升级步骤：合并之后在已有环境里跑一次，补三个角色的反馈单页与两个新动作。
  expect(plugin!.commands['upgrade-r026']).toBe(AuthzUpgradeR026);
  expect(AuthzUpgradeR026.description).toContain('feedback page');
  // R-025 的升级步骤：给已有环境的 staff 补班次只读授权，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r025']).toBe(AuthzUpgradeR025);
  expect(AuthzUpgradeR025.description).toContain('shifts.view');
  // R-076 的升级步骤：给三个角色补打印授权，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r076']).toBe(AuthzUpgradeR076);
  expect(plugin!.commands['upgrade-r132']).toBe(AuthzUpgradeR132);
  expect(AuthzUpgradeR132.description).toContain('docPrintQuotation');
  expect(AuthzUpgradeR132.description).toContain('docPrintSalesOrder');
  expect(plugin!.commands['upgrade-r078-reports']).toBe(AuthzUpgradeR078Reports);
  // R-078 页面片：给五个岗位补报表中心页面授权，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r078-pages']).toBe(AuthzUpgradeR078Pages);
  expect(AuthzUpgradeR078Pages.description).toContain('reports');
  expect(plugin!.commands['upgrade-r079-operation-log']).toBe(AuthzUpgradeR079OperationLog);
  expect(AuthzUpgradeR079OperationLog.description).toContain('operationLogs.query');
  // R-091 的升级步骤：给七个岗位补看板只读动作，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r091-dashboard']).toBe(AuthzUpgradeR091Dashboard);
  expect(AuthzUpgradeR091Dashboard.description).toContain('productionDashboards.view');
  // 本片的升级步骤：只给仓管与车间补 items.view，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r077-item-view']).toBe(AuthzUpgradeR077ItemView);
  expect(AuthzUpgradeR077ItemView.description).toContain('items.view');
  expect(AuthzUpgradeR077ItemView.description).toContain('viewPurchasePrice');
  // R-077 P-4 的升级步骤：只给 planning 补 salesOrders.view，明确不给价格与改单。
  expect(plugin!.commands['upgrade-r077-planning-review']).toBe(AuthzUpgradeR077PlanningReview);
  expect(AuthzUpgradeR077PlanningReview.description).toContain('salesOrders.view');
  expect(AuthzUpgradeR077PlanningReview.description).toContain('viewPrice');
  // 2026-12-20 流程体验官 A2-F04 / A2-F01：只给 planning 补 bizDict.view 与缺料页 access。
  expect(plugin!.commands['upgrade-r077-planning-bizdict-shortage']).toBe(
    AuthzUpgradeR077PlanningBizDictShortage,
  );
  expect(AuthzUpgradeR077PlanningBizDictShortage.description).toContain('bizDict.view');
  expect(AuthzUpgradeR077PlanningBizDictShortage.description).toContain('materialShortages');
  expect(AuthzUpgradeR076.description).toContain('printPrice');
  // R-070 的升级步骤：给四个现成角色补检验动作，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r070-iqc']).toBe(AuthzUpgradeR070Iqc);
  expect(AuthzUpgradeR070Iqc.description).toContain('inspectionOrders');
  // R-070 加片二：给车间补 view、给仓管补 FQC 窄读，既有 IQC 授权不动。
  expect(plugin!.commands['upgrade-r070-ipqc-fqc']).toBe(AuthzUpgradeR070IpqcFqc);
  expect(AuthzUpgradeR070IpqcFqc.description).toContain('fqcReceiveView');
  // R-070 页面片：只给质量员、质量主管与采购补检验单页面授权；仓管刻意不补。
  expect(plugin!.commands['upgrade-r070-iqc-pages']).toBe(AuthzUpgradeR070IqcPages);
  expect(AuthzUpgradeR070IqcPages.description).toContain('warehouse set is deliberately left out');
  // R-071 检验侧条目 6：同一批角色补检验结果页的页面授权，仓管同样不补。
  expect(plugin!.commands['upgrade-r071-inspection-results-pages']).toBe(
    AuthzUpgradeR071InspectionResultsPages,
  );
  expect(AuthzUpgradeR071InspectionResultsPages.description).toContain('inspectionResults');
  // R-023 W3-1：建 production 并补 mesSettings 的三个窄动作，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r023-mes']).toBe(AuthzUpgradeR023Mes);
  expect(AuthzUpgradeR023Mes.description).toContain('production');
  expect(AuthzUpgradeR023Mes.description).toContain('mesSettings.view');
  // R-023 W3-3/4：给六个现成角色补工单与报工动作，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r023-work-orders']).toBe(AuthzUpgradeR023WorkOrders);
  expect(AuthzUpgradeR023WorkOrders.description).toContain('workReports');
  expect(AuthzUpgradeR023WorkOrders.description).toContain('upgrade-r023-mes');
  // R-092：升级命令只补三个角色的单台码动作，声明里写清幂等与不建角色。
  expect(AuthzUpgradeR092ProductUnits.description).toContain('productUnits');
  expect(plugin!.commands['upgrade-r092-product-units']).toBe(AuthzUpgradeR092ProductUnits);
  // R-020 复刻波 3：补领料、退料与可入库窄读，只加不改、可重跑。
  expect(plugin!.commands['upgrade-r020-work-order-materials']).toBe(
    AuthzUpgradeR020WorkOrderMaterials,
  );
  expect(AuthzUpgradeR020WorkOrderMaterials.description).toContain('receiptView');
  // R-020 的升级步骤：给已有环境的 warehouse 补库存授权，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r028-after-sales']).toBe(AuthzUpgradeR028AfterSales);
  expect(AuthzUpgradeR028AfterSales.description).toContain('after_sales');
  expect(AuthzUpgradeR028AfterSales.description).toContain('viewContacts');
  expect(plugin!.commands['upgrade-r014']).toBe(AuthzUpgradeR014);
  expect(plugin!.commands['upgrade-r014-page']).toBe(AuthzUpgradeR014Page);
  // R-019 页面片：给销售/采购补物料页的页面授权（先补订单授权与 items.view）。
  expect(plugin!.commands['upgrade-r019-page']).toBe(AuthzUpgradeR019Page);
  // R-019 加片：给采购/销售各补一个价格只读动作，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r019-price']).toBe(AuthzUpgradeR019Price);
  expect(AuthzUpgradeR019Price.description).toContain('viewPurchasePrice');
  // R-019 加片二：已有环境补缺料动作，可重跑。
  expect(plugin!.commands['upgrade-r019-shortage']).toBe(AuthzUpgradeR019Shortage);
  expect(AuthzUpgradeR019Shortage.description).toContain('convert');
  expect(AuthzUpgradeR019Price.description).toContain('viewSalesPrice');
  // R-019 波 2：建 craft、给 craft 与 planning 补两个 BOM 读动作，可重跑。
  expect(plugin!.commands['upgrade-r019-bom']).toBe(AuthzUpgradeR019Bom);
  expect(AuthzUpgradeR019Bom.description).toContain('boms.view');
  expect(AuthzUpgradeR019Bom.description).toContain('boms.explode');
  // R-019 波 2 页面片：给 craft / planning 补 BOM 页，可重跑。
  expect(plugin!.commands['upgrade-r019-bom-pages']).toBe(AuthzUpgradeR019BomPages);
  expect(AuthzUpgradeR019BomPages.description).toContain('boms');
  // 2026-12-21 体验官小修片 B：给 craft 补 boms.create 与 items 页 access。
  expect(plugin!.commands['upgrade-r019-craft-bom-create-items-page']).toBe(
    AuthzUpgradeR019CraftBomCreateItemsPage,
  );
  expect(AuthzUpgradeR019CraftBomCreateItemsPage.description).toContain('boms.create');
  expect(AuthzUpgradeR019CraftBomCreateItemsPage.description).toContain('items');
  // 2026-12-22 待确认页 R133-02：给已有环境的 craft 补 items.create（只能新建、不改价）。
  expect(plugin!.commands['upgrade-r019-craft-items-create']).toBe(
    AuthzUpgradeR019CraftItemsCreate,
  );
  expect(AuthzUpgradeR019CraftItemsCreate.description).toContain('items.create');
  expect(AuthzUpgradeR019CraftItemsCreate.description).toContain('items.manage');
  expect(plugin!.commands['upgrade-r020']).toBe(AuthzUpgradeR020);
  expect(plugin!.commands['upgrade-r020-receive']).toBe(AuthzUpgradeR020Receive);
  expect(plugin!.commands['upgrade-r020-stocktake']).toBe(AuthzUpgradeR020Stocktake);
  expect(AuthzUpgradeR020Stocktake.description).toContain('stocktakings');
  expect(plugin!.commands['upgrade-r020-returns']).toBe(AuthzUpgradeR020Returns);
  expect(AuthzUpgradeR020Returns.description).toContain('purchaseReturns');
  expect(AuthzUpgradeR020Returns.description).toContain('postView');
  // R-020 波 2 加片二页面片：只补退货页的页面授权，业务动作仍由 upgrade-r020-returns 补。
  expect(plugin!.commands['upgrade-r020-returns-pages']).toBe(AuthzUpgradeR020ReturnsPages);
  expect(AuthzUpgradeR020ReturnsPages.description).toContain('purchaseReturns');
  expect(AuthzUpgradeR020ReturnsPages.description).toContain('salesReturns');
  expect(plugin!.commands['upgrade-r020-page']).toBe(AuthzUpgradeR020Page);
  expect(AuthzUpgradeR020.description).toContain('inventory');
  // R-021/R-022 的升级步骤：给采购/销售补订单授权与只读引用，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r021']).toBe(AuthzUpgradeR021);
  expect(plugin!.commands['upgrade-r021-price']).toBe(AuthzUpgradeR021Price);
  expect(plugin!.commands['upgrade-r021-page']).toBe(AuthzUpgradeR021Page);
  expect(AuthzUpgradeR021Page.description).toContain('purchaseOrders');
  expect(AuthzUpgradeR021Page.description).toContain('salesOrders');
  expect(AuthzUpgradeR021.description).toContain('purchaseOrders');
  expect(AuthzUpgradeR021.description).toContain('salesOrders');
  // R-021 波 1 加片：给三个现成角色补请购单动作，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r021-purchase-request']).toBe(AuthzUpgradeR021PurchaseRequest);
  expect(AuthzUpgradeR021PurchaseRequest.description).toContain('purchaseRequests');
  expect(AuthzUpgradeR021PurchaseRequest.description).toContain('creator');
  // 发起范围收窄：撤 staff 三条、给 purchase 补缺料 convert，pinning 命令名与声明。
  expect(plugin!.commands['upgrade-r017-initiator-scope']).toBe(AuthzUpgradeR017InitiatorScope);
  expect(AuthzUpgradeR017InitiatorScope.description).toContain('materialShortages.convert');
  expect(AuthzUpgradeR017InitiatorScope.description).toContain('Planning and every other role are untouched');
  // R-022 复刻波 1：给已有环境的 sales 补报价六个动作，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r022-quotation']).toBe(AuthzUpgradeR022Quotation);
  expect(AuthzUpgradeR022Quotation.description).toContain('quotations.view');
  expect(AuthzUpgradeR022Quotation.description).toContain('quotations.convert');
  // R-133：给销售（唯一持有 quotations.view 的演示角色）补 quotations.viewCost，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r133-quotation-view-cost']).toBe(
    AuthzUpgradeR133QuotationViewCost,
  );
  expect(AuthzUpgradeR133QuotationViewCost.description).toContain('quotations.viewCost');
  expect(AuthzUpgradeR133QuotationViewCost.description).toContain('sales role only');
  expect(AuthzUpgradeR133QuotationViewCost.description).toContain(
    'craft, planning and finance are intentionally left out',
  );
  // R-003：给两个质量角色补来源单据窄读动作，只加不改、可重跑。
  expect(plugin!.commands['upgrade-r135-quality-source-view']).toBe(
    AuthzUpgradeR135QualitySourceView,
  );
  expect(AuthzUpgradeR135QualitySourceView.description).toContain('salesOrders');
  expect(AuthzUpgradeR135QualitySourceView.description).toContain('receivableRecons');
  expect(AuthzUpgradeR135QualitySourceView.description).toContain('salesReturns');
  expect(AuthzUpgradeR135QualitySourceView.description).toContain('qualitySourceView');
  // R-022 R022-02：只给计划补 inventory.balanceView。
  expect(plugin!.commands['upgrade-r134-stock-balance-view']).toBe(
    AuthzUpgradeR134StockBalanceView,
  );
  expect(AuthzUpgradeR134StockBalanceView.description).toContain('inventory.balanceView');
  expect(AuthzUpgradeR134StockBalanceView.description).toContain('planning');
  // R-099 设计更正：只给仓管补 workOrders.fqcAndReceive，不给检验单创建权。
  expect(plugin!.commands['upgrade-r136-warehouse-fqc-and-receive']).toBe(
    AuthzUpgradeR136WarehouseFqcAndReceive,
  );
  expect(AuthzUpgradeR136WarehouseFqcAndReceive.description).toContain(
    'workOrders.fqcAndReceive',
  );
  expect(AuthzUpgradeR136WarehouseFqcAndReceive.description).toContain(
    'warehouse role only',
  );
  expect(AuthzUpgradeR136WarehouseFqcAndReceive.description).toContain(
    'no inspectionOrders.create grant',
  );
  expect(plugin!.commands['upgrade-r137-wechat-groups']).toBe(
    AuthzUpgradeR137WechatGroups,
  );
  expect(AuthzUpgradeR137WechatGroups.description).toContain('fqcWechatGroups');
  expect(AuthzUpgradeR137WechatGroups.description).toContain(
    'fqcWechatGroupChanges',
  );
  expect(AuthzUpgradeR137WechatGroups.description).toContain('wechatSettings');
  // R-072 的升级步骤：给已有环境的三个业务角色补字典与选项只读，可单独跑、可重跑。
  // R-064 的升级步骤：建 planning 并补评审与台账只读，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r064']).toBe(AuthzUpgradeR064);
  expect(AuthzUpgradeR064.description).toContain('orderReviews.view');
  expect(AuthzUpgradeR064.description).toContain('salesOrders.ledgerView');
  // R-077 P-3：只登记一条命令，描述点名两项与「别的角色不动」。
  expect(plugin!.commands['upgrade-r077-planning-gap']).toBe(AuthzUpgradeR077PlanningGap);
  expect(AuthzUpgradeR077PlanningGap.description).toContain('purchaseOrders.ledgerView');
  expect(AuthzUpgradeR077PlanningGap.description).toContain('stocktakings.view');
  expect(AuthzUpgradeR077PlanningGap.description).toContain('Other roles are untouched');
  expect(plugin!.commands['upgrade-r065']).toBe(AuthzUpgradeR065);
  // R-065 第二片页面片：给已有环境的 finance 补四张财务页面授权，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r065-pages']).toBe(AuthzUpgradeR065Pages);
  // R-066：给 staff（仅本人）与 finance 补请款单动作，可单独跑、可重跑。
  expect(plugin!.commands['upgrade-r066']).toBe(AuthzUpgradeR066);
  expect(AuthzUpgradeR066.description).toContain('financeRequests');
  expect(AuthzUpgradeR066.description).toContain('creator');
  expect(plugin!.commands['upgrade-r072']).toBe(AuthzUpgradeR072);
  expect(AuthzUpgradeR072.description).toContain('bizDict.view');
  expect(AuthzUpgradeR072.description).toContain('bizOptions.view');
  // R-014 的升级步骤：给销售/采购补客户/供应商授权。
  expect(AuthzUpgradeR014.description).toContain('customers');
  // R-096 第三片：客户页页面授权用新命令，已执行的 upgrade-r096 不改。
  expect(plugin!.commands['upgrade-r096-customer-page']).toBe(
    AuthzUpgradeR096CustomerPage,
  );
  expect(AuthzUpgradeR096CustomerPage.description).toContain('customers');
  expect(AuthzUpgradeR096CustomerPage.description).toContain('sales');
  // R-096 第四片：供应商页页面授权用新命令，已执行的命令不改。
  expect(plugin!.commands['upgrade-r096-supplier-page']).toBe(
    AuthzUpgradeR096SupplierPage,
  );
  expect(AuthzUpgradeR096SupplierPage.description).toContain('suppliers');
  expect(AuthzUpgradeR096SupplierPage.description).toContain('purchase');
});

test('R-013: the import help explains how to unblock rules that exchange resources', () => {
  // 已知限制：两条默认访问规则互相换资源时写入会撞上旧占用。成环没有安全的顺序，
  // 把文件拆成两份也不行（每份的目标仍被库里另一条占着，计划阶段就拒）；成链要按链尾到链头写。
  // 帮助文字是操作者唯一能提前看到这条限制的地方。
  expect(AuthzImport.description).toContain(
    'Delete or move one of the old rules first',
  );
});

test('R-013: a file with an unknown format version is refused before the application starts', async () => {
  const directory = await temporaryDirectory();
  try {
    const file = path.join(directory, 'from-the-future.json');
    await writeFile(
      file,
      `${JSON.stringify(minimalDocument({ format: 2 }), null, 2)}\n`,
    );
    const Bound = bindAppCommand(AuthzImport, {
      rootDir: appRoot,
      id: 'authz:import',
      loadRuntime: async () => {
        throw new Error('the file must be refused before a runtime is loaded');
      },
      createApp: () => {
        throw new Error(
          'the file must be refused before an application exists',
        );
      },
    });
    const imported = await runAppCommand(Bound, ['--file', file, '--json']);

    expect(imported.exitCode).toBe(1);
    expect(imported.json().error?.code).toBe('IMPORT_VALIDATION_FAILED');
    const problems = (imported.json().error?.details as { problems?: string[] })
      .problems;
    expect(problems!.some((problem) => problem.includes('format 2'))).toBe(
      true,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  'R-013: exporting in one environment and importing into another keeps the same effective access',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const source = await openEnvironment();
    const target = await openEnvironment();
    try {
      const sourceUserId = await createUser(source, 'roundtrip');
      await authorization(source).permissionSets.assign({
        subject: { type: 'user', id: sourceUserId },
        permissionSet: 'quality_inspector',
      });
      const sourceAccess = await configuredAccess(source, sourceUserId);
      const sourceEffective = await effectivePermissionSets(
        source,
        sourceUserId,
      );

      const file = path.join(directory, 'authorization.json');
      const exported = await runCommand(AuthzExport, source, 'authz:export', [
        '--out',
        file,
        '--json',
      ]);
      expect(exported.error).toBeUndefined();
      expect(exported.exitCode ?? 0).toBe(0);
      expect(exported.json().ok).toBe(true);

      const targetUserId = await createUser(target, 'roundtrip');
      // 目标环境里这个用户按默认只持有 member 与 R-026 的基线 staff：导入之前没有质量员的授权。
      expect(
        (await effectivePermissionSets(target, targetUserId)).map(
          (set) => set.key,
        ),
      ).toEqual(['member', 'staff']);

      const imported = await runCommand(AuthzImport, target, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);
      expect(imported.error).toBeUndefined();
      expect(imported.exitCode ?? 0).toBe(0);
      expect(imported.json().ok).toBe(true);

      expect(await effectivePermissionSets(target, targetUserId)).toEqual(
        sourceEffective,
      );
      expect(await configuredAccess(target, targetUserId)).toEqual(
        sourceAccess,
      );
    } finally {
      await source.close();
      await target.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'R-013: a rule covering every resource of a type (id "*") survives export and import',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const source = await openEnvironment();
    const target = await openEnvironment();
    try {
      const sourceUserId = await createUser(source, 'wildcardowner');
      await authorization(source).sharingRules.create({
        key: 'share-any-collection',
        resource: { type: 'database.collection', id: '*' },
        actions: [
          {
            action: 'read',
            selection: { type: 'records', ids: ['ticket-1'] },
          },
        ],
        subjects: [{ type: 'user', id: sourceUserId }],
      });

      const file = path.join(directory, 'authorization.json');
      const exported = await runCommand(AuthzExport, source, 'authz:export', [
        '--out',
        file,
        '--json',
      ]);
      expect(exported.error).toBeUndefined();
      expect(exported.exitCode ?? 0).toBe(0);
      const document = JSON.parse(await readFile(file, 'utf8'));
      const exportedRule = document.rules.sharing.find(
        (rule: { key: string }) => rule.key === 'share-any-collection',
      );
      expect(exportedRule).toBeDefined();
      expect(exportedRule.resource).toEqual({
        type: 'database.collection',
        id: '*',
      });

      const targetUserId = await createUser(target, 'wildcardowner');
      const imported = await runCommand(AuthzImport, target, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);
      expect(imported.error).toBeUndefined();
      expect(imported.exitCode ?? 0).toBe(0);
      const stored = await authorization(target).sharingRules.list();
      const rule = stored.find((entry) => entry.key === 'share-any-collection');
      expect(rule).toBeDefined();
      // 通配资源在服务层里就是「这一类里的任意一项」，导入的校验不能按具体 id 查。
      expect(rule?.resource).toEqual({
        type: 'database.collection',
        id: '*',
      });
      expect(rule?.subjects).toEqual([{ type: 'user', id: targetUserId }]);
    } finally {
      await source.close();
      await target.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'R-013: a rule covering every composite resource (id "*") survives export and import',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const source = await openEnvironment();
    const target = await openEnvironment();
    try {
      // 服务层对规则资源不查复合的定义：`id: "*"` 在规则约束里命中任意复合资源。
      // 动作要带真实的 `scopeKey`：运行时约束按复合授权的分支范围解析（`fqc.view` 的
      // 分支是 fqcMessages / fqcScreenings / fqcTickets），没有 scopeKey 的规则一个分支都命中不了。
      await authorization(source).sharingRules.create({
        key: 'share-any-composite',
        resource: { type: 'composite', id: '*' },
        actions: [
          {
            action: 'view',
            scopeKey: 'fqcTickets',
            selection: { type: 'records', ids: ['ticket-1'] },
          },
        ],
        subjects: [{ type: 'authenticated', id: '*' }],
      });

      const file = path.join(directory, 'authorization.json');
      const exported = await runCommand(AuthzExport, source, 'authz:export', [
        '--out',
        file,
        '--json',
      ]);
      expect(exported.error).toBeUndefined();
      expect(exported.exitCode ?? 0).toBe(0);
      const document = JSON.parse(await readFile(file, 'utf8'));
      const exportedRule = document.rules.sharing.find(
        (rule: { key: string }) => rule.key === 'share-any-composite',
      );
      expect(exportedRule).toBeDefined();
      expect(exportedRule.resource).toEqual({
        type: 'composite',
        id: '*',
      });
      expect(exportedRule.actions[0].scopeKey).toBe('fqcTickets');

      const imported = await runCommand(AuthzImport, target, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);
      expect(imported.error).toBeUndefined();
      expect(imported.exitCode ?? 0).toBe(0);
      const stored = await authorization(target).sharingRules.list();
      const rule = stored.find((entry) => entry.key === 'share-any-composite');
      expect(rule).toBeDefined();
      // 设计写的是「规则资源可以是通配」，没有给复合资源开例外：导入不能把它判成未注册。
      expect(rule?.resource).toEqual({ type: 'composite', id: '*' });
      expect(rule?.subjects).toEqual([{ type: 'authenticated', id: '*' }]);
      expect(rule?.actions[0]?.scopeKey).toBe('fqcTickets');

      // 通配要真的覆盖「任意一项」：按运行时查询的形状解析约束 ——
      // 资源是具体的复合资源、`scopeKey` 是它的一个分支范围，这条规则要命中。
      const resolved = await authorization(target).constraints.resolve({
        principal: { type: 'authenticated', id: '*' },
        resource: { type: 'composite', id: 'fqc' },
        action: 'view',
        scopeKey: 'fqcTickets',
      });
      expect(
        resolved.some(
          (constraint) => constraint.source.id === 'share-any-composite',
        ),
      ).toBe(true);
      // 换一个分支范围就不该命中：否则「按 scopeKey 绑定一张表」无从谈起。
      const otherScope = await authorization(target).constraints.resolve({
        principal: { type: 'authenticated', id: '*' },
        resource: { type: 'composite', id: 'fqc' },
        action: 'view',
        scopeKey: 'fqcMessages',
      });
      expect(
        otherScope.some(
          (constraint) => constraint.source.id === 'share-any-composite',
        ),
      ).toBe(false);
    } finally {
      await source.close();
      await target.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'R-013: a file with an unknown username and an unregistered resource writes nothing',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const env = await openEnvironment();
    try {
      await createUser(env, 'unchanged');
      const before = await snapshot(env);

      const file = path.join(directory, 'broken.json');
      await writeFile(
        file,
        `${JSON.stringify(
          minimalDocument({
            permissionSets: [
              {
                key: 'broken_role',
                revision: 'from-another-environment',
                grants: [
                  {
                    resource: { type: 'composite', id: 'phantom' },
                    actions: [{ action: 'view' }],
                  },
                ],
              },
            ],
            assignments: [
              {
                subject: { type: 'user', username: 'nobody-here' },
                permissionSet: 'quality_inspector',
              },
            ],
          }),
          null,
          2,
        )}\n`,
      );

      const imported = await runCommand(AuthzImport, env, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);

      expect(imported.exitCode).toBe(1);
      const document = imported.json();
      expect(document.ok).toBe(false);
      expect(document.error?.code).toBe('IMPORT_VALIDATION_FAILED');
      const problems = (document.error?.details as { problems?: string[] })
        .problems;
      expect(problems).toBeDefined();
      expect(problems!.some((problem) => problem.includes('nobody-here'))).toBe(
        true,
      );
      expect(problems!.some((problem) => problem.includes('phantom'))).toBe(
        true,
      );

      expect(await snapshot(env)).toEqual(before);
    } finally {
      await env.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'R-013: importing the same file twice leaves the same result as importing it once',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const env = await openEnvironment();
    try {
      const userId = await createUser(env, 'repeat');
      await authorization(env).permissionSets.assign({
        subject: { type: 'user', id: userId },
        permissionSet: 'quality_manager',
      });

      const file = path.join(directory, 'authorization.json');
      const exported = await runCommand(AuthzExport, env, 'authz:export', [
        '--out',
        file,
        '--json',
      ]);
      expect(exported.exitCode ?? 0).toBe(0);

      // 把库改回导入之前的样子：授权被清空，赋权被取掉。
      const sets = authorization(env).permissionSets;
      const qualityManager = await sets.get('quality_manager');
      expect(qualityManager).toBeDefined();
      await sets.update(
        'quality_manager',
        {
          key: 'quality_manager',
          title: qualityManager!.title,
          grants: [],
        },
        qualityManager!.revision,
      );
      const assignment = (await sets.listAssignments()).find(
        (entry) =>
          entry.subject.type === 'user' &&
          entry.subject.id === userId &&
          entry.permissionSet === 'quality_manager',
      );
      expect(assignment).toBeDefined();
      await sets.revoke(assignment!.id);

      const first = await runCommand(AuthzImport, env, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);
      expect(first.exitCode ?? 0).toBe(0);
      const afterFirst = await snapshot(env);

      const second = await runCommand(AuthzImport, env, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);
      expect(second.exitCode ?? 0).toBe(0);
      expect(await snapshot(env)).toEqual(afterFirst);

      const restored = (await sets.listAssignments()).filter(
        (entry) =>
          entry.subject.type === 'user' &&
          entry.subject.id === userId &&
          entry.permissionSet === 'quality_manager',
      );
      expect(restored).toHaveLength(1);
    } finally {
      await env.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'R-013: a permission set the target does not have yet is created and assigned',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const env = await openEnvironment();
    try {
      const userId = await createUser(env, 'imported');
      const title = {
        key: 'permissionSets.imported',
        ns: 'app-local',
      };
      const grants = [
        {
          resource: { type: 'page', id: 'quality' },
          actions: [{ action: 'access' }],
        },
      ];
      const file = path.join(directory, 'new-role.json');
      await writeFile(
        file,
        `${JSON.stringify(
          minimalDocument({
            permissionSets: [
              {
                key: 'imported_role',
                revision: 'from-elsewhere',
                title,
                grants,
              },
            ],
            assignments: [
              {
                subject: { type: 'user', username: 'imported' },
                permissionSet: 'imported_role',
              },
            ],
          }),
          null,
          2,
        )}\n`,
      );

      const imported = await runCommand(AuthzImport, env, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);
      expect(imported.error).toBeUndefined();
      expect(imported.exitCode ?? 0).toBe(0);

      const sets = authorization(env).permissionSets;
      const created = await sets.get('imported_role');
      expect(created).toMatchObject({ key: 'imported_role', title, grants });
      expect(
        (await sets.listAssignments()).some(
          (entry) =>
            entry.subject.type === 'user' &&
            entry.subject.id === userId &&
            entry.permissionSet === 'imported_role',
        ),
      ).toBe(true);
    } finally {
      await env.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'R-013: the export file uses usernames, carries revisions and always holds all four parts',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const env = await openEnvironment();
    try {
      const userId = await createUser(env, 'tester');
      await authorization(env).permissionSets.assign({
        subject: { type: 'user', id: userId },
        permissionSet: 'dept_manager',
      });

      const file = path.join(directory, 'authorization.json');
      const exported = await runCommand(AuthzExport, env, 'authz:export', [
        '--out',
        file,
      ]);
      expect(exported.error).toBeUndefined();
      expect(exported.exitCode ?? 0).toBe(0);

      const text = await readFile(file, 'utf8');
      const document = JSON.parse(text);
      expect(document.format).toBe(1);
      expect(Number.isNaN(Date.parse(document.exportedAt))).toBe(false);

      expect(
        document.permissionSets.map((set: { key: string }) => set.key),
      ).toEqual([
        'after_sales',
        'craft',
        'dept_manager',
        'finance',
        'member',
        // R-117：出货质量负责人角色，新种子只新增这一颗角色。
        'oqc_manager',
        'planning',
        'production',
        'purchase',
        'quality_inspector',
        'quality_manager',
        'root',
        'sales',
        'staff',
        'warehouse',
      ]);
      for (const set of document.permissionSets) {
        expect(typeof set.revision).toBe('string');
        expect(set.revision.length).toBeGreaterThan(0);
      }

      expect(document.assignments).toContainEqual({
        subject: { type: 'user', username: 'tester' },
        permissionSet: 'dept_manager',
      });
      expect(text.includes(userId)).toBe(false);

      expect(Array.isArray(document.rules.defaultAccess)).toBe(true);
      expect(Array.isArray(document.rules.sharing)).toBe(true);
      expect(Array.isArray(document.rules.restriction)).toBe(true);
      expect(document.rules).toEqual({
        defaultAccess: [],
        sharing: [],
        restriction: [],
      });

      const protectedKeys = document.protected.map(
        (entry: { key: string }) => entry.key,
      );
      expect(protectedKeys).toContain('root');
      expect(protectedKeys).toContain('member');
      expect(protectedKeys).not.toContain('staff');
      const root = document.protected.find(
        (entry: { key: string }) => entry.key === 'root',
      );
      expect(root.protection.unrestricted).toBe(true);

      expect(exported.stdout).toContain(
        `Exported ${document.permissionSets.length} permission sets`,
      );
      expect(exported.stdout).toContain(file);
    } finally {
      await env.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  'R-013: a write that fails halfway lists what was written and what was not',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const env = await openEnvironment();
    try {
      await createUser(env, 'firsttarget');
      await createUser(env, 'secondtarget');
      await createUser(env, 'thirdtarget');
      const sets = authorization(env).permissionSets;

      const file = path.join(directory, 'three-assignments.json');
      await writeFile(
        file,
        `${JSON.stringify(
          minimalDocument({
            assignments: [
              {
                subject: { type: 'user', username: 'firsttarget' },
                permissionSet: 'quality_inspector',
              },
              {
                subject: { type: 'user', username: 'secondtarget' },
                permissionSet: 'dept_manager',
              },
              {
                subject: { type: 'user', username: 'thirdtarget' },
                permissionSet: 'quality_manager',
              },
            ],
          }),
          null,
          2,
        )}\n`,
      );

      const originalAssign = sets.assign.bind(sets);
      let calls = 0;
      vi.spyOn(sets, 'assign').mockImplementation(async (input) => {
        calls += 1;
        if (calls === 2) {
          throw new Error('injected write failure');
        }
        return originalAssign(input);
      });

      const imported = await runCommand(AuthzImport, env, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);
      vi.restoreAllMocks();

      expect(imported.exitCode).toBe(1);
      const document = imported.json();
      expect(document.ok).toBe(false);
      expect(document.error?.code).toBe('IMPORT_WRITE_FAILED');
      const details = document.error?.details as {
        written?: string[];
        failed?: string[];
        notWritten?: string[];
      };
      expect(
        details.written!.some((entry) => entry.includes('firsttarget')),
      ).toBe(true);
      expect(
        details.failed!.some((entry) => entry.includes('secondtarget')),
      ).toBe(true);
      expect(
        details.notWritten!.some((entry) => entry.includes('secondtarget')),
      ).toBe(false);
      // 失败项后面还有一条没写：它必须出现在 notWritten 里，而不是被漏掉。
      expect(details.notWritten).toHaveLength(1);
      expect(
        details.notWritten!.some((entry) => entry.includes('thirdtarget')),
      ).toBe(true);

      const assignments = await sets.listAssignments();
      expect(
        assignments.some(
          (entry) =>
            entry.subject.type === 'user' &&
            entry.permissionSet === 'quality_inspector',
        ),
      ).toBe(true);
      expect(
        assignments.some((entry) => entry.permissionSet === 'dept_manager'),
      ).toBe(false);
      expect(
        assignments.some((entry) => entry.permissionSet === 'quality_manager'),
      ).toBe(false);
    } finally {
      vi.restoreAllMocks();
      await env.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
