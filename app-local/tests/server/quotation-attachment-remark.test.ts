// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { stripAttachmentReferences } from '../../server/providers/quotations.js';

/**
 * G16：报价单转销售订单不继承附件，转单备注里指向附件的话要删净。
 * 中文名、ASCII 名、带空格与括号的名都用整段分句/括号去掉；没有指向时逐字保留。
 */
describe('G16 转单备注附件指向剥离', () => {
  it.each([
    ['请按合同交付。见附件 报价明细.pdf（合成）', '请按合同交付。'],
    ['请按合同交付。见附件 report.pdf', '请按合同交付。'],
    ['请按合同交付。详见附件：report (final).pdf', '请按合同交付。'],
    ['按图制作（见附件 demo-drawing.png），图纸号 DEMO-001', '按图制作，图纸号 DEMO-001'],
    ['按图制作（见附件 报价明细 终版(1).pdf），图纸号 DEMO-001', '按图制作，图纸号 DEMO-001'],
    ['按图制作(见附件 report (final).pdf), 图纸号 DEMO-001', '按图制作, 图纸号 DEMO-001'],
    ['详见附件（另发）', ''],
    ['附件：报价明细.pdf（合成）', ''],
    ['附件: report v2.pdf', ''],
  ])('去掉附件指向及文件名：%s', (input, expected) => {
    expect(stripAttachmentReferences(input)).toBe(expected);
  });

  it.each([
    '  图纸号 DEMO-DRAWING-001  \n第二行原文  ',
    '请按合同交付。附件清单另发，不含附件',
    '参数说明（如有）见附表',
    '合同附件已归档，按约定执行',
  ])('没有附件指向时逐字保留：%s', (input) => {
    expect(stripAttachmentReferences(input)).toBe(input);
  });
});
