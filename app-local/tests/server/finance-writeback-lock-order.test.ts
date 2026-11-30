// @vitest-environment node
/**
 * R-065 回写加锁顺序守门。
 *
 * 规则（CC 2026-11-29 复查 F1/F2 的裁决）：
 * 1. 支出 / 到票 / 收入 / 开票的 confirm 与 void、应付与应收对账单的 void，全部走
 *    `finance-writeback.ts` 的 `lockWriteBackTargets` 加锁；
 * 2. 先锁对账单头、再锁订单头；
 * 3. 每一类锁目标都先按 id 排序，再逐行 `for update`；
 * 4. 其它 provider 不得重新对 `sales_orders` / `purchase_orders` / 两张对账单表写
 *    字面 `for update`。
 *
 * 本测试只读源码，不连库，留在 CI 脱敏镜像里。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const providersDir = path.join(appRoot, 'server', 'providers');

interface RawForUpdateCall {
  /** `knex.raw(…)` 第一个参数的源码文本。 */
  readonly text: string;
  /** 最近的 `for (const … of …)` 的迭代表达式文本；不在循环里时为 null。 */
  readonly loopInitializer: string | null;
  /** 最近的函数声明名；方法或匿名函数下为 null。 */
  readonly functionName: string | null;
}

function load(name: string): ts.SourceFile {
  const file = path.join(providersDir, name);
  return ts.createSourceFile(
    file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS,
  );
}

function functionNameAt(node: ts.Node): string | null {
  let cursor: ts.Node | undefined = node;
  while (cursor !== undefined) {
    if (ts.isFunctionDeclaration(cursor) && cursor.name !== undefined) return cursor.name.text;
    if (ts.isMethodDeclaration(cursor)) return null;
    cursor = cursor.parent;
  }
  return null;
}

function loopInitializerAt(node: ts.Node): string | null {
  let cursor: ts.Node | undefined = node;
  while (cursor !== undefined) {
    if (ts.isForOfStatement(cursor)) return cursor.expression.getText();
    if (ts.isFunctionLike(cursor)) return null;
    cursor = cursor.parent;
  }
  return null;
}

function rawForUpdateCalls(sf: ts.SourceFile): RawForUpdateCall[] {
  const calls: RawForUpdateCall[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'raw' &&
      node.arguments.length > 0
    ) {
      const text = node.arguments[0]!.getText(sf);
      if (/for\s+update/iu.test(text)) {
        calls.push({
          text,
          loopInitializer: loopInitializerAt(node),
          functionName: functionNameAt(node),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

const TARGET_TABLES = ['sales_orders', 'purchase_orders', 'payable_recons', 'receivable_recons'];

describe('R-065 回写加锁顺序', () => {
  it('三个回写文件的 for update 只在 lockWriteBackTargets 里，且只有两处', () => {
    const files = ['finance-writeback.ts', 'finance.ts', 'reconciliation.ts'];
    const calls = files.flatMap((name) =>
      rawForUpdateCalls(load(name)).map((call) => ({ name, ...call })));
    for (const call of calls) {
      expect(
        call.functionName,
        `${call.name}: ${call.text.slice(0, 80)} 必须走统一加锁函数`,
      ).toBe('lockWriteBackTargets');
    }
    expect(calls.filter((call) => call.name === 'finance-writeback.ts'), '只有对账单与订单两处 for update').toHaveLength(2);
    expect(calls.filter((call) => call.name !== 'finance-writeback.ts'), 'finance / reconciliation 不许各自加锁').toHaveLength(0);
  });

  it('先锁对账单、再锁订单；两类目标都按 id 排序', () => {
    const calls = rawForUpdateCalls(load('finance-writeback.ts'));
    expect(calls).toHaveLength(2);
    expect(calls[0]!.text, '第一把锁必须是对账单').toContain('reconTable');
    expect(calls[1]!.text, '第二把锁必须是订单').toContain('orderTable');
    for (const call of calls) {
      expect(call.loopInitializer, '每一类锁目标都要先 sort() 再逐行加锁').toContain('.sort()');
    }
  });

  it('其它 provider 不得重新对四张表写字面 for update', () => {
    const offenders: string[] = [];
    for (const name of readdirSync(providersDir).filter((file) => file.endsWith('.ts'))) {
      if (name === 'finance-writeback.ts') continue;
      for (const call of rawForUpdateCalls(load(name))) {
        if (TARGET_TABLES.some((table) => call.text.includes(table))) {
          offenders.push(`${name}: ${call.text.replaceAll(/\s+/gu, ' ').slice(0, 100)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('支出 / 到票 / 收入 / 开票的对外入口都走统一函数', () => {
    const source = readFileSync(path.join(providersDir, 'finance-writeback.ts'), 'utf8');
    expect(source).toMatch(/async function writeBackKind\([\s\S]*?lockWriteBackTargets\(/u);
    expect(source).toMatch(/export async function writeBackPurchaseOrders\([\s\S]*?writeBackKind\(/u);
    expect(source).toMatch(/export async function writeBackSalesOrders\([\s\S]*?writeBackKind\(/u);
  });
});
