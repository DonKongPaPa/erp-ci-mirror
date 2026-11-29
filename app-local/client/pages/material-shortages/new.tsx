import type { ReactElement } from 'react';

import ShortageFormPage from './form.js';

/** 新建缺料查询：盖在列表上的子页；录入成品与组数后点「重新计算」建单。 */
export default function ShortageNewPage(): ReactElement {
  return <ShortageFormPage editing={false} />;
}
