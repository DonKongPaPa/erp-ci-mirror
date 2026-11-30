import type { ReactElement } from 'react';

import { WorkTimeForm } from './form.js';

export default function WorkTimeEditPage(): ReactElement {
  return <WorkTimeForm editing={true} />;
}
