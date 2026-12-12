import type {
  FeedbackItem,
  FeedbackState,
} from '../../server/dev-tools/feedback.js';

/** R-087 夹具：五种状态各一条、一种带截图、两条不同定位方式。 */
export const FIXTURE_ITEMS: readonly FeedbackItem[] = [
  {
    id: 'FB-001',
    at: '2026-11-28T01:00:00+08:00',
    route: '/items',
    target: { kind: 'page', route: '/items' },
    text: '物料列表打开很慢，等了五秒',
    kinds: ['flow'],
    severe: false,
    screenshot: null,
    status: 'new',
    ref: '',
    note: '',
    notes: [],
    updatedAt: '2026-11-28T01:00:00+08:00',
  },
  {
    id: 'FB-002',
    at: '2026-11-28T02:00:00+08:00',
    route: '/items',
    target: {
      kind: 'element',
      text: '新建物料',
      locator: '[data-testid="item-new"]',
      source: 'client/pages/items/index.tsx:12',
    },
    text: '新建物料的按钮文案不全',
    kinds: ['copy'],
    severe: false,
    screenshot: 'att-002',
    status: 'accepted',
    ref: '#400',
    note: '在改',
    notes: [{ text: '已确认文案', at: '2026-11-28T02:30:00+08:00' }],
    updatedAt: '2026-11-28T02:30:00+08:00',
  },
  {
    id: 'FB-003',
    at: '2026-11-28T03:00:00+08:00',
    route: '/customers',
    target: { kind: 'registry', registryId: 'RS-CUS-001' },
    text: '伙伴详情的联系人页签数字算错了',
    kinds: ['data'],
    severe: true,
    screenshot: null,
    status: 'fixed',
    ref: '#401',
    note: '已修',
    notes: [],
    updatedAt: '2026-11-28T04:00:00+08:00',
  },
  {
    id: 'FB-004',
    at: '2026-11-28T05:00:00+08:00',
    route: '/quality',
    target: { kind: 'page', route: '/quality' },
    text: '这里不需要导出按钮',
    kinds: ['other'],
    severe: false,
    screenshot: null,
    status: 'wontfix',
    ref: '设计如此',
    note: '不修',
    notes: [],
    updatedAt: '2026-11-28T05:30:00+08:00',
  },
  {
    id: 'FB-005',
    at: '2026-11-28T06:00:00+08:00',
    route: '/items',
    target: { kind: 'registry', registryId: 'RS-ITM-001' },
    text: '和 FB-003 是同一个问题',
    kinds: ['duplicate'],
    severe: false,
    screenshot: null,
    status: 'duplicate',
    ref: 'FB-003',
    note: '重复',
    notes: [],
    updatedAt: '2026-11-28T06:30:00+08:00',
  },
];

export const FIXTURE_STATE: FeedbackState = {
  items: FIXTURE_ITEMS,
  seen: { 'RS-SAL-001': '2026-11-28T07:00:00+08:00' },
};

/** feature-registry.json 的形状：脚本与项目守门仍读它，页面不再用它。 */
export const FIXTURE_REGISTRY = [
  {
    id: 'items',
    module: '主数据',
    page: 'items',
    feature: '页面主体',
    route: '/items',
    source: 'client/pages/items/index.tsx',
    status: 'unfeedbacked',
    betaAt: '',
  },
  {
    id: 'customers',
    module: '人力与伙伴',
    page: 'customers',
    feature: '页面主体',
    route: '/customers',
    source: 'client/pages/customers/index.tsx',
    status: 'unfeedbacked',
    betaAt: '',
  },
  {
    id: 'shifts',
    module: '人力与伙伴',
    page: 'shifts',
    feature: '页面主体',
    route: '/shifts',
    source: 'client/pages/shifts/index.tsx',
    status: 'unfeedbacked',
    betaAt: '',
  },
] as const;

/** acceptance-checklist.json 的形状：每条都有 criteria 与 links，页面按 RS- 编号显示。 */
export const FIXTURE_CHECKLIST = [
  {
    id: 'RS-CUS-001',
    domain: 'CUS',
    name: '客户列表按来源筛选（销售 第 2 条）',
    lane: '无（列表仅搜索框）',
    status: '已实现',
    criteria:
      '①列表筛选面板出现「来源」项；②选定某来源后列表只显示该来源客户；③客户列表出现「来源」列。',
    verdict: '验收通过',
    links: [{ title: '打开 /customers', url: '/customers' }],
  },
  {
    id: 'RS-ITM-001',
    domain: 'ITM',
    name: '物料列表按名称搜索',
    lane: 'app-local/client/pages/items/index.tsx',
    status: '已实现',
    criteria: '①列表搜索框按名称过滤；②输入后只显示命中的物料；③清空搜索恢复全部。',
    verdict: '待验收',
    links: [{ title: '打开 /items', url: '/items' }],
  },
  {
    id: 'RS-SAL-001',
    domain: 'SAL',
    name: '销售订单按客户筛选',
    lane: '无',
    status: '部分',
    criteria: '①筛选面板出现「客户」项；②选定客户后列表收窄；③列表显示客户名称。',
    verdict: '待验收',
    links: [{ title: '打开 /sales-orders', url: '/sales-orders' }],
  },
  {
    id: 'RS-STK-001',
    domain: 'INV',
    name: '库存列表按仓库筛选',
    lane: 'app-local/client/pages/stock/index.tsx',
    status: '已实现',
    criteria: '①筛选面板出现「仓库」项；②选定仓库后列表只显示该仓库库存。',
    verdict: '待验收',
    links: [{ title: '打开 /stock', url: '/stock' }],
  },
] as const;

/** 客户端防御性夹具：真实清单每条都有链接，这里专门造一条没有的验证如实显示。 */
export const FIXTURE_NO_LINK_ROW = {
  id: 'RS-HOM-001',
  domain: 'HOM',
  name: '首页提醒清单',
  lane: '无',
  status: '未做',
  criteria: '①首页出现提醒清单区块；②无提醒时显示空态。',
  verdict: '待验收',
  links: [],
} as const;

export const FIXTURE_TEXT = '物料列表打开很慢';
