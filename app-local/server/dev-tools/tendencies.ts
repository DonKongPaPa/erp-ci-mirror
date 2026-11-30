/**
 * R-088 四路信号的归拢与倾向计算：纯函数，不读文件、不碰数据库，便于按验收标准逐条测。
 *
 * 四路信号：测试反馈、待确认事项的答复、反馈台账与设计文档变更记录、功能登记表的反馈覆盖。
 * 每条信号打「决策维度 + 方向」；打不出维度的信号保留下来单列计数，不猜、不丢。
 * 这里只进开发环境（见 `server/embedded.ts`），部署产物没有这个文件（R-073）。
 */

import type { AnswerValue, ConfirmationQuestion } from './confirmations.js';
import type { FeedbackItem, RegistryRow } from './feedback.js';

export const DIMENSION_IDS = [
  'permission',
  'scope',
  'order',
  'input',
  'density',
  'naming',
  'plan-first',
  'approval',
  'retention',
  'default-owner',
] as const;

export type DimensionId = (typeof DIMENSION_IDS)[number];

export const DIMENSION_LABELS: Readonly<Record<DimensionId, string>> = {
  permission: '权限宽窄',
  scope: '范围取舍（做不做）',
  order: '先后次序',
  input: '输入方式（选还是填）',
  density: '界面密度',
  naming: '命名',
  'plan-first': '要不要先规划后实现',
  approval: '审批与流程的严格度',
  retention: '数据保留（存不存值、留多久）',
  'default-owner': '默认由谁定（主会话定还是问用户）',
};

export type Direction =
  'accepted' | 'overturned' | 'supplemented' | 'defect' | 'silent';

export interface TendencySignal {
  readonly id: string;
  readonly source:
    'feedback' | 'confirmation' | 'ledger' | 'change-record' | 'correction';
  readonly dimension: DimensionId | null;
  readonly direction: Direction;
  readonly text: string;
}

export interface Correction {
  readonly dimension: DimensionId;
  readonly note: string;
  readonly at: string;
}

export interface DimensionMap {
  readonly questions: Readonly<Record<string, DimensionId>>;
  readonly topics: Readonly<Record<string, DimensionId>>;
  readonly prefixes: Readonly<Record<string, DimensionId>>;
}

export interface TendencySources {
  readonly feedbacks: readonly FeedbackItem[];
  readonly questions: readonly ConfirmationQuestion[];
  /** 单选一条字符串，多选一个字符串数组；画像按项各出一条信号。 */
  readonly answers: Readonly<Record<string, AnswerValue>>;
  readonly ledger: string;
  readonly changeRecords: readonly {
    readonly path: string;
    readonly text: string;
  }[];
  readonly dimensionMap: DimensionMap;
}

export interface TendencyDimension {
  readonly id: DimensionId;
  readonly label: string;
  readonly samples: number;
  readonly accepted: number;
  readonly overturned: number;
  readonly supplemented: number;
  readonly defect: number;
  readonly silent: number;
  readonly conclusion: string;
  readonly evidence: readonly string[];
}

export interface TendencyResult {
  readonly dimensions: readonly TendencyDimension[];
  readonly total: number;
  readonly unmapped: number;
}

export interface TendencySnapshot {
  readonly generatedAt: string;
  readonly dimensions: readonly TendencyDimension[];
  readonly signals: {
    readonly total: number;
    readonly unmapped: number;
    readonly items: readonly TendencySignal[];
  };
}

function isDimension(value: unknown): value is DimensionId {
  return (
    typeof value === 'string' &&
    (DIMENSION_IDS as readonly string[]).includes(value)
  );
}

function normalizeMap(value: unknown): Readonly<Record<string, DimensionId>> {
  if (typeof value !== 'object' || value === null) return {};
  const result: Record<string, DimensionId> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (isDimension(raw)) result[key] = raw;
  }
  return result;
}

