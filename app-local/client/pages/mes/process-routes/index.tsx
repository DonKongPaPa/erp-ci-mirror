import type { ReactElement } from 'react';

import { MesSettingsList } from '../settings-list.js';

/** R-023 W3-1：process routes 设置页；列表壳与四个设置共用。 */
export default function MesSettingsIndexPage(): ReactElement {
  return <MesSettingsList kind='processRoutes' />;
}
