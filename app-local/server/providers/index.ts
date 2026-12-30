import ApiKeysPolicyProvider from './api-keys-policy.js';
import SchedulerDrainProvider from './scheduler-drain.js';
import AppSettingsProvider from './app-settings.js';
import ApproverResolutionProvider from './approver-resolution.js';
import ApprovalNotificationsProvider from './approval-notifications.js';
import ApprovalTimeoutProvider from './approval-timeout.js';
import ApprovalsProvider from '../approvals-service.js';
import AuthorizationResourcesProvider from './authorization-resources.js';
import BizDictProvider from './biz-dict.js';
import CodesProvider from './codes.js';
import ContactRecordsProvider from './contact-records.js';
import SupplierQuotationsProvider from './supplier-quotations.js';
import SalesGoalsProvider from './sales-goals.js';
import DocFileCleanupProvider from './doc-file-cleanup.js';
import DocFilesProvider from './doc-files.js';
import DocPrintProvider from './doc-print.js';
import DepartmentMutationsProvider from './department-mutations.js';
import DepartmentProvider from './departments.js';
import DevToolsGuardProvider from './dev-tools-guard.js';
import SelfSignUpNoticeProvider from './self-sign-up-notice.js';
import DocumentCorrectionsProvider from './document-corrections.js';
import EmployeesProvider from './employee-service.js';
import FinanceProvider from './finance.js';
import ReconciliationProvider from './reconciliation.js';
import ReportEngineProvider from './report-engine.js';
import EmployeeMutationsProvider from './employees.js';
import FeedbackReminderProvider from './feedback-reminder.js';
import FeedbackFileCleanupProvider from './feedback-file-cleanup.js';
import ImportToolProvider from './import-tool.js';
import InventoryProvider from './inventory.js';
import StockDetailProvider from './stock-detail.js';
import StockReportsProvider from './stock-reports.js';
import ItemsProvider from './items.js';
import BomsProvider from './boms.js';
import BomExplodeProvider from './bom-explode.js';
import UnitCostProvider from './unit-cost.js';
import MaterialShortageProvider from './material-shortage.js';
import ProcessDocumentsProvider from './process-documents.js';
import ProcessDocumentNotificationsProvider from './process-document-notifications.js';
import IqcProvider from './iqc.js';
import WorkOrderFqcReceiveProvider from './fqc-receive.js';
import HomeStatsProvider from './home-stats.js';
import KnowledgeAccessProvider from './knowledge-access.js';
import LabelTemplatesProvider from './label-templates.js';
import LifecycleProvider from './lifecycles.js';
import MesSettingsProvider from './mes-settings.js';
import ProductionOrdersProvider from './production-orders.js';
import WorkReportsProvider from './work-reports.js';
import ProductUnitsProvider from './product-units.js';
import ProductionMaterialsProvider from './production-materials.js';
import ProductionDashboardProvider from './production-dashboard.js';
import NotificationManagementProvider from './notification-management.js';
import OperationLogProvider from './operation-logs.js';
import OrdersProvider from './orders.js';
import PurchaseRequestsProvider from './purchase-requests.js';
import QuotationsProvider from './quotations.js';
import QuotationConfigsProvider from './quotation-configs.js';
import FinanceRequestsProvider from './finance-requests.js';
import OrderLedgerProvider from './order-ledger.js';
import OrderReviewsProvider from './order-reviews.js';
import PartnersProvider from './partners.js';
import PartyProfilesProvider from './party-profiles.js';
import QualityDraftingProvider from './quality-drafting.js';
import QualityAskProvider from './quality-ask.js';
import QualityModelGatewayProvider from './quality-model-gateway.js';
import QualityScreeningProvider from './quality-screening.js';
import QualitySourceDocProvider from './quality-source-doc.js';
import ShiftsProvider from './shifts.js';
import StaffBaselineProvider from './staff-baseline.js';
import StocktakingProvider from './stocktaking.js';
import TransferProvider from './transfer.js';
import ReturnsProvider from './returns.js';
import OutsourcingProvider from './outsourcing.js';
import SubmissionProvider from './submission.js';
import TicketNotificationsProvider from './ticket-notifications.js';
import WechatGroupsProvider from './wechat-groups.js';
import type { ApplicationServiceProviderConstructor } from '@nocobase/app-server/application';