/** 映射表是数据文件，读坏了就当空表：没映射的信号计入「打不出维度」，不静默猜一个。 */
export function parseDimensionMap(raw: string): DimensionMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { questions: {}, topics: {}, prefixes: {} };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { questions: {}, topics: {}, prefixes: {} };
  }
  const item = parsed as Record<string, unknown>;
  return {
    questions: normalizeMap(item.questions),
    topics: normalizeMap(item.topics),
    prefixes: normalizeMap(item.prefixes),
  };
}

/**
 * 保守的文本规则：只有明确命中关键词才打维度。
 * 刻意不放「放宽」这类多义字 —— 权限、审批两处都会用到，宁可计为打不出维度。
 */
const DIMENSION_KEYWORDS: Readonly<Record<DimensionId, RegExp>> = {
  permission: /权限|授权|角色|谁能看|暴露面/u,
  scope: /范围|做不做|要不要做|先不做|复刻|取舍/u,
  order: /先后|次序|优先|排在|先做|后做/u,
  input: /输入|下拉|选还是填|手工或|填表/u,
  density: /界面|布局|密度|卡片|列数/u,
  naming: /命名|文案|名称|标题|改词/u,
  'plan-first': /规划|开工前|设计门|方案/u,
  approval: /审批|复核|审核|流转/u,
  retention: /保留|留多久|存不存|期限|删除/u,
  'default-owner': /默认由谁|主会话定|问用户|拿不准|用户裁决/u,
};

/** 按固定次序取第一个命中的维度；次序即优先级，避免一个词命中多维时来回摇摆。 */
export function dimensionForText(text: string): DimensionId | null {
  for (const id of DIMENSION_IDS) {
    if (DIMENSION_KEYWORDS[id].test(text)) return id;
  }
  return null;
}

function excerpt(text: string): string {
  return text.trim().slice(0, 120);
}

/**
 * 测试反馈：关键词定维度，`缺功能` 算补充范围，其余按提缺陷计。
 * 严重与否在这里不改方向（方向描述的是用户倾向，不是返工优先级）。
 */
export function labelFeedback(item: FeedbackItem): TendencySignal {
  const dimension =
    dimensionForText(item.text) ??
    (item.kinds.includes('copy') ? 'naming' : null);
  return {
    id: item.id,
    source: 'feedback',
    dimension,
    direction: item.kinds.includes('missing') ? 'supplemented' : 'defect',
    text: excerpt(item.text),
  };
}

function isDefaultAnswer(
  answer: string,
  options: readonly string[] | undefined,
): boolean {
  if (answer.includes('默认')) return true;
  if (options === undefined) return false;
  const plain = (value: string): string =>
    value.replace(/（默认）/gu, '').trim();
  return options.some(
    (option) => option.includes('默认') && plain(option) === plain(answer),
  );
}

/**
 * 待确认事项：维度只认显式映射表（精确 id → 主题 → 编号前缀），没有映射就是 null。
 * 方向按答复判定：沿用默认算接受，选「其他」或填空算补充，选了别的算推翻；没答复不产生信号。
 */
export function labelConfirmation(
  question: Pick<
    ConfirmationQuestion,
    'id' | 'topic' | 'question' | 'default' | 'options'
  >,
  answer: string | null,
  map: DimensionMap,
): TendencySignal | null {
  if (answer === null || answer.trim().length === 0) return null;
  let dimension: DimensionId | null = null;
  if (isDimension(map.questions[question.id]))
    dimension = map.questions[question.id]!;
  else if (isDimension(map.topics[question.topic]))
    dimension = map.topics[question.topic]!;
  else {
    for (const [prefix, id] of Object.entries(map.prefixes)) {
      if (question.id.startsWith(prefix) && isDimension(id)) {
        dimension = id;
        break;
      }
    }
  }
  const direction: Direction = isDefaultAnswer(answer, question.options)
    ? 'accepted'
    : answer.trim() === '其他'
      ? 'supplemented'
      : question.options === undefined
        ? 'supplemented'
        : 'overturned';
  return {
    id: question.id,
    source: 'confirmation',
    dimension,
    direction,
    text: excerpt(answer),
  };
}

