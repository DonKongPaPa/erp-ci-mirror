import type { ReactElement } from 'react';

import { MesSettingsForm } from '../settings-form.js';

/** R-023 W3-1：process routes 的新建路由对话框。 */
export default function MesSettingsNewPage(): ReactElement {
  return <MesSettingsForm kind='processRoutes' editing={false} />;
}
