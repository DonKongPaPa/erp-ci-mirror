/**
 * 待验收事项的清单编译与本机状态校验：唯一一份实现（纯 .mjs，Node 24 可直接加载）。
 *
 * 三处共用：`scripts/dev/compile-acceptance.mjs`（把入库 markdown 编成 JSON）、服务端
 * `acceptance.ts`（逐条验清单与状态）、`tests/project/dev-acceptance-checklist.test.ts`
 * （固定输入产出固定条数）。规则只改这里。
 */

export const ACCEPTANCE_VERDICTS = ['待验收', '验收通过', '验收不通过'];
export const USER_VERDICTS = ['pass', 'fail'];
const ACCEPTANCE_ID = /^RS-([A-Z]{3})-(\d{3})$/u;
const MAX_NOTE_LENGTH = 2000;

/**
 * 域默认入口。落点列写「无」或只有服务端路径时用这一行；路径 → 页面映射见 MODULE_LINKS。
 * 与 `scripts/release/build-dist.sh` 无关：这里只产出应用内路由，不写入任何产物。
 */
export const DOMAIN_LINKS = Object.freeze({
  CUS: Object.freeze({ title: '打开 /customers', url: '/customers' }),
  SAL: Object.freeze({ title: '打开 /sales-orders', url: '/sales-orders' }),
  PUR: Object.freeze({ title: '打开 /purchase-orders', url: '/purchase-orders' }),
  INV: Object.freeze({ title: '打开 /stock', url: '/stock' }),
  IQC: Object.freeze({ title: '打开 /inspections', url: '/inspections' }),
  ITM: Object.freeze({ title: '打开 /items', url: '/items' }),
  MFG: Object.freeze({ title: '打开 /work-orders', url: '/work-orders' }),
  FIN: Object.freeze({ title: '打开 /finance-requests', url: '/finance-requests' }),
  RPT: Object.freeze({ title: '打开 /reports', url: '/reports' }),
  SET: Object.freeze({ title: '打开 /biz-dict', url: '/biz-dict' }),
  HOM: Object.freeze({ title: '打开首页', url: '/' }),
});

/** 本应用落点列里出现的页面模块 → 应用内路由；订单模块由域决定，见 linkFor。 */
const MODULE_LINKS = Object.freeze({
  customers: '/customers',
  items: '/items',
  boms: '/boms',
  quotations: '/quotations',
  reports: '/reports',
  inspections: '/inspections',
  'inspection-results': '/inspection-results',
  stock: '/stock',
  'stock-docs': '/stock',
  stocktaking: '/stocktakings',
  suppliers: '/suppliers',
  'work-orders': '/work-orders',
  'work-reports': '/work-reports',
  mes: '/mes/operations',
  finance: '/finance-requests',
  'finance-requests': '/finance-requests',
  reconciliation: '/receivable-recons',
  settings: '/biz-dict',
  home: '/',
  approvals: '/approvals/tasks',
  'follow-ups': '/follow-ups',
  'contact-records': '/contact-records',
  'product-units': '/items',
  'order-ledger': '/order-ledger',
});

/** 从落点列解析出的一条链接；没有可认的页面路径就落回域默认入口。 */
export function linkFor(id, landing) {
  const domain = ACCEPTANCE_ID.exec(id)?.[1] ?? '';
  let url = DOMAIN_LINKS[domain]?.url ?? '';
  if (typeof landing === 'string') {
    const page = /app-local\/client\/pages\/([A-Za-z0-9-]+)\//u.exec(landing);
    const module = page?.[1] ?? '';
    if (module === 'orders') {
      url =
        domain === 'PUR'
          ? '/purchase-orders'
          : domain === 'INV'
            ? '/inbound-orders'
            : domain === 'RPT'
              ? '/order-ledger'
              : '/sales-orders';
    } else if (Object.hasOwn(MODULE_LINKS, module)) {
      url = MODULE_LINKS[module] ?? url;
    }
  }
  return Object.freeze({ title: url === '/' ? '打开首页' : `打开 ${url}`, url });
}

export class InvalidAcceptanceChecklist extends Error {
  constructor(detail) {
    super(`待验收清单不可用：${detail}`);
    this.name = 'InvalidAcceptanceChecklist';
  }
}

function cell(row, index) {
  return (row[index] ?? '').trim();
}

/**
 * 从 markdown 里编出验收清单：只认带「验收结论」列的九列表，「看不出（不进验收）」
 * 那一节是三列表，整节跳过。任何一行字段坏掉就抛错，绝不静默丢一条。
 */
