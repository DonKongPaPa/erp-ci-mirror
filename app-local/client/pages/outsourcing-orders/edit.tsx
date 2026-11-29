import type { ReactElement } from 'react';

import OutsourcingFormPage from './form.js';

/** 编辑委外加工单：只有草稿进得来，盖在详情子页上。 */
export default function OutsourcingEditPage(): ReactElement {
  return <OutsourcingFormPage editing />;
}
