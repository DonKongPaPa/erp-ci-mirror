import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../..',
);
const ledgerFile = path.join(
  repoRoot,
  'wiki',
  '项目决策',
  '需求',
  '复刻功能语义清单.md',
);

/** 编号规则：差距状态只用这六个词；多一个词就是台账自己坏掉了。 */
const STATUSES = [
  '已实现',
  '部分',
  '未做',
  '换了做法',
  '不做（用户裁决）',
  '看不出',
] as const;
type Status = (typeof STATUSES)[number];

const DOMAINS = [
  'CUS',
  'SAL',
  'PUR',
  'INV',
  'IQC',
  'ITM',
  'MFG',
  'FIN',
  'RPT',
  'SET',
  'HOM',
] as const;
type Domain = (typeof DOMAINS)[number];

/** 按未转义的 `|` 切格；台账单元格里不许有未转义的竖线。 */
function cells(line: string): string[] {
  return line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());
}

function number(cell: string): number {
  return Number(cell.replace(/\*/g, '').trim());
}

type Tally = Record<Status, number>;
function emptyTally(): Tally {
  return {
    已实现: 0,
    部分: 0,
    未做: 0,
    换了做法: 0,
    '不做（用户裁决）': 0,
    看不出: 0,
  };
}

interface Ledger {
  totals: Tally;
  byDomain: Record<Domain, Tally>;
  invalid: Array<{ line: number; value: string }>;
  verificationRows: number;
}

function parseLedger(text: string): Ledger {
  const lines = text.split(/\r?\n/);
  const totals = emptyTally();
  const byDomain = Object.fromEntries(
    DOMAINS.map((domain) => [domain, emptyTally()]),
  ) as Record<Domain, Tally>;
  const invalid: Array<{ line: number; value: string }> = [];
  let domain: Domain | undefined;
  let inNavigation = false;
  let verificationRows = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('## ')) {
      domain = undefined;
      inNavigation = line.includes('看不出');
      continue;
    }
    const domainMatch = /^### (CUS|SAL|PUR|INV|IQC|ITM|MFG|FIN|RPT|SET|HOM) /.exec(line);
    if (domainMatch) {
      domain = domainMatch[1] as Domain;
      inNavigation = false;
      continue;
    }
    if (!line.startsWith('| RS-')) continue;

    const cellValues = cells(line);
    const codeDomain = /^\| RS-([A-Z]+)-/.exec(line)?.[1] as Domain | undefined;

    // 「看不出（不进验收）」一节是 3 列导航行，没有状态格，本身就算「看不出」。
    if (inNavigation) {
      if (codeDomain && codeDomain in byDomain) {
        totals['看不出']++;
        byDomain[codeDomain]['看不出']++;
      }
      continue;
    }
    if (!domain || !(domain in byDomain)) continue;

    verificationRows++;
    if (cellValues.length !== 9) {
      invalid.push({ line: i + 1, value: `${cellValues.length} 列（应为 9 列）` });
      continue;
    }
    const status = cellValues[4] as Status;
    if (!(STATUSES as readonly string[]).includes(status)) {
      invalid.push({ line: i + 1, value: status });
      continue;
    }
    totals[status]++;
    byDomain[domain][status]++;
  }
  return { totals, byDomain, invalid, verificationRows };
}

interface Summary {
  totals: Tally;
  byDomain: Partial<Record<Domain, Tally>>;
  verificationRows: number;
}

function parseSummary(text: string): Summary {
  const lines = text.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) =>
    line.startsWith('| 域 | 代码 | 功能点数 |'),
  );
  expect(headerIndex, '汇总表表头没找到').toBeGreaterThan(-1);
  const header = cells(lines[headerIndex]);
  const statusColumns = STATUSES.map((status) => {
    const index = header.findIndex((cell) => cell.startsWith(status));
    expect(index, `汇总表缺状态列：${status}`).toBeGreaterThan(-1);
    return index;
  });

  const tallyFrom = (row: string[]): Tally => {
    const tally = emptyTally();
    STATUSES.forEach((status, index) => {
      tally[status] = number(row[statusColumns[index]] ?? '');
    });
    return tally;
  };

  const totalLine = lines.find(
    (line, index) => index > headerIndex && line.startsWith('| **合计** |'),
  );
  expect(totalLine, '汇总表合计行没找到').toBeDefined();
  const totalCells = cells(totalLine!);

  const byDomain: Partial<Record<Domain, Tally>> = {};
  for (const line of lines.slice(headerIndex + 2)) {
    if (line.startsWith('| **合计** |')) break;
    if (!line.startsWith('| ')) continue;
    const row = cells(line);
    const code = row[1] as Domain;
    if (!(DOMAINS as readonly string[]).includes(code)) continue;
    byDomain[code] = tallyFrom(row);
  }

  return {
    totals: tallyFrom(totalCells),
    byDomain,
    verificationRows: number(totalCells[2]),
  };
}

const ledgerText = readFileSync(ledgerFile, 'utf8');
const ledger = parseLedger(ledgerText);
const summary = parseSummary(ledgerText);

describe('复刻功能语义清单：逐行状态与末尾汇总表自洽', () => {
  it('状态列只能是六个词之一，验收行必须是 9 列', () => {
    expect(
      ledger.invalid.map(({ line, value }) => `:${line} ${value}`).join('；'),
    ).toBe('');
  });

  it('逐行状态分布与汇总表合计相等', () => {
    for (const status of STATUSES) {
      const actual = ledger.totals[status];
      const reported = summary.totals[status];
      expect(actual, `${status}：逐行是 ${actual}、汇总是 ${reported}`).toBe(
        reported,
      );
    }
  });

  it('各域逐行分布与汇总表该域相等', () => {
    for (const domain of DOMAINS) {
      const reported = summary.byDomain[domain];
      expect(reported, `汇总表缺域：${domain}`).toBeDefined();
      for (const status of STATUSES) {
        const actual = ledger.byDomain[domain][status];
        expect(
          actual,
          `${domain} ${status}：逐行是 ${actual}、汇总是 ${reported![status]}`,
        ).toBe(reported![status]);
      }
    }
  });

  it('汇总表功能点数合计等于验收行数（不含看不出导航行）', () => {
    const actual = ledger.verificationRows;
    expect(actual, `逐行是 ${actual}、汇总是 ${summary.verificationRows}`).toBe(
      summary.verificationRows,
    );
  });
});
