import type { ReactElement } from 'react';

import type { LabelLine, LabelTemplate } from '#lib/label-templates';

import './print.css';

/** 一条标签的屏幕 / 打印共用版式：宽高按模板毫米值，行按字段顺序排。 */
export function LabelSheet({
  template,
  lines,
}: {
  readonly template: Pick<LabelTemplate, 'widthMm' | 'heightMm' | 'fontSize'>;
  readonly lines: readonly LabelLine[];
}): ReactElement {
  return (
    <div
      className='label-print-label'
      data-font={template.fontSize}
      data-testid='label-print-label'
      style={{
        width: `${template.widthMm}mm`,
        height: `${template.heightMm}mm`,
      }}
    >
      {lines.map((line) => (
        <div key={line.field} className='label-print-line' data-field={line.field}>
          <span className='label-print-line-label'>{line.label}</span>
          <span className='label-print-line-value'>{line.value}</span>
        </div>
      ))}
    </div>
  );
}
