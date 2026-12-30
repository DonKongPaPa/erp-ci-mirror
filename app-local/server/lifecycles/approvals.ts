import {
  defineLifecycle,
  type EffectContext,
  type EnterStateHook,
  type JsonObject,
  type Lifecycle,
  type LifecycleRecord,
} from '@nocobase/lifecycle';

/**
 * R-017 S3：审批单的 lifecycle 定义。全应用只有这一个通用定义，
 * 具体「走哪条链、谁审」由 `workflowKey` 指向的代码定义与节点计划决定。
 *
 * 状态住在 approvals 自己的 `status` 列；`lifecycleDefinition` 存定义的 name，
 * 不存状态（R-017.md 2026-11-24 修订①）。三列都用框架默认名：
 * `statusChangedAt` / `lifecycleVersion`（definition.d.ts 的默认值正好一致）。
 *
 * 结论转移（approve/reject/sendBack）与过程转移（process/delegate/addSign）
 * 都是服务端在数票后触发的，所以 manual:false：标准路由不给按钮，页面只从
 * 详情端点拿到可用动作。转交与加签是版本号前进的自转移，起点含 processing
 * 时终点仍是 processing（R-017.md「转交与加签」一节）。
 *
 * `route` 只用于多目标状态：不指定节点的退回进终态 returned，申请人改完重提
 * 开新轮次；指定节点时同一轮回到 processing 重开那个节点的任务。审批链多一级
 * 不是 route 的事，由 approvals-engine 的节点计划算（设计 2026-11-24 第二次更正）。
 */
export const APPROVAL_STATUSES = [
  'draft',
  'submitted',
  'processing',
  'approved',
  'rejected',
  'returned',
  'aborted',
] as const;

export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export interface Approval extends LifecycleRecord {
  readonly status: ApprovalStatus;
  readonly workflowKey: string;
  readonly applicantId: string;
  readonly currentRound: number;
}

export interface ApprovalParameters {
  /** 金额严格大于它才走多一级的那条链；由宿主在注册时覆盖。 */
  readonly extraApprovalThreshold: number;
  /** 流程级超时：在同一状态停留超过这个毫秒数就催办。 */
  readonly processTimeoutMs: number;
}

/** 效果在转移提交之后才拿到服务；测试工具没有注入服务时效果直接跳过。 */
export interface ApprovalServices {
  notifyApproval(event: {
    readonly kind: 'submit' | 'approve' | 'reject' | 'sendBack' | 'reminder';
    readonly approvalId: string;
    readonly workflowKey: string;
    readonly applicantId: string;
    readonly version: number;
    readonly collectionName?: string;
    readonly dataKey?: string;
  }): Promise<boolean>;
  /**
   * R-066：请款单终态回写；没有注入服务时跳过，重复终态由业务侧条件更新挡住。
   */
  syncFinanceRequest?(event: {
    readonly approvalId: string;
    readonly collectionName: string;
    readonly dataKey: string;
    readonly status: 'approved' | 'rejected';
    readonly transactionHandle: unknown;
  }): Promise<void>;
  /**
   * R-021 波 1 加片：请购单终态回写；没有注入服务时跳过。
   */
  syncPurchaseRequest?(event: {
    readonly approvalId: string;
    readonly collectionName: string;
    readonly dataKey: string;
    readonly status: 'approved' | 'rejected';
    readonly transactionHandle: unknown;
  }): Promise<void>;
  /**
   * R-080 一期第二片：更正申请的终态回写；没有注入服务时跳过。
   * 三种终态都写申请状态；只有 approved 追加一条 `correct` 操作记录。
   */
  syncDocumentCorrection?(event: {
    readonly approvalId: string;
    readonly collectionName: string;
    readonly dataKey: string;
    readonly status: 'approved' | 'rejected' | 'returned';
    readonly transactionHandle: unknown;
  }): Promise<void>;
  /**
   * R-119 第二片：手工其他出库单的审批终态留痕；业务表不加状态，只在转移事务里
   * 给业务单追加一条审批通过 / 驳回的操作记录。
   */
  syncStockDocApproval?(event: {
    readonly approvalId: string;
    readonly collectionName: string;
    readonly dataKey: string;
    readonly status: 'approved' | 'rejected' | 'returned';
    readonly actorId: string;
    readonly transactionHandle: unknown;
  }): Promise<void>;
}