export function parseChecklistMarkdown(raw) {
  if (typeof raw !== 'string') throw new InvalidAcceptanceChecklist('不是文本。');
  const rows = [];
  let inTable = false;
  for (const line of raw.split(/\r?\n/u)) {
    if (/^\|\s*编号\s*\|/u.test(line)) {
      inTable = line.includes('验收结论');
      continue;
    }
    if (!inTable || !line.startsWith('| RS-')) continue;
    const cells = line.split('|');
    if (cells.length !== 11) {
      throw new InvalidAcceptanceChecklist(`编号行的列数不对：${cell(cells, 1)}`);
    }
    const fields = cells.slice(1, -1).map((value) => value.trim());
    const [id, name, , landing, status, criteria, , , verdict] = fields;
    if (!ACCEPTANCE_ID.test(id ?? '')) {
      throw new InvalidAcceptanceChecklist(`编号不合格式：${id}`);
    }
    if (
      [name, landing, status, criteria, verdict].some(
        (value) => typeof value !== 'string' || value.length === 0,
      )
    ) {
      throw new InvalidAcceptanceChecklist(`${id} 缺字段。`);
    }
    if (!ACCEPTANCE_VERDICTS.includes(verdict)) {
      throw new InvalidAcceptanceChecklist(`${id} 的验收结论不在三个词里：${verdict}`);
    }
    rows.push(
      Object.freeze({
        id,
        domain: ACCEPTANCE_ID.exec(id)?.[1] ?? '',
        name,
        lane: landing,
        status,
        criteria,
        verdict,
        links: [linkFor(id, landing)],
      }),
    );
  }
  if (rows.length === 0) throw new InvalidAcceptanceChecklist('没有编出任何条目。');
  return rows;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** 入库 JSON 的逐条校验；与 markdown 编出的形状必须完全一致。 */
export function parseChecklist(raw) {
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new InvalidAcceptanceChecklist('不是合法的 JSON。');
  }
  if (!Array.isArray(parsed)) throw new InvalidAcceptanceChecklist('顶层不是数组。');
  const ids = new Set();
  return parsed.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new InvalidAcceptanceChecklist(`第 ${index + 1} 条不是对象。`);
    }
    const item = entry;
    if (
      !nonEmptyString(item.id) ||
      !ACCEPTANCE_ID.test(item.id) ||
      ids.has(item.id)
    ) {
      throw new InvalidAcceptanceChecklist(`第 ${index + 1} 条的编号不合格式或重复。`);
    }
    ids.add(item.id);
    if (
      !nonEmptyString(item.domain) ||
      !nonEmptyString(item.name) ||
      typeof item.lane !== 'string' ||
      !nonEmptyString(item.status) ||
      !nonEmptyString(item.criteria) ||
      !ACCEPTANCE_VERDICTS.includes(item.verdict)
    ) {
      throw new InvalidAcceptanceChecklist(`${item.id} 缺字段或结论不合法。`);
    }
    if (
      !Array.isArray(item.links) ||
      item.links.length === 0 ||
      item.links.some(
        (link) =>
          typeof link !== 'object' ||
          link === null ||
          !nonEmptyString(link.title) ||
          !nonEmptyString(link.url) ||
          !link.url.startsWith('/') ||
          link.url.includes('..') ||
          link.url.includes('://'),
      )
    ) {
      throw new InvalidAcceptanceChecklist(`${item.id} 的 links 不合法。`);
    }
    return {
      id: item.id,
      domain: item.domain,
      name: item.name,
      lane: item.lane,
      status: item.status,
      criteria: item.criteria,
      verdict: item.verdict,
      links: item.links.map((link) => ({ title: link.title, url: link.url })),
    };
  });
}

export function emptyAcceptanceState() {
  return [];
}

function asVerdict(value) {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value;
  if (
    !nonEmptyString(item.id) ||
    !ACCEPTANCE_ID.test(item.id) ||
    !USER_VERDICTS.includes(item.verdict) ||
    !nonEmptyString(item.at) ||
    (item.note !== undefined && typeof item.note !== 'string')
  ) {
    return undefined;
  }
  return {
    id: item.id,
    verdict: item.verdict,
    ...(nonEmptyString(item.note) ? { note: item.note } : {}),
    at: item.at,
  };
}

/** 本机状态文件读坏了就按空起步：它只是用户当场标的结论，丢几条坏记录不该让整页打不开。 */
export function normalizeAcceptanceState(value) {
  if (!Array.isArray(value)) return emptyAcceptanceState();
  return value.flatMap((entry) => {
    const valid = asVerdict(entry);
    return valid ? [valid] : [];
  });
}

/** 写盘前的判据；服务器与测试共用，避免状态文件里出现页面读不懂的结论。 */
export function verdictError(value) {
  if (typeof value !== 'object' || value === null) return 'INVALID_BODY';
  const item = value;
  if (!nonEmptyString(item.id) || !ACCEPTANCE_ID.test(item.id)) return 'INVALID_ID';
  if (!USER_VERDICTS.includes(item.verdict)) return 'INVALID_VERDICT';
  if (!nonEmptyString(item.at)) return 'INVALID_AT';
  if (typeof item.note !== 'undefined') {
    if (typeof item.note !== 'string') return 'INVALID_NOTE';
    if (item.note.length > MAX_NOTE_LENGTH) return 'TOO_LONG';
  }
  return null;
}

/** 只追加，最后一条为准；同一条重新标一次不覆盖历史。 */
export function appendVerdict(state, id, verdict, note, at) {
  return [
    ...normalizeAcceptanceState(state),
    {
      id,
      verdict,
      ...(nonEmptyString(note) ? { note } : {}),
      at,
    },
  ];
}

export function latestVerdict(state, id) {
  const all = normalizeAcceptanceState(state);
  for (let index = all.length - 1; index >= 0; index -= 1) {
    if (all[index]?.id === id) return all[index] ?? null;
  }
  return null;
}
