import { useTranslation } from '@nocobase/i18n/client';
import { Settings2Icon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import { Button } from '#components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/ui/dropdown-menu';

/**
 * RS-INV-020 / R-019 第三批共用的列配置公共件：一个「字段配置」按钮加受控的列清单。
 * 组件只管勾选与回调，偏好由调用方存（如 userPreferences 的键 `stocktaking.columns`，
 * 只记隐藏的列 id）；不在清单里的列（序号、操作这类）由调用方自己保留，不受勾选影响。
 */
export interface ColumnConfigColumn {
  /** 列 id：与表格列定义的 id 一致，也是偏好里记的那个名字。 */
  readonly id: string;
  /** 勾选清单里给人看的列名。 */
  readonly label: ReactNode;
}

export function ColumnConfigButton({
  columns,
  hiddenIds,
  onChange,
  className,
}: {
  /** 可以隐藏的列；永远显示的列不要放进这个清单。 */
  readonly columns: readonly ColumnConfigColumn[];
  /** 现在隐藏着的列 id。 */
  readonly hiddenIds: readonly string[];
  /** 勾选变化后的隐藏列 id，按勾选顺序之外的稳定顺序（列定义顺序）给出。 */
  readonly onChange: (hiddenIds: readonly string[]) => void;
  readonly className?: string;
}): ReactElement {
  const { t } = useTranslation();
  const toggle = (id: string, show: boolean): void => {
    const hidden = new Set(hiddenIds);
    if (show) hidden.delete(id);
    else hidden.add(id);
    // 按列定义的顺序给出，存进偏好的数组保持稳定。
    onChange(columns.map((column) => column.id).filter((one) => hidden.has(one)));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant='outline'
            size='sm'
            className={className}
          />
        }
      >
        <Settings2Icon />
        {t('dataTable.columnConfig')}
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' className='w-auto min-w-40'>
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {t('dataTable.columnConfig')}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {columns.map((column) => (
            <DropdownMenuCheckboxItem
              key={column.id}
              checked={!hiddenIds.includes(column.id)}
              onCheckedChange={(checked) => toggle(column.id, checked === true)}
            >
              {column.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
