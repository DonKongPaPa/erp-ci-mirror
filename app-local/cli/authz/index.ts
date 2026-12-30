import { defineCliPlugin } from '@nocobase/app-cli';

import AuthzExport from './export.js';
import AuthzImport from './import.js';
import AuthzUpgradeR002 from './upgrade-r002.js';
import AuthzUpgradeR003 from './upgrade-r003.js';
import AuthzUpgradeR014 from './upgrade-r014.js';
import AuthzUpgradeR014Page from './upgrade-r014-page.js';
import AuthzUpgradeR096 from './upgrade-r096.js';
import AuthzUpgradeR096CustomerPage from './upgrade-r096-customer-page.js';
import AuthzUpgradeR096SupplierPage from './upgrade-r096-supplier-page.js';
import AuthzUpgradeR096PartnersPageRevocation from './upgrade-r096-partners-page-revocation.js';
import AuthzUpgradeR019Page from './upgrade-r019-page.js';
import AuthzUpgradeR019Price from './upgrade-r019-price.js';
import AuthzUpgradeR019Bom from './upgrade-r019-bom.js';
import AuthzUpgradeR019BomPages from './upgrade-r019-bom-pages.js';
import AuthzUpgradeR019CraftBomCreateItemsPage from './upgrade-r019-craft-bom-create-items-page.js';
import AuthzUpgradeR133QuotationViewCost from './upgrade-r133-quotation-view-cost.js';
import AuthzUpgradeR134StockBalanceView from './upgrade-r134-stock-balance-view.js';
import AuthzUpgradeR135QualitySourceView from './upgrade-r135-quality-source-view.js';
import AuthzUpgradeR136WarehouseFqcAndReceive from './upgrade-r136-warehouse-fqc-and-receive.js';
import AuthzUpgradeR137WechatGroups from './upgrade-r137-wechat-groups.js';
import AuthzUpgradeR019CraftItemsCreate from './upgrade-r019-craft-items-create.js';
import AuthzUpgradeR019Shortage from './upgrade-r019-shortage.js';
import AuthzUpgradeR020 from './upgrade-r020.js';
import AuthzUpgradeR020Receive from './upgrade-r020-receive.js';
import AuthzUpgradeR020Stocktake from './upgrade-r020-stocktake.js';
import AuthzUpgradeR020Returns from './upgrade-r020-returns.js';
import AuthzUpgradeR020ReturnsPages from './upgrade-r020-returns-pages.js';
import AuthzUpgradeR020Page from './upgrade-r020-page.js';
import AuthzUpgradeR021 from './upgrade-r021.js';
import AuthzUpgradeR021Price from './upgrade-r021-price.js';
import AuthzUpgradeR021Page from './upgrade-r021-page.js';
import AuthzUpgradeR021PurchaseRequest from './upgrade-r021-purchase-request.js';
import AuthzUpgradeR021PurchaseFromSales from './upgrade-r021-purchase-from-sales.js';
import AuthzUpgradeR015SupplierQuotation from './upgrade-r015-supplier-quotation.js';
import AuthzUpgradeR022Quotation from './upgrade-r022-quotation.js';
import AuthzUpgradeR026 from './upgrade-r026.js';
import AuthzUpgradeR028AfterSales from './upgrade-r028-after-sales.js';
import AuthzUpgradeR065 from './upgrade-r065.js';
import AuthzUpgradeR065Reconcile from './upgrade-r065-reconcile.js';
import AuthzUpgradeR065Pages from './upgrade-r065-pages.js';
import AuthzUpgradeR066 from './upgrade-r066.js';
import AuthzUpgradeR064 from './upgrade-r064.js';
import AuthzUpgradeR072 from './upgrade-r072.js';
import AuthzUpgradeR025 from './upgrade-r025.js';
import AuthzUpgradeR076 from './upgrade-r076.js';
import AuthzUpgradeR132 from './upgrade-r132.js';
import AuthzUpgradeR079OperationLog from './upgrade-r079-operation-log.js';
import AuthzUpgradeR017Assign from './upgrade-r017-assign.js';
import AuthzUpgradeR017InitiatorScope from './upgrade-r017-initiator-scope.js';
import AuthzUpgradeR017DeptManagerRequests from './upgrade-r017-dept-manager-requests.js';
import AuthzUpgradeR017FollowupGrants from './upgrade-r017-followup-grants.js';
import AuthzUpgradeR017RevokeStaffItemView from './upgrade-r017-revoke-staff-item-view.js';
import AuthzUpgradeR070Iqc from './upgrade-r070-iqc.js';
import AuthzUpgradeR078Reports from './upgrade-r078-reports.js';
import AuthzUpgradeR078Pages from './upgrade-r078-pages.js';
import AuthzUpgradeR070IqcPages from './upgrade-r070-iqc-pages.js';
import AuthzUpgradeR071InspectionResultsPages from './upgrade-r071-inspection-results-pages.js';
import AuthzUpgradeR023Mes from './upgrade-r023-mes.js';
import AuthzUpgradeR067ProcessDocs from './upgrade-r067-process-docs.js';
import AuthzUpgradeR067ProcessDocChangesItemView from './upgrade-r067-process-doc-changes-item-view.js';
import AuthzUpgradeR003QualityInspectorRoutingRules from './upgrade-r003-quality-inspector-routing-rules.js';
import AuthzUpgradeR003QualityManagerRoutingRules from './upgrade-r003-quality-manager-routing-rules.js';
import AuthzUpgradeR020FinanceSalesReturnsPageRevocation from './upgrade-r020-finance-sales-returns-page-revocation.js';
import AuthzUpgradeR094Outsourcing from './upgrade-r094-outsourcing.js';
import AuthzUpgradeR023WorkOrders from './upgrade-r023-work-orders.js';
import AuthzUpgradeR023InternalComplete from './upgrade-r023-internal-complete.js';
import AuthzUpgradeR092ProductUnits from './upgrade-r092-product-units.js';
import AuthzUpgradeR020WorkOrderMaterials from './upgrade-r020-work-order-materials.js';
import AuthzUpgradeR070IpqcFqc from './upgrade-r070-ipqc-fqc.js';
import AuthzUpgradeR091Dashboard from './upgrade-r091-dashboard.js';
import AuthzUpgradeR080Correction from './upgrade-r080-correction.js';
import AuthzUpgradeR077PlanningBizDictShortage from './upgrade-r077-planning-bizdict-shortage.js';
import AuthzUpgradeR077PlanningGap from './upgrade-r077-planning-gap.js';
import AuthzUpgradeR077PlanningReview from './upgrade-r077-planning-review.js';
import AuthzUpgradeR077ItemView from './upgrade-r077-item-view.js';

