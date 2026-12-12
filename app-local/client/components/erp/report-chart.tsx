import ReactECharts from 'echarts-for-react';
import type { ReactElement } from 'react';

import type { ChartOption } from '../../pages/reports/chart.js';

/**
 * RS-RPT-006 图表：echarts / echarts-for-react 是项目已有依赖，直接复用，不新增包。
 * 组件单独成文件，由报表页按需加载，表格视图不付画布的代价。
 */
export default function ReportChart({ option }: { readonly option: ChartOption }): ReactElement {
  return (
    <div data-testid='reports-chart' className='h-80 w-full'>
      <ReactECharts
        option={option}
        notMerge
        style={{ height: '100%', width: '100%' }}
        opts={{ renderer: 'canvas' }}
      />
    </div>
  );
}
