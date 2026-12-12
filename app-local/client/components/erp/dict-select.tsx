import { useTranslation } from '@nocobase/i18n/client';
import { type ReactElement } from 'react';
import { Link } from 'react-router';

import { FormSelect, type FormOption } from '#components/erp/form-select';
import {
  Select,
  SelectContent,
  SelectTrigger,
} from '#components/ui/select';
import { cn } from 'cn';

/**
 * 字典下拉：字典没有可选值时不做「能点开但里面什么都没有」的死下拉 ——
 * 触发器显示「暂无可选值」并禁用，旁边给一条去维护页的链接（P0）。
 * 选项里 `value === ''` 的那一项是「未选择」，不算字典取值。
 */
export function DictSelect({
  id,
  invalid,
  value,
  options,
  onChange,
  ariaLabel,
  className,
  dictType,
}: {
  readonly id: string;
  readonly invalid: boolean;
  readonly value: string;
  readonly options: readonly FormOption[];
  readonly onChange: (value: string) => void;
  readonly ariaLabel?: string;
  readonly className?: string;
  /** 字典类型；空态链接用它跳到维护页的当前分组。 */
  readonly dictType: string;
}): ReactElement {
  const { t } = useTranslation();
  const hasValues = options.some((option) => option.value !== '');
  if (hasValues) {
    return (
      <FormSelect
        id={id}
        invalid={invalid}
        value={value}
        options={options}
        onChange={onChange}
        ariaLabel={ariaLabel}
        className={className}
      />
    );
  }
  return (
    <div className='flex min-w-0 flex-col gap-1' data-dict-type={dictType}>
      <Select disabled items={[]} value=''>
        <SelectTrigger
          id={id}
          aria-invalid={invalid}
          aria-label={ariaLabel}
          className={cn('w-full', className)}
        >
          <span className='flex flex-1 text-left text-muted-foreground'>
            {t('erp.dictSelect.empty')}
          </span>
        </SelectTrigger>
        <SelectContent>{null}</SelectContent>
      </Select>
      <DictEmptyHint dictType={dictType} />
    </div>
  );
}

/** 字典空态的统一提示：一行「暂无可选值」加维护入口（复选框列表也用）。 */
export function DictEmptyHint({
  dictType,
  className,
}: {
  readonly dictType: string;
  readonly className?: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        'flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground',
        className,
      )}
    >
      {t('erp.dictSelect.empty')}
      <Link
        className='text-primary underline-offset-4 hover:underline'
        to={`/biz-dict?dictType=${encodeURIComponent(dictType)}`}
      >
        {t('erp.dictSelect.manage')}
      </Link>
    </span>
  );
}
