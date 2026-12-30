import { CheckIcon, ChevronDownIcon, XIcon } from 'lucide-react';
import { useMemo, useRef, useState, type ReactElement } from 'react';

import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '#components/ui/sheet';

/**
 * R-101 第二版的档案选择器：不把可搜索下拉（Combobox 的锚定弹层）放进底部 Sheet。
 *
 * 第一版在 `max-width: 767px` 的筛选 Sheet 里用了 `SearchSelect`（`Combobox`）：弹层的最小宽度
 * 是「锚点宽 + 7 个间距」（`client/components/ui/combobox.tsx` 的 `min-w-[calc(var(--anchor-width)+--spacing(7))]`），
 * 在 375 宽的手机上比视口还宽；移动浏览器为了容纳它把布局视口从 375 撑到 436，
 * 底部 Sheet、字段与弹层一起被撑宽，右侧超出屏幕（Playwright 复现见交付）。
 * 这里改成「桌面 Dialog / 窄屏全高 Sheet + 行内搜索 + 多选列表」，浮层只有一层，宽度不超出视口。
 *
 * `choices` 可以由页面本地数据提供（打样页没有端点），也可以来自档案选项接口；
 * 控件内不调用 `t()`，文案由调用方从 locale 取好传进来。
 */

export interface PickerChoice {
  readonly value: string;
  readonly label: string;
}

/** 文案由调用方从 locale 取好传进来；控件内不调用 `t()`。 */
export interface PickerLabels {
  /** 「全部」：没有选择时的触发按钮文字。 */
  readonly all: string;
  /** 「已选 {{count}} 家」：触发按钮在有多选时的文字，{{unit}} 是单位。 */
  readonly selected: string;
  /** 「家」「人」「项」这类单位。 */
  readonly unit: string;
  readonly title: string;
  readonly description: string;
  readonly searchPlaceholder: string;
  readonly selectedRegion: string;
  readonly noMatch: string;
  readonly clear: string;
  readonly confirm: string;
  readonly remove: string;
}

export interface ArchivePickerProps {
  readonly id: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly choices: readonly PickerChoice[];
  readonly labels: PickerLabels;
  readonly narrow: boolean;
  readonly onChange: (values: readonly string[]) => void;
  /** 服务端搜索时把输入词回调出去；不传时在本地按 label 过滤。 */
  readonly onSearch?: (term: string) => void;
  readonly disabled?: boolean;
}

function triggerText(
  values: readonly string[],
  choices: readonly PickerChoice[],
  labels: PickerLabels,
): string {
  if (values.length === 0) return labels.all;
  if (values.length === 1) {
    const chosen = choices.find((choice) => choice.value === values[0]);
    return chosen?.label ?? values[0];
  }
  return labels.selected
    .replace('{{count}}', String(values.length))
    .replace('{{unit}}', labels.unit);
}