/**
 * `authz export` / `authz import`（R-013 验收第 8 条）。
 *
 * 本应用自己的命令放在 `cli/commands/` 时挂在 `app` 主题下（`pnpm nocobase app …`），
 * 而设计把这两个命令定成 `pnpm nocobase authz export`。所以这里用 CLI 插件的形式
 * 登记一个本地主题：`pluginTopicFor()` 把包名 `@app-local/authz-cli` 变成 `authz`，
 * 命令由 `cli/plugins.ts` 一并注册。包名只是主题的来源与冲突提示用的名字。
 */
const authzCli = defineCliPlugin({
  packageName: '@app-local/authz-cli',
  description: 'Export and import authorization data.',
  commands: {
    export: AuthzExport,
    import: AuthzImport,
    // R-002：给两个质量角色补上确认记录表的全量范围、知识库页面与 kb.knowledge 档位。可单独跑、可重跑。
    'upgrade-r002': AuthzUpgradeR002,
    // R-003：给已有环境补「处理工单」与「维护派单规则」，可单独跑、可重跑。
    'upgrade-r003': AuthzUpgradeR003,
    // R-014：给已有环境的销售/采购补客户/供应商授权。可单独跑、可重跑。
    'upgrade-r014': AuthzUpgradeR014,
    // R-014 页面片：给已有环境的销售/采购补客户与供应商页的页面授权（先补业务授权）。可单独跑、可重跑。
    'upgrade-r014-page': AuthzUpgradeR014Page,
    'upgrade-r096': AuthzUpgradeR096,
    // R-096 第三片：只给销售补客户页的页面授权，可单独跑、可重跑；已执行的 upgrade-r096 不改。
    'upgrade-r096-customer-page': AuthzUpgradeR096CustomerPage,
    // R-096 第四片：只给采购补供应商页的页面授权，可单独跑、可重跑；已执行的命令不改。
    'upgrade-r096-supplier-page': AuthzUpgradeR096SupplierPage,
    // R-096 第五片之二：撤掉旧往来单位页的授权，可单独跑、可重跑；旧命令不改。
    'upgrade-r096-partners-page-revocation': AuthzUpgradeR096PartnersPageRevocation,
    // R-019 页面片：给已有环境的销售/采购补物料页的页面授权（先补订单授权与 items.view）。可单独跑、可重跑。
    'upgrade-r019-page': AuthzUpgradeR019Page,
    // R-019 加片：给已有环境的 purchase / sales 各补一个价格只读动作。可单独跑、可重跑。
    'upgrade-r019-price': AuthzUpgradeR019Price,
    // R-019 波 2：建 craft 并给 craft / planning 补 BOM 两个读动作，可重跑。
    'upgrade-r019-bom': AuthzUpgradeR019Bom,
    // R-019 波 2 页面片：给 craft / planning 补 BOM 页授权，可重跑。
    'upgrade-r019-bom-pages': AuthzUpgradeR019BomPages,
    // 2026-12-21 体验官小修片 B：给 craft 补 boms.create 与 items 页 access，可单独跑、可重跑。
    'upgrade-r019-craft-bom-create-items-page': AuthzUpgradeR019CraftBomCreateItemsPage,
    // 2026-12-22 待确认页 R133-02：给 craft 补只能新建物料的 items.create（不含价格），可单独跑、可重跑。
    'upgrade-r019-craft-items-create': AuthzUpgradeR019CraftItemsCreate,
    // R-019 波 3 加片二：给 planning / staff / craft / purchase 补缺料动作，可重跑。
    'upgrade-r019-shortage': AuthzUpgradeR019Shortage,
    // R-026：给三个角色补反馈单页与两个新动作，给存量的人补 staff。可单独跑、可重跑。
    'upgrade-r026': AuthzUpgradeR026,
    // R-028 售后加片：建 after_sales 并只授客户页与 customers.viewContacts，可单独跑、可重跑。
    'upgrade-r028-after-sales': AuthzUpgradeR028AfterSales,
    // R-025：给已有环境的 staff 补班次只读授权。可单独跑、可重跑。
    'upgrade-r025': AuthzUpgradeR025,
    // R-020：给已有环境的 warehouse 补库存授权。可单独跑、可重跑。
    'upgrade-r020': AuthzUpgradeR020,
    // R-020 加片：给已有环境的仓管补收货/发货与库存价格只读动作。可单独跑、可重跑。
    'upgrade-r020-receive': AuthzUpgradeR020Receive,
    // R-020 波 1：给仓管补盘点与调拨授权，给财务补监盘与盘点只读。
    'upgrade-r020-stocktake': AuthzUpgradeR020Stocktake,
    // R-020 波 2 加片二：给四个现成角色补退货动作，可单独跑、可重跑。
    'upgrade-r020-returns': AuthzUpgradeR020Returns,
    // R-020 波 2 加片二页面片：给采购/销售/仓管/财务补退货页的页面授权（业务动作由 upgrade-r020-returns 补）。可单独跑、可重跑。
    'upgrade-r020-returns-pages': AuthzUpgradeR020ReturnsPages,
    // R-020 页面片：给已有环境的仓管补库存查询、入库单、出库单、仓库四页，给销售/采购补仓库页（先补业务授权）。可单独跑、可重跑。
    'upgrade-r020-page': AuthzUpgradeR020Page,
    // R-021/R-022：给已有环境的 purchase / sales 补订单授权与只读引用。可单独跑、可重跑。
    'upgrade-r021': AuthzUpgradeR021,
    // R-021/R-022 加片：给已有环境的采购/销售补订单价格只读动作。可单独跑、可重跑。
    'upgrade-r021-price': AuthzUpgradeR021Price,
    // R-072：给已有环境的 purchase / sales / warehouse 补字典与选项的读授权。可单独跑、可重跑。
    // R-065：给已有环境建财务角色并补三份业务授权。可单独跑、可重跑。
    'upgrade-r065': AuthzUpgradeR065,
    // R-065 复刻波 2：给 finance 补四张财务单与销售窄读授权。可单独跑、可重跑。
    'upgrade-r065-reconcile': AuthzUpgradeR065Reconcile,
    'upgrade-r065-pages': AuthzUpgradeR065Pages,
    // R-066：给 staff（仅本人）与 finance 补请款单动作，可单独跑、可重跑。
    'upgrade-r066': AuthzUpgradeR066,
    // R-064：建 planning 角色并补评审写动作与台账只读；只加不改，可重跑。
    'upgrade-r064': AuthzUpgradeR064,
    'upgrade-r072': AuthzUpgradeR072,
    // R-021 / R-022 页面片：给已有环境的采购/销售补订单页的页面授权（先补业务授权）。可单独跑、可重跑。
    'upgrade-r021-page': AuthzUpgradeR021Page,
    // R-021 波 1 加片：给三个现成角色补请购单动作，可单独跑、可重跑。
    'upgrade-r021-purchase-request': AuthzUpgradeR021PurchaseRequest,
    // R-021 条目 8：给已有环境的采购补「从销售订单选择」窄读动作，可单独跑、可重跑。
    'upgrade-r021-purchase-from-sales': AuthzUpgradeR021PurchaseFromSales,
    // R-071 条目 10 / R-015：给已有环境的采购补供应商报价四动作与页面授权，可单独跑、可重跑。
    'upgrade-r015-supplier-quotation': AuthzUpgradeR015SupplierQuotation,
    // R-022 复刻波 1：给已有环境的 sales 补报价单六个动作，可单独跑、可重跑。
    'upgrade-r022-quotation': AuthzUpgradeR022Quotation,
    // R-133：给销售（四个演示角色里唯一持有 quotations.view 的）补 quotations.viewCost，可单独跑、可重跑。
    'upgrade-r133-quotation-view-cost': AuthzUpgradeR133QuotationViewCost,
    // R-022 R022-02：给已有环境的计划补 inventory.balanceView（按物料汇总的现存量只读），可单独跑、可重跑。
    'upgrade-r134-stock-balance-view': AuthzUpgradeR134StockBalanceView,
    // R-003：给两个质量角色补三个来源单据窄读动作（qualitySourceView），可单独跑、可重跑。
    'upgrade-r135-quality-source-view': AuthzUpgradeR135QualitySourceView,
    // R-099 设计更正：只给仓管补 workOrders.fqcAndReceive（一步完工检验并入库的窄动作）。可单独跑、可重跑。
    'upgrade-r136-warehouse-fqc-and-receive': AuthzUpgradeR136WarehouseFqcAndReceive,
    // R-001 S1：给质量主管 / 质量员 / root 补群客户对应表、变更记录与微信接入设置页的授权。可单独跑、可重跑。
    'upgrade-r137-wechat-groups': AuthzUpgradeR137WechatGroups,
    // R-076：给已有环境的仓管、采购、销售补三类单据的打印授权（仓管不给价格）。可单独跑、可重跑。
    'upgrade-r076': AuthzUpgradeR076,
    // R-132：给已有环境的销售补报价单与销售订单的客户打印动作。可单独跑、可重跑。
    'upgrade-r132': AuthzUpgradeR132,
    // R-079：给已有环境的 root 补 operationLogs.query，可单独跑、可重跑。
    'upgrade-r079-operation-log': AuthzUpgradeR079OperationLog,
    // R-017 指派片：给已有环境的 root 补 approval.assign，可单独跑、可重跑。
    'upgrade-r017-assign': AuthzUpgradeR017Assign,
    // 发起范围收窄：只撤 staff 的请购写授权、缺料转请购与请购单页面授权，可重跑。
    'upgrade-r017-initiator-scope': AuthzUpgradeR017InitiatorScope,
    // R017-07：给 dept_manager 补请购写动作（仅本人）与请购单页面授权，可重跑。
    'upgrade-r017-dept-manager-requests': AuthzUpgradeR017DeptManagerRequests,
    // R017-07 后续：dept_manager 的 view、purchase 的写动作与物料下拉只读，可重跑。
    'upgrade-r017-followup-grants': AuthzUpgradeR017FollowupGrants,
    // R017-07 撤回：撤 staff 的物料只读并记撤销账本，可重跑。
    'upgrade-r017-revoke-staff-item-view': AuthzUpgradeR017RevokeStaffItemView,
    // R-070：给四个现成角色补检验单动作，可单独跑、可重跑。
    'upgrade-r070-iqc': AuthzUpgradeR070Iqc,
    // R-078：给五个岗位补报表入口动作并补齐第一批定义，可单独跑、可重跑。
    'upgrade-r078-reports': AuthzUpgradeR078Reports,
    // R-078 页面片：给五个岗位补报表中心页面授权，可单独跑、可重跑。
    'upgrade-r078-pages': AuthzUpgradeR078Pages,
    // R-070 页面片：给质量员、质量主管、采购补检验单页的页面授权（仓管不补）。可单独跑、可重跑。
    'upgrade-r070-iqc-pages': AuthzUpgradeR070IqcPages,
    // R-071 检验侧条目 6：给质量员、质量主管、采购补检验结果页的页面授权（仓管不补）。可单独跑、可重跑。
    'upgrade-r071-inspection-results-pages': AuthzUpgradeR071InspectionResultsPages,
    // R-023 W3-1：建 production 权限集并补 mesSettings 的三个窄动作，可单独跑、可重跑。
    'upgrade-r023-mes': AuthzUpgradeR023Mes,
    // R-067 第一片：给五个现成角色补 processDocuments 动作，可单独跑、可重跑。
    'upgrade-r067-process-docs': AuthzUpgradeR067ProcessDocs,
    // R-094 第一片：给五个现成角色补委外动作，可单独跑、可重跑。
    'upgrade-r094-outsourcing': AuthzUpgradeR094Outsourcing,
    // R-023 W3-3/4：给六个现成角色补工单与报工动作，可单独跑、可重跑。
    'upgrade-r023-work-orders': AuthzUpgradeR023WorkOrders,
    // R-023 复刻补齐第三批：给能下达内部生产单的两个角色补 complete，可单独跑、可重跑。
    'upgrade-r023-internal-complete': AuthzUpgradeR023InternalComplete,
    // R-092：给三个现成角色补单台码动作，可单独跑、可重跑。
    'upgrade-r092-product-units': AuthzUpgradeR092ProductUnits,
    // R-020 复刻波 3：给五个现成角色补领料、退料与可入库窄读动作，可单独跑、可重跑。
    'upgrade-r020-work-order-materials': AuthzUpgradeR020WorkOrderMaterials,
    // R-070 复刻波 3 加片二：给车间补 view、给仓管补 FQC 可入库窄读，可单独跑、可重跑。
    'upgrade-r070-ipqc-fqc': AuthzUpgradeR070IpqcFqc,
    // R-091：给七个岗位补看板只读动作，可单独跑、可重跑。
    'upgrade-r091-dashboard': AuthzUpgradeR091Dashboard,
    // R-080 一期第二片：给业务角色补更正申请 request / view（仅本人），staff 另补 review。
    'upgrade-r080-correction': AuthzUpgradeR080Correction,
    // R-077 P-3：给 planning 补采购订单台账窄读与盘点只读，可单独跑、可重跑。
    'upgrade-r077-planning-gap': AuthzUpgradeR077PlanningGap,
    // R-077 P-4：给 planning 补 salesOrders.view（打开详情与评审页签），可单独跑、可重跑。
    'upgrade-r077-planning-review': AuthzUpgradeR077PlanningReview,
    // 2026-12-20 流程体验官 A2-F04 / A2-F01：给 planning 补 bizDict.view 与缺料页 access。
    'upgrade-r077-planning-bizdict-shortage': AuthzUpgradeR077PlanningBizDictShortage,
    // 给仓管与车间补 items.view（只读一项），可单独跑、可重跑。
    'upgrade-r077-item-view': AuthzUpgradeR077ItemView,
    // 2026-11-30 界面审计：给四个近期变更读者补 items.view，可单独跑、可重跑。
    'upgrade-r067-process-doc-changes-item-view': AuthzUpgradeR067ProcessDocChangesItemView,
    // 2026-11-30 界面审计：给质量员补派单规则表的 fqc.view 窄读，可单独跑、可重跑。
    'upgrade-r003-quality-inspector-routing-rules': AuthzUpgradeR003QualityInspectorRoutingRules,
    // 2026-11-30 夜间复核：质量主管存量查看授权缺派单规则范围，补一条窄读。
    'upgrade-r003-quality-manager-routing-rules': AuthzUpgradeR003QualityManagerRoutingRules,
    // 2026-11-30 界面审计：撤掉财务的销售退货页面入口，保留 financeView 窄读。
    'upgrade-r020-finance-sales-returns-page-revocation': AuthzUpgradeR020FinanceSalesReturnsPageRevocation,
  },
});

export default authzCli;