const LEDGER_ROW = /^\|\s*(F-\d+)\s*\|/u;
const BACKTICKED = /`([^`]+)`/u;

/** 反馈台账：只认写明类型的行，类型决定方向，复盘主因里命中关键词才打维度。 */
export function parseLedgerSignals(
  markdown: string,
): readonly TendencySignal[] {
  const signals: TendencySignal[] = [];
  for (const line of markdown.split('\n')) {
    const match = LEDGER_ROW.exec(line);
    if (!match) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    const type = BACKTICKED.exec(cells[3] ?? '')?.[1] ?? '';
    const direction: Direction =
      type === '纠偏'
        ? 'overturned'
        : type === 'bug'
          ? 'defect'
          : type === '范围' || type === '新需求'
            ? 'supplemented'
            : 'silent';
    const cause = `${cells[2] ?? ''} ${cells[5] ?? ''}`;
    signals.push({
      id: match[1] ?? '',
      source: 'ledger',
      dimension: dimensionForText(cause),
      direction,
      text: excerpt(cells[2] ?? ''),
    });
  }
  return signals;
}

const OVERTURN_WORD = /被用户推翻|用户推翻|推翻/u;
const SUPPLEMENT_WORD = /依据用户补充|用户补充/u;

/** 设计文档变更记录：只认「依据用户补充」「被用户推翻」两类措辞，其余不算信号。 */
export function parseChangeRecordSignals(
  docs: readonly { readonly path: string; readonly text: string }[],
): readonly TendencySignal[] {
  const signals: TendencySignal[] = [];
  for (const doc of docs) {
    doc.text.split('\n').forEach((line, index) => {
      const direction: Direction | null = OVERTURN_WORD.test(line)
        ? 'overturned'
        : SUPPLEMENT_WORD.test(line)
          ? 'supplemented'
          : null;
      if (direction === null) return;
      const heading = /^#+\s*(R-\d+)/u.exec(line)?.[1];
      signals.push({
        id:
          heading ??
          `${doc.path.split('/').pop()?.replace(/\.md$/u, '') ?? doc.path}:${index + 1}`,
        source: 'change-record',
        dimension: dimensionForText(line),
        direction,
        text: excerpt(line),
      });
    });
  }
  return signals;
}

/** 四路信号归拢，顺序固定；同一条信号不会因为读取顺序不同而改变结论。 */
export function signalsFromSources(
  sources: TendencySources,
): readonly TendencySignal[] {
  return [
    ...sources.feedbacks.map(labelFeedback),
    ...sources.questions.flatMap((question) => {
      const raw = sources.answers[question.id];
      // 多选答复逐项打信号；数组不当成一个带逗号的字符串。空数组不产生信号。
      const values: readonly string[] =
        raw === undefined ? [] : typeof raw !== 'string' ? raw : [raw];
      return values.flatMap((value) => {
        const signal = labelConfirmation(question, value, sources.dimensionMap);
        return signal ? [signal] : [];
      });
    }),
    ...parseLedgerSignals(sources.ledger),
    ...parseChangeRecordSignals(sources.changeRecords),
  ];
}

const PRAISE_WORD = /明确认可|做得好|没问题|符合预期/u;

function isPraise(item: FeedbackItem): boolean {
  return (
    PRAISE_WORD.test(item.note) ||
    item.notes.some((note) => PRAISE_WORD.test(note.text))
  );
}

function targetsRegistry(item: FeedbackItem, registryId: string): boolean {
  return (
    item.target.kind === 'registry' && item.target.registryId === registryId
  );
}

/**
 * 功能分：基础 100；严重反馈减 20，「不修」减 2 并保留原因，其余反馈减 5；
 * 一条明确认可加 10；下限 0。只认指向该登记条目的反馈，页面级反馈不猜归属。
 */
export function scoreFeature(
  items: readonly FeedbackItem[],
  registryId: string,
): number {
  const targeted = items.filter((item) => targetsRegistry(item, registryId));
  const raw = targeted.reduce((score, item) => {
    if (isPraise(item)) return score + 10;
    if (item.severe) return score - 20;
    if (item.status === 'wontfix') return score - 2;
    return score - 5;
  }, 100);
  return Math.max(0, raw);
}

export function featureScores(
  registry: readonly RegistryRow[],
  items: readonly FeedbackItem[],
): Readonly<Record<string, number>> {
  return Object.fromEntries(
    registry.map((row) => [row.id, scoreFeature(items, row.id)]),
  );
}

function conclusionFor(
  id: DimensionId,
  group: readonly TendencySignal[],
  corrections: number,
): string {
  if (group.length < 5) return '样本不足';
  const count = (direction: Direction): number =>
    group.filter((signal) => signal.direction === direction).length;
  const accepted = count('accepted');
  const overturned = count('overturned');
  const supplemented = count('supplemented');
  const defect = count('defect');
  const silent = count('silent');
  const ranked: readonly [Direction, number, string][] = [
    ['accepted', accepted, '多数接受默认'],
    ['overturned', overturned, '多数推翻默认'],
    ['supplemented', supplemented, '以补充范围为主'],
    ['defect', defect, '以提缺陷为主'],
    ['silent', silent, '多数没有表态'],
  ];
  const winner = ranked.reduce((best, current) =>
    current[1] > best[1] ? current : best,
  );
  let conclusion = `${winner[2]}（${winner[1]}/${group.length}）`;
  if (corrections > 0) conclusion += `；有 ${corrections} 条纠正`;
  void id;
  return conclusion;
}

/** 纠正信号按「推翻了这条结论」计一次推翻，维度由端点参数给出，不靠文本猜。 */
export function buildTendencies(
  signals: readonly TendencySignal[],
  corrections: readonly Correction[] = [],
): TendencyResult {
  const correctionSignals: TendencySignal[] = corrections.map((correction) => ({
    id: '纠正',
    source: 'correction',
    dimension: correction.dimension,
    direction: 'overturned',
    text: excerpt(correction.note),
  }));
  const all = [...signals, ...correctionSignals];
  const dimensions: TendencyDimension[] = DIMENSION_IDS.map((id) => {
    const group = all.filter((signal) => signal.dimension === id);
    const count = (direction: Direction): number =>
      group.filter((signal) => signal.direction === direction).length;
    return {
      id,
      label: DIMENSION_LABELS[id],
      samples: group.length,
      accepted: count('accepted'),
      overturned: count('overturned'),
      supplemented: count('supplemented'),
      defect: count('defect'),
      silent: count('silent'),
      conclusion: conclusionFor(
        id,
        group,
        corrections.filter((correction) => correction.dimension === id).length,
      ),
      evidence: [...new Set(group.map((signal) => signal.id))].slice(0, 6),
    };
  });
  return {
    dimensions,
    total: all.length,
    unmapped: all.filter((signal) => signal.dimension === null).length,
  };
}

export function buildSnapshot(
  signals: readonly TendencySignal[],
  corrections: readonly Correction[],
  generatedAt: string = new Date().toISOString(),
): TendencySnapshot {
  const result = buildTendencies(signals, corrections);
  const correctionSignals: TendencySignal[] = corrections.map((correction) => ({
    id: '纠正',
    source: 'correction',
    dimension: correction.dimension,
    direction: 'overturned',
    text: excerpt(correction.note),
  }));
  return {
    generatedAt,
    dimensions: result.dimensions,
    signals: {
      total: result.total,
      unmapped: result.unmapped,
      items: [...signals, ...correctionSignals],
    },
  };
}