export function ArchivePicker({
  id,
  label,
  values,
  choices,
  labels,
  narrow,
  onChange,
  onSearch,
  disabled = false,
}: ArchivePickerProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<readonly string[]>(values);
  const [search, setSearch] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return choices;
    return choices.filter((choice) =>
      choice.label.toLowerCase().includes(term),
    );
  }, [choices, search]);

  const chosen = useMemo(
    () => choices.filter((choice) => draft.includes(choice.value)),
    [choices, draft],
  );

  const toggle = (value: string): void => {
    setDraft((current) =>
      current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value],
    );
  };

  const text = triggerText(values, choices, labels);
  const trigger = (
    <Button
      id={id}
      type='button'
      variant='outline'
      className='w-full min-w-0 justify-between font-normal'
      aria-haspopup='dialog'
      aria-expanded={open}
      aria-label={label}
      disabled={disabled}
      onClick={() => {
        setDraft(values);
        setSearch('');
        setOpen(true);
      }}
    >
      <span className='min-w-0 truncate' title={text}>
        {text}
      </span>
      <ChevronDownIcon aria-hidden='true' className='size-4 shrink-0' />
    </Button>
  );

  const body = (
    <div className='flex min-h-0 flex-1 flex-col gap-3'>
      <Input
        type='search'
        aria-label={labels.searchPlaceholder}
        placeholder={labels.searchPlaceholder}
        value={search}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setSearch(next);
          onSearch?.(next);
          // 搜索后第一条结果必须完整可见：把列表自己的滚动位置复位，
          // 避免上一次的 scrollTop（或浏览器为输入框做的滚动）把首行顶到边框上。
          if (listRef.current) listRef.current.scrollTop = 0;
        }}
      />
      {chosen.length > 0 ? (
        <div
          data-testid={`${id}-selected`}
          className='flex flex-wrap items-center gap-1.5'
        >
          <span className='text-xs text-muted-foreground'>
            {labels.selectedRegion}
          </span>
          {chosen.map((choice) => (
            <Button
              key={choice.value}
              type='button'
              variant='secondary'
              size='sm'
              className='h-7 max-w-full gap-1 rounded-full px-2 text-xs font-normal'
              aria-label={labels.remove.replace('{{label}}', choice.label)}
              onClick={() => toggle(choice.value)}
            >
              <span className='min-w-0 truncate'>{choice.label}</span>
              <XIcon aria-hidden='true' className='size-3 shrink-0' />
            </Button>
          ))}
        </div>
      ) : null}
      {/* ui-component-exception: 选项列表是 listbox 的容器，项目里没有 listbox 底件；选项本身用 Button + role=option，键盘与 aria-selected 都在选项上 */}
      <div
        ref={listRef}
        role='listbox'
        aria-multiselectable='true'
        aria-label={labels.title}
        data-testid={`${id}-options`}
        className='min-h-0 flex-1 overflow-y-auto rounded-lg border border-border p-2'
      >
        {visible.length === 0 ? (
          <p className='px-2 py-3 text-sm text-muted-foreground'>
            {labels.noMatch}
          </p>
        ) : (
          visible.map((choice) => {
            const checked = draft.includes(choice.value);
            return (
              <Button
                key={choice.value}
                type='button'
                role='option'
                aria-selected={checked}
                data-testid={`${id}-option-${choice.value}`}
                variant='ghost'
                className='h-auto w-full min-w-0 justify-start gap-2 whitespace-normal rounded-md px-2 py-1.5 text-left text-sm font-normal hover:bg-accent focus-visible:bg-accent'
                onClick={() => toggle(choice.value)}
              >
                <Checkbox
                  checked={checked}
                  tabIndex={-1}
                  aria-hidden='true'
                  className='pointer-events-none'
                />
                <span className='min-w-0 whitespace-normal break-words'>
                  {choice.label}
                </span>
                {checked ? (
                  <CheckIcon
                    aria-hidden='true'
                    className='ml-auto size-4 shrink-0 text-primary'
                  />
                ) : null}
              </Button>
            );
          })
        )}
      </div>
    </div>
  );

  const footer = (
    <>
      <Button type='button' variant='outline' onClick={() => setDraft([])}>
        {labels.clear}
      </Button>
      <Button
        type='button'
        onClick={() => {
          onChange(draft);
          setOpen(false);
        }}
      >
        {labels.confirm}
      </Button>
    </>
  );

  return (
    <>
      {trigger}
      {narrow ? (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent
            side='bottom'
            data-testid={`${id}-sheet`}
            className='h-dvh! max-h-dvh gap-0 rounded-none'
          >
            <SheetHeader>
              <SheetTitle>{labels.title}</SheetTitle>
              <SheetDescription>{labels.description}</SheetDescription>
            </SheetHeader>
            <div className='flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-2'>
              {body}
            </div>
            <SheetFooter className='flex-row justify-end border-t'>
              {footer}
            </SheetFooter>
          </SheetContent>
        </Sheet>
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            data-testid={`${id}-dialog`}
            className='flex flex-col overflow-hidden sm:max-w-lg'
          >
            <DialogHeader className='shrink-0'>
              <DialogTitle>{labels.title}</DialogTitle>
              <DialogDescription>{labels.description}</DialogDescription>
            </DialogHeader>
            <div className='-mx-6 flex min-h-0 flex-1 flex-col overflow-y-auto px-6'>
              {body}
            </div>
            <DialogFooter className='shrink-0'>{footer}</DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