const serviceProviders: readonly ApplicationServiceProviderConstructor[] = [
  // R-037 / R-073：生产常驻的启动守卫，排在最前面 —— 开发工具的开关在非开发环境写了开启，
  // 别的提供者还没启动就先失败。
  DevToolsGuardProvider,
  // 生产环境显式打开自助注册时留一行启动提示；默认关闭时不发声。
  SelfSignUpNoticeProvider,
  SubmissionProvider,
  // R-016：统一发号器，内部服务；没有页面与端点，顺序无关。
  CodesProvider,
  // R-071 第 3 条：客户联系记录的读写服务。
  ContactRecordsProvider,
  // R-071 条目 10 / R-015：供应商报价的读写服务；发号器与附件层同上，顺序无关。
  SupplierQuotationsProvider,
  // R-086 第 8 条：销售目标与流程的读写服务，顺序无关。
  SalesGoalsProvider,
  // R-080 一期第二片：审批人解析的共享服务；请购与更正申请共用，顺序无关。
  ApproverResolutionProvider,
  // R-080 一期第二片：更正申请读写服务；审批终态回写挂在 lifecycle 回调上，顺序无关。
  DocumentCorrectionsProvider,
  // R-021 加片：单据附件的盘存储与绑定服务；无调用方时也能被容器解析。
  DocFilesProvider,
  // R-008 追加：doc_files 未绑定文件的每日清理。
  DocFileCleanupProvider,
  // R-076：打印数据与痕迹的只读/追加服务；无调用方时也能被容器解析。
  DocPrintProvider,
  // R019-07：标签模板的读写服务；无调用方时也能被容器解析。
  LabelTemplatesProvider,
  // R-026：七天提醒，进程内每天一次的扫单任务。
  FeedbackReminderProvider,
  // R-008 S3：未挂单文件清理，进程内每天一次的扫描任务。
  FeedbackFileCleanupProvider,
  DepartmentProvider,
  DepartmentMutationsProvider,
  // R-011：读服务、内部服务与写服务。放在用户管理服务之后由容器按需解析，顺序无关。
  EmployeesProvider,
  // R-065：支出与到票的读写服务；登记顺序无关。
  FinanceProvider,
  // R-065 复刻波 2：收入、开票与应收应付对账的读写服务；登记顺序无关。
  ReconciliationProvider,
  // R-078：报表取数与裁列服务；依赖上面各单据读服务，登记顺序无关。
  ReportEngineProvider,
  EmployeeMutationsProvider,
  // R-025：内部只读服务、HTTP 读服务与写服务。无调用方时也能被容器解析。
  ShiftsProvider,
  // R-014：往来单位的读服务与写服务；发号器由 CodesProvider 提供，顺序无关。
  PartnersProvider,
  // R-096 第二片：客户与供应商两组新端点的读写服务；发号器与员工服务同上。
  PartyProfilesProvider,
  // R-019：物料、单位、分类的读服务与写服务；发号器由 CodesProvider 提供。
  ItemsProvider,
  // R-019 波 2：BOM 读写、版本选取与唯一的递归展开服务；登记顺序无关。
  BomsProvider,
  BomExplodeProvider,
  // R-133：报价单、现查端点与 BOM 详情共用的单件估算成本服务。
  UnitCostProvider,
  // R-019 波 3 加片二：缺料查询读写、需求计算与转请购；登记顺序无关。
  MaterialShortageProvider,
  // R-067 第一片：工艺文件的读写服务与站内通知；依赖附件层与人员查询，顺序无关。
  ProcessDocumentsProvider,
  ProcessDocumentNotificationsProvider,
  // R-020：仓库、单据、现存量与流水的读服务与写服务；过账在写服务里取行锁。
  InventoryProvider,
  // R-020 复刻补齐第二批：库存明细查询，六类口径读时算；依赖 BOM 展开，顺序无关。
  StockDetailProvider,
  // RS-INV-029/030：批次与呆滞料的只读查询服务；零表结构变更，顺序无关。
  StockReportsProvider,
  // R-070：采购检验单的读写服务；入库挂点在库存写服务里按需调用，顺序无关。
  IqcProvider,
  // R-020 波 1：盘点与调拨复用库存过账，登记顺序无关。
  StocktakingProvider,
  TransferProvider,
  // R-020 波 2：退货单复用库存过账，登记顺序无关。
  ReturnsProvider,
  // R-094 第一片：整单委外；生成出入库草稿复用库存写服务，登记顺序无关。
  OutsourcingProvider,
  // R-068：导入工具，进程内令牌 + 三步端点共用的写服务；无页面资源、无种子。
  ImportToolProvider,
  // R-021/R-022：订单读写服务；生成单据复用库存写服务，回写由 order-progress 挂在过账事务里。
  OrdersProvider,
  // R-021 波 1 加片：请购单读写服务；submit 建审批单，终态回写挂在 lifecycle 回调上。
  PurchaseRequestsProvider,
  // R-022 复刻波 1：报价单读写服务；转单复用 OrdersProvider 的建单服务。顺序无关。
  QuotationsProvider,
  // R-022 复刻补齐第 7 条：报价参数与公式的读写服务；复用附件服务。顺序无关。
  QuotationConfigsProvider,
  // R-066：请款单读写服务；submit 建审批单，终态回写挂在 lifecycle 回调上。
  FinanceRequestsProvider,
  // R-072：业务字典的读服务与写服务；assertActiveCodes 供各单据片共用。无调用方时也可解析。
  BizDictProvider,
  // RS-SET-025 / 026：全局设置（提醒天数、业务通知规则）的读写服务。顺序无关。
  AppSettingsProvider,
  // R-086 复刻补齐（RS-HOM-001）：首页统计卡的只读合计；无表、无迁移，顺序无关。
  HomeStatsProvider,
  // R-023 W3-1：基础设置的读写服务；发号器复用 CodesProvider，顺序无关。
  MesSettingsProvider,
  // R-023 W3-3/4：工单与报工读写服务；复用发号器、BOM 版本服务与员工服务，顺序无关。
  ProductionOrdersProvider,
  WorkReportsProvider,
  // R-099：一步完工检验并入库；复用检验单与库存写服务，顺序无关。
  WorkOrderFqcReceiveProvider,
  // R-001 S1：群客户对应表与变更记录的读写服务；顺序无关。
  WechatGroupsProvider,
  // R-092：单台码与两个扫码入口的服务；依赖发号器与员工只读服务，登记顺序无关。
  ProductUnitsProvider,
  // R-020 复刻波 3：领料、退料与完工入库复用库存过账和发号器，登记顺序无关。
  ProductionMaterialsProvider,
  // R-091：看板只读聚合服务；唯一的聚合实现，登记顺序无关。
  ProductionDashboardProvider,
  // R-064：订单评审的读写服务与总台账的只读投影；无调用方时也能被容器解析。
  OrderReviewsProvider,
  OrderLedgerProvider,
  AuthorizationResourcesProvider,
  NotificationManagementProvider,
  // R-079：操作记录的只读服务（写由各端点在事务内调 recordOperation）；无调用方时也可解析。
  OperationLogProvider,
  QualityScreeningProvider,
  // R-003：质量工单只读来源单据的窄查询；无状态，登记顺序无关。
  QualitySourceDocProvider,
  // R-002：代填服务与它的模型网关。开关默认关着；关着的时候代填不碰网关。
  QualityModelGatewayProvider,
  QualityDraftingProvider,
  // R-004：问答服务（两个内部聚合与两步模型环）。网关与 R-002 共用同一个令牌。
  QualityAskProvider,
  // R-002：知识库的空间与访问解析器。知识库插件问它「这个读者在这个空间里能做什么」。
  KnowledgeAccessProvider,
  // R-003 S5：唯一的 lifecycle 运行时（R-017 未落地，由本片带上）。
  LifecycleProvider,
  // R-017 M3：审批端点共用的业务服务；单一 lifecycle 运行时已在上面登记。
  ApprovalsProvider,
  // R-003 S8：五张站内通知模板，效果在流转/派单提交之后才发。
  TicketNotificationsProvider,
  ApprovalNotificationsProvider,
  // R-017 M4：进程内每小时扫一次任务级超时、流程级触发器与效果记录清理。
  ApprovalTimeoutProvider,
  // R-026：建「人」的账号时指派基线角色 staff。开发工具的演示账户也是建人：它们在主组合之后才登记
  // （见 `server/embedded.ts` 的开发环境入口），所以自然排在这一项后面。
  StaffBaselineProvider,
  ApiKeysPolicyProvider,
  // R034-01：登记在最后，反序关闭时最先 drain 调度器，数据库连接池还活着。
  SchedulerDrainProvider,
];

export default serviceProviders;
