/**
 * 明细税率的共享控件（R-072）：档位下拉 + 可手输。
 *
 * `tax_rate` 字典的 `code` 是 TR-00 / TR-13 这种内部编码，`rate` 才是给明细填的数值；
 * 选项的 value 取 rate、label 取字典名称，输入默认显示 rate。档位之外还允许手输特殊税率
 * （免税、旧单据的零税率等），所以这里用项目内置的 `Combobox` 而不是纯 `Select`：
 * `autoComplete='none'` 让下拉始终列出全部档位，打字只改输入值、不筛掉列表。
 *
 * 文案（label / rangeError）由调用方从各自 locale 传入，控件本身不调用 `t()`；
 * 单位 `%` 是符号，不是需要翻译的词条。
 */
import { useMemo } from 'react';

import { fieldErrorId } from './field-error-id.js';
import type { OptionChoice } from './options.js';

import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '#components/ui/combobox';
import {
  InputGroupAddon,
  InputGroupText,
} from '#components/ui/input-group';

export interface TaxRateFieldProps {
  readonly id?: string;
  /** 无障碍名称，格子里的调用方传「税率，第 N 行」。 */
  readonly label: string;
  /** 受控值：数值字符串，空串是空值。 */
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** 字典档位，value 是 rate、label 是名称。 */
  readonly choices: readonly OptionChoice[];
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly error?: string;
  /** 超出 0–100 时的提示，由调用方给译文。 */
  readonly rangeError?: string;
  readonly placeholder?: string;
  readonly className?: string;
}

/** 与 NumberField 同一套清理规则：不许负号、最多两位小数。 */
function cleanRateInput(raw: string): string {
  const next = raw.replace(/,/g, '').replace(/[^0-9.]/g, '');
  const dot = next.indexOf('.');
  if (dot === -1) return next;
  const [whole, fraction = ''] = next.split('.');
  return `${whole}.${fraction.slice(0, 2)}`;
}

export function TaxRateField({
  id,
  label,
  value,
  onChange,
  choices,
  disabled,
  required,
  error,
  rangeError,
  placeholder,
  className,
}: TaxRateFieldProps) {
  const items = useMemo(() => choices.map((choice) => choice.value), [choices]);
  const labels = useMemo(
    () => new Map(choices.map((choice) => [choice.value, choice.label])),
    [choices],
  );
  const numeric = Number(value);
  const outOfRange =
    value.trim() !== '' &&
    Number.isFinite(numeric) &&
    (numeric < 0 || numeric > 100);
  const message = error ?? (outOfRange ? rangeError : undefined);
  const describedBy = message && id ? fieldErrorId(id) : undefined;

  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <Combobox
        items={items}
        itemToStringLabel={(itemValue: string) => itemValue}
        value={value || null}
        disabled={disabled}
        autoComplete='none'
        onValueChange={(next) => onChange(next === null ? '' : String(next))}
        onInputValueChange={(text, details) => {
          // 选中档位时 base-ui 也会改输入文字，那时走 onValueChange 回传 rate；
          // 只有真正打字/清空才把输入框的文字当成手输值。
          if (details.reason === 'input-change' || details.reason === 'input-clear') {
            onChange(cleanRateInput(text));
          }
        }}
      >
        <ComboboxInput
          id={id}
          aria-label={label}
          aria-required={required || undefined}
          aria-invalid={Boolean(error) || outOfRange || undefined}
          aria-describedby={describedBy}
          placeholder={placeholder}
          className={className}
        >
          <InputGroupAddon align='inline-end'>
            <InputGroupText>%</InputGroupText>
          </InputGroupAddon>
        </ComboboxInput>
        {/* 行内税率输入框很窄；弹层跟着触发器宽度会把档位名竖排，给一个可读的最小宽度。 */}
        <ComboboxContent className='min-w-[12rem]'>
          <ComboboxList>
            {(itemValue: string) => (
              <ComboboxItem key={itemValue} value={itemValue}>
                <span className='min-w-0 whitespace-normal break-words'>
                  {labels.get(itemValue) ?? itemValue}
                </span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {message ? (
        <p
          id={id ? fieldErrorId(id) : undefined}
          role='alert'
          className='text-sm text-destructive'
        >
          {message}
        </p>
      ) : null}
    </div>
  );
}
