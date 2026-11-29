import type { ReactElement } from 'react';

import { MesSettingsForm } from '../settings-form.js';

/** R-023 W3-1：defect items 的新建路由对话框。 */
export default function MesSettingsNewPage(): ReactElement {
  return <MesSettingsForm kind='defectItems' editing={false} />;
}
