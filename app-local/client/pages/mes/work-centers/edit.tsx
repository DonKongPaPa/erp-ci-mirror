import type { ReactElement } from 'react';

import { MesSettingsForm } from '../settings-form.js';

/** R-023 W3-1：work centers 的编辑路由对话框。 */
export default function MesSettingsEditPage(): ReactElement {
  return <MesSettingsForm kind='workCenters' editing={true} />;
}
