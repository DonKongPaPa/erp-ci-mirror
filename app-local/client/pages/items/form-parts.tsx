import type { ReactNode } from 'react';

import { FieldGroup } from '#components/ui/field';

/** 物料页的几个表单共用的小件：一个下拉、一列字段。 */
export {
  FormSelect,
  type FormOption,
} from '#components/erp/form-select';

/** 窄对话框里的字段：一列，一行一个。 */
export function FormRows({ children }: { readonly children: ReactNode }) {
  return <FieldGroup className='flex flex-col gap-4'>{children}</FieldGroup>;
}