export interface ApprovalTypes {
  record: Approval;
  state: ApprovalStatus;
  parameters: ApprovalParameters;
  services: ApprovalServices;
}

const hasNodeKey = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** 提交之后才跑的通知效果；幂等键由通知服务按事件与版本算。 */
const notifyEffect = (
  kind: 'submit' | 'approve' | 'reject' | 'sendBack' | 'reminder',
) => ({
  name: `approval-notify-${kind}`,
  run: ({ record, services }: EffectContext<ApprovalTypes>) => {
    const notify = (services as Partial<ApprovalServices> | undefined)?.notifyApproval;
    if (!notify) return false;
    const input = record as unknown as JsonObject & {
      id: string;
      workflowKey: string;
      applicantId: string;
      collectionName?: string;
      dataKey?: string;
      lifecycleVersion?: number;
    };
    return notify({
      kind,
      approvalId: String(input.id),
      workflowKey: String(input.workflowKey),
      applicantId: String(input.applicantId),
      version: Number(input.lifecycleVersion ?? 0),
      collectionName:
        typeof input.collectionName === 'string' ? input.collectionName : undefined,
      dataKey: typeof input.dataKey === 'string' ? input.dataKey : undefined,
    });
  },
});

/**
 * R-021 波 1 加片：审批终态与业务单据状态在同一事务里推进（R-017「对照官方 3.x」修订）。
 * 只认请购单工作流的审批单；其它单据与测试工具没有注入回调时什么都不做。
 * 重复进入同一终态由业务侧的条件更新挡住，不写第二次。
 */
const writeBackBusinessState = (
  approvalStatus: 'approved' | 'rejected' | 'returned',
  status: 'approved' | 'rejected',
): EnterStateHook<ApprovalTypes> =>
  async ({ record, services, tx }) => {
    if (record.status !== approvalStatus) return;
    if (
      record.workflowKey !== 'purchase_request' ||
      record.collectionName !== 'purchaseRequests'
    ) {
      return;
    }
    const sync = (services as Partial<ApprovalServices> | undefined)?.syncPurchaseRequest;
    if (sync === undefined) return;
    await sync({
      approvalId: String(record.id),
      collectionName: String(record.collectionName),
      dataKey: String(record.dataKey),
      status,
      transactionHandle: tx.handle,
    });
  };

/**
 * R-066：请款单与报销单的终态回写，同样在转移事务里完成；只认 finance_request
 * 工作流。重复终态由业务侧条件更新挡住。
 */
const writeBackFinanceRequest = (
  approvalStatus: 'approved' | 'rejected' | 'returned',
  status: 'approved' | 'rejected',
): EnterStateHook<ApprovalTypes> =>
  async ({ record, services, tx }) => {
    if (record.status !== approvalStatus) return;
    if (
      record.workflowKey !== 'finance_request' ||
      record.collectionName !== 'financeRequestDocs'
    ) {
      return;
    }
    const sync = (services as Partial<ApprovalServices> | undefined)?.syncFinanceRequest;
    if (sync === undefined) return;
    await sync({
      approvalId: String(record.id),
      collectionName: String(record.collectionName),
      dataKey: String(record.dataKey),
      status,
      transactionHandle: tx.handle,
    });
  };

/**
 * R-080 一期第二片：更正申请的终态回写，只认 document_correction 工作流。
 * 与请购/请款一样在状态转移的同一个事务里执行；业务侧用「审批单号 + requested」
 * 的条件更新保证只写一次，通过时另经 recordOperation 追加一条 correct 记录。
 */
const writeBackDocumentCorrection = (
  approvalStatus: 'approved' | 'rejected' | 'returned',
): EnterStateHook<ApprovalTypes> =>
  async ({ record, services, tx }) => {
    if (record.status !== approvalStatus) return;
    if (
      record.workflowKey !== 'document_correction' ||
      record.collectionName !== 'documentCorrections'
    ) {
      return;
    }
    const sync = (services as Partial<ApprovalServices> | undefined)?.syncDocumentCorrection;
    if (sync === undefined) return;
    await sync({
      approvalId: String(record.id),
      collectionName: String(record.collectionName),
      dataKey: String(record.dataKey),
      status: approvalStatus,
      transactionHandle: tx.handle,
    });
  };

/**
 * R-119 第二片：手工新建的其他出库审批终态。只认 stock_doc_other_out 工作流；
 * 库存单据表不加状态，业务侧在审批转移的同一事务里补一条操作记录。
 */
