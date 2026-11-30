import type { ReactElement } from 'react';

import { WorkTimeForm } from './form.js';

export default function WorkTimeNewPage(): ReactElement {
  return <WorkTimeForm editing={false} />;
}
