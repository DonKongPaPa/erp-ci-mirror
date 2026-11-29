import type { ReactElement } from 'react';

import ShortageFormPage from './form.js';

/** 查询单详情：上表成品与组数、下表缺料结果；非草稿只读。 */
export default function ShortageDetailPage(): ReactElement {
  return <ShortageFormPage editing />;
}
