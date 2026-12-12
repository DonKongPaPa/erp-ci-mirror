import { type ReactElement } from 'react';

import { DateField } from '#components/erp/date-field';
import { Input } from '#components/ui/input';

/** 报表页展开筛选里的三个输入件；外壳与下拉用 list-page 的 FilterRow / SelectFilter。 */
export function TextFilter({
  label, value, onChange, maxLength = 64,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly maxLength?: number;
}): ReactElement {
  return (
    <div className='flex w-44 flex-col gap-1.5'>
      <span className='text-sm font-medium'>{label}</span>
      <Input
        aria-label={label}
        autoComplete='off'
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/** 库存数量是精确匹配，整数或四位小数都能填。 */
export function NumberFilter({
  label, value, onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
}): ReactElement {
  return (
    <div className='flex w-44 flex-col gap-1.5'>
      <span className='text-sm font-medium'>{label}</span>
      <Input
        type='number'
        min='0'
        step='any'
        aria-label={label}
        autoComplete='off'
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/** 日期走项目自己的 DateField（Calendar + Popover），不用原生 date 输入。 */
export function DateInput({
  label, value, onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
}): ReactElement {
  return (
    <div className='flex w-44 flex-col gap-1.5'>
      <span className='text-sm font-medium'>{label}</span>
      <DateField ariaLabel={label} value={value} onChange={onChange} />
    </div>
  );
}
