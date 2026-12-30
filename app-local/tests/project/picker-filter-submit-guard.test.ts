import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * R-150：选单弹窗里的「筛选」表单不得把提交冒泡到外层单据表单。
 *
 * 所有带「筛选」提交按钮的筛选表单都是嵌在页面表单里的 `<FeedbackForm>`（弹窗经 portal
 * 仍沿 React 树冒泡）。它们都必须在自己的 onSubmit 里先 `event.preventDefault()` 再
 * `event.stopPropagation()`；FeedbackForm 自身对冒泡事件也有 `target !== currentTarget`
 * 的共用隔离（tests/client/form-feedback.test.tsx），这里是第二道、覆盖全部弹窗的守门。
 * 扫描整棵 `client/`，不是只钉住某一个弹窗。
 */
const appLocal = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') return [];
      return sourceFiles(full);
    }
    return /\.tsx$/u.test(entry.name) ? [full] : [];
  });
}

function formBlocks(source: string): string[] {
  const blocks: string[] = [];
  let cursor = 0;
  while (true) {
    const start = source.indexOf('<FeedbackForm', cursor);
    if (start < 0) return blocks;
    const end = source.indexOf('</FeedbackForm>', start);
    if (end < 0) return blocks;
    blocks.push(source.slice(start, end));
    cursor = start + 1;
  }
}

describe('picker filter submit guard (R-150)', () => {
  it('every filter submit form stops its submit propagation and default', () => {
    const findings: string[] = [];
    for (const file of sourceFiles(path.join(appLocal, 'client'))) {
      const source = readFileSync(file, 'utf8');
      for (const block of formBlocks(source)) {
        if (!block.includes('erp.list.filters')) continue;
        if (!/type='submit'|type="submit"/u.test(block)) continue;
        const relative = path.relative(appLocal, file);
        if (!block.includes('event.preventDefault()'))
          findings.push(`${relative}: 筛选表单没有 event.preventDefault()`);
        if (!block.includes('event.stopPropagation()'))
          findings.push(`${relative}: 筛选表单没有 event.stopPropagation()`);
      }
    }
    expect(findings).toEqual([]);
  });

  it('finds all known picker filter forms instead of pinning one file', () => {
    const files = new Set<string>();
    for (const file of sourceFiles(path.join(appLocal, 'client'))) {
      const source = readFileSync(file, 'utf8');
      if (
        formBlocks(source).some(
          (block) =>
            block.includes('erp.list.filters') &&
            /type='submit'|type="submit"/u.test(block),
        )
      )
        files.add(path.relative(appLocal, file));
    }
    // 至少覆盖这些真实弹窗：出入库来源/检验/FQC、退货来源、对账四弹窗、检验来源/订单、财务应付。
    expect([...files].sort()).toEqual(
      expect.arrayContaining([
        'client/pages/stock-docs/order-picker.tsx',
        'client/pages/stock-docs/inspection-picker.tsx',
        'client/pages/stock-docs/fqc-picker.tsx',
        'client/pages/returns/SourcePickerDialog.tsx',
        'client/pages/reconciliation/pickers.tsx',
        'client/pages/inspections/order-picker.tsx',
        'client/pages/inspections/source-picker.tsx',
        'client/pages/finance/payable-picker.tsx',
      ]),
    );
    expect(files.size).toBeGreaterThanOrEqual(8);
  });
});