const writeBackStockDocApproval = (
  approvalStatus: 'approved' | 'rejected' | 'returned',
): EnterStateHook<ApprovalTypes> =>
  async ({ record, services, tx, actor }) => {
    if (record.status !== approvalStatus) return;
    if (
      record.workflowKey !== 'stock_doc_other_out' ||
      record.collectionName !== 'stockDocs'
    ) {
      return;
    }
    const sync = (services as Partial<ApprovalServices> | undefined)?.syncStockDocApproval;
    if (sync === undefined) return;
    await sync({
      approvalId: String(record.id),
      collectionName: String(record.collectionName),
      dataKey: String(record.dataKey),
      status: approvalStatus,
      actorId: String(actor.id),
      transactionHandle: tx.handle,
    });
  };

export const approvalsLifecycle: Lifecycle<ApprovalTypes> =
  defineLifecycle<ApprovalTypes>({
    name: 'approvals',
    key: 'approvals',
    version: 1,
    definitionField: 'lifecycleDefinition',
    stateField: 'status',
    changedAtField: 'statusChangedAt',
    versionField: 'lifecycleVersion',
    initial: 'draft',
    parameters: {
      extraApprovalThreshold: 100,
      processTimeoutMs: 24 * 60 * 60 * 1000,
    },
    states: [
      'draft',
      'submitted',
      'processing',
      'returned',
      { name: 'approved', final: true },
      { name: 'rejected', final: true },
      { name: 'aborted', final: true },
    ],
    transitions: {
      submit: {
        from: ['draft', 'returned'],
        to: 'submitted',
        // 退回重提是新一轮；第一次提交把 0 推进到 1。
        set: ({ record }) => ({
          currentRound: (Number(record.currentRound) || 0) + 1,
        }),
        effects: [notifyEffect('submit')],
      },
      process: { from: 'submitted', to: 'processing', manual: false },
      delegate: {
        from: ['submitted', 'processing'],
        to: 'processing',
        manual: false,
      },
      addSign: {
        from: ['submitted', 'processing'],
        to: 'processing',
        manual: false,
      },
      approve: {
        from: ['submitted', 'processing'],
        to: 'approved',
        manual: false,
        effects: [notifyEffect('approve')],
      },
      reject: {
        from: ['submitted', 'processing'],
        to: 'rejected',
        manual: false,
        effects: [notifyEffect('reject')],
      },
      sendBack: {
        from: ['submitted', 'processing'],
        to: ['returned', 'processing'],
        route: ({ input }) =>
          hasNodeKey(input.returnToNodeKey) ? 'processing' : 'returned',
        manual: false,
        effects: [notifyEffect('sendBack')],
      },
      // 流程级超时催办：原地自转移，版本前进、状态不变，可以反复催。
      remind: {
        from: ['submitted', 'processing'],
        to: ['submitted', 'processing'],
        route: ({ record }) => record.status,
        manual: false,
        effects: [notifyEffect('reminder')],
      },
      withdraw: { from: 'submitted', to: 'draft' },
      abort: { from: ['draft', 'submitted', 'processing'], to: 'aborted' },
    },
    // 四处应用回调（R-021 请购单、R-066 请款单、R-080 更正申请、R-119 其他出库）：终态在转移事务里写回。
    onEnterState: {
      approved: [
        writeBackBusinessState('approved', 'approved'),
        writeBackFinanceRequest('approved', 'approved'),
        writeBackDocumentCorrection('approved'),
        writeBackStockDocApproval('approved'),
      ],
      rejected: [
        writeBackBusinessState('rejected', 'rejected'),
        writeBackFinanceRequest('rejected', 'rejected'),
        writeBackDocumentCorrection('rejected'),
        writeBackStockDocApproval('rejected'),
      ],
      // 退回是可改后重提的驳回：请购/请款业务单据进 rejected；更正申请保留 returned。
      returned: [
        writeBackBusinessState('returned', 'rejected'),
        writeBackFinanceRequest('returned', 'rejected'),
        writeBackDocumentCorrection('returned'),
        writeBackStockDocApproval('returned'),
      ],
    },
    // 触发器由定时 sweep 执行；只找在 submitted/processing 停留够久的单。
    triggers: {
      remindIdle: {
        transition: 'remind',
        when: ['submitted', 'processing'],
        after: ({ processTimeoutMs }) => processTimeoutMs,
        batchSize: 50,
      },
    },
  });
