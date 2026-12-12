import { Checkbox } from '#components/ui/checkbox';
import { Label } from '#components/ui/label';
import { cn } from 'cn';
import { useId, useState, type ReactElement } from 'react';

/**
 * R-022 复刻补齐（第三批）RS-SAL-008：连续新建的公共勾选框。
 *
 * 设计里写的是「受控勾选框（checked、onChange、defaultChecked，默认勾选）」：
 * 传了 `checked` 就完全受控；没传就自己保存状态，初值取 `defaultChecked`。
 * 勾选时调用方保存成功后留在新建页，不勾选时才进详情。本批只在销售订单新建页接入；
 * 采购订单、物品与财务的同类入口引用同一个组件，不各写一份。
 */
export function ContinueCreate({
  checked,
  onChange,
  defaultChecked = true,
  label,
  disabled,
  className,
}: {
  readonly checked?: boolean;
  readonly onChange?: (checked: boolean) => void;
  readonly defaultChecked?: boolean;
  readonly label: string;
  readonly disabled?: boolean;
  readonly className?: string;
}): ReactElement {
  const [inner, setInner] = useState(defaultChecked);
  const id = useId();
  const value = checked ?? inner;
  return (
    <Label htmlFor={id} className={cn('h-8 w-fit items-center gap-2 font-normal', className)}>
      <Checkbox
        id={id}
        aria-label={label}
        checked={value}
        disabled={disabled}
        onCheckedChange={(next) => {
          const on = next === true;
          if (checked === undefined) setInner(on);
          onChange?.(on);
        }}
      />
      {label}
    </Label>
  );
}
