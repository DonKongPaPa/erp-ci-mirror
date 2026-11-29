import type { ReactElement } from 'react';

import OutsourcingFormPage from './form.js';

/** 新建委外加工单：盖在列表上的子页，保存后是草稿并生成领料出库单。 */
export default function OutsourcingNewPage(): ReactElement {
  return <OutsourcingFormPage editing={false} />;
}
