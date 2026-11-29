import type { FeedbackItem } from '../../server/dev-tools/feedback.js';

/** 用户倾向画像 夹具：四路信号各几条，样本少的维度、打不出维度的信号与纠正各一条。 */

export { FIXTURE_REGISTRY } from './feedback.js';

function feedback(
  id: string,
  overrides: Partial<FeedbackItem> = {},
): FeedbackItem {
  return {
    id,
    at: '2026-11-28T01:00:00+08:00',
    route: '/items',
    target: { kind: 'registry', registryId: 'items' },
    text: '物料页面的一条反馈',
    kinds: [],
    severe: false,
    screenshot: null,
    status: 'new',
    ref: '',
    note: '',
    notes: [],
    updatedAt: '2026-11-28T01:00:00+08:00',
    ...overrides,
  };
}

export const FIXTURE_FEEDBACKS: readonly FeedbackItem[] = [
  feedback('FB-001', {
    text: '物料列表的命名不清楚',
    kinds: ['copy'],
    severe: true,
  }),
  feedback('FB-002', {
    text: '权限要不要放宽给部门主管',
    kinds: ['missing'],
    target: { kind: 'registry', registryId: 'partners' },
  }),
  feedback('FB-003', {
    text: '伙伴详情的数字算错了',
    kinds: ['data'],
    status: 'wontfix',
    note: '不修，设计如此',
    target: { kind: 'registry', registryId: 'partners' },
  }),
  feedback('FB-004', {
    text: '这里没问题，明确认可',
    status: 'accepted',
    note: '明确认可，做得好',
  }),
  feedback('FB-005', {
    text: '列表打开很慢，操作不顺',
    kinds: ['flow'],
    status: 'fixed',
  }),
];

export interface FixtureQuestion {
  readonly id: string;
  readonly topic: string;
  readonly question: string;
  readonly default: string;
  readonly options?: readonly string[];
  readonly source: string;
}

export const FIXTURE_QUESTIONS: readonly FixtureQuestion[] = [
  {
    id: 'PERM01',
    topic: 'TOPIC-PERM',
    question: '客户信息列要不要放宽给部门主管',
    default: '不放宽。',
    options: ['不放宽（默认）', '放宽给部门主管', '其他'],
    source: 'fixture',
  },
  {
    id: 'SCOPE01',
    topic: 'TOPIC-SCOPE',
    question: '供应商准入要不要走审批',
    default: '只记申请与决定。',
    options: ['只记申请与决定（默认）', '接审批', '其他'],
    source: 'fixture',
  },
  {
    id: 'RET01',
    topic: 'TOPIC-RET',
    question: '操作记录保留多久',
    default: '不设期限。',
    source: 'fixture',
  },
  {
    id: 'NOMAP01',
    topic: 'TOPIC-OTHER',
    question: '一件没有映射的杂事',
    default: '不做。',
    options: ['不做（默认）', '做', '其他'],
    source: 'fixture',
  },
];

export const FIXTURE_ANSWERS: Readonly<Record<string, string>> = {
  PERM01: '不放宽（默认）',
  SCOPE01: '接审批',
  RET01: '保留 30 天',
  NOMAP01: '其他',
};

export const FIXTURE_DIMENSION_MAP = {
  questions: { PERM01: 'permission', SCOPE01: 'scope' },
  topics: {},
  prefixes: { RET: 'retention' },
} as const;

export const FIXTURE_LEDGER = `# 用户反馈台账

## 台账

| 编号 | 日期 | 原话 | 类型 | 去处 | 复盘主因 | 处置 | 责任 | 状态 |
|---|---|---|---|---|---|---|---|---|
| F-101 | 2026-11-28 | 权限要放宽 | \`纠偏\` | R-026 | 把权限放宽给部门主管的判断错了 | 改默认 | 主会话 | 已落地 |
| F-102 | 2026-11-28 | 文案不对 | \`bug\` | 列表页 | 命名与文案没核过 | 修文案 | 实现者 | 已修复 |
| F-103 | 2026-11-28 | 暂不请律师 | \`解答\` | R-001 | 规则本身没有 | 答复 | 主会话 | 已答复 |
`;

export const FIXTURE_CHANGE_RECORDS = [
  {
    path: 'wiki/项目决策/需求/需求设计/R-017.md',
    text: `- **2026-11-28T09:00:00+08:00** 依据用户补充：审批与流程的严格度要再放宽一点。`,
  },
  {
    path: 'wiki/项目决策/需求/需求设计/R-025.md',
    text: `- **2026-11-28T10:00:00+08:00** 被用户推翻：先规划后实现的判断改了。`,
  },
  {
    path: 'wiki/项目决策/需求/需求设计/R-030.md',
    text: `- **2026-11-28T11:00:00+08:00** 依据用户补充：一件没有维度的事。`,
  },
] as const;

/** 结论翻转的夹具：四条接受默认（样本不足）加一条纠正（推翻）＝五条、结论变化。 */
export const FOUR_ACCEPTED_SIGNALS = [
  {
    id: 'FB-A',
    source: 'feedback',
    dimension: 'naming',
    direction: 'accepted',
    text: '认可命名',
  },
  {
    id: 'FB-B',
    source: 'feedback',
    dimension: 'naming',
    direction: 'accepted',
    text: '认可命名',
  },
  {
    id: 'FB-C',
    source: 'feedback',
    dimension: 'naming',
    direction: 'accepted',
    text: '认可命名',
  },
  {
    id: 'FB-D',
    source: 'feedback',
    dimension: 'naming',
    direction: 'accepted',
    text: '认可命名',
  },
] as const;
