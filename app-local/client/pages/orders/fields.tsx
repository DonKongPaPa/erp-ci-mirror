import {
  Dash,
  PageField,
  CellField,
  SelectField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';

import { type ReactElement } from 'react';

import { DateField } from '#components/erp/date-field';
import { StatusBadge } from '#components/status-badge';

import type { OrderKindDef } from './kinds.js';
import { dateFromIso, dayEnd, dayStart, parseDate } from './model.js';
import type { Order } from './client.js';
import type { Item } from './reference.js';

/** 状态徽标：草稿、已取消灰，进行中蓝，完成绿；没登记的状态照端点的值显示。 */
export function OrderStatusBadge({
  def,
  order,
}: {
  readonly def: OrderKindDef;
  readonly order: Pick<Order, 'status' | 'apiStatus'>;
}): ReactElement {
  const { t } = useTranslation();
  const entry = def.statuses.find((item) => item.value === order.status);
  return (
    <StatusBadge size='sm' tone={entry?.tone ?? 'neutral'}>
      {entry ? t(`${def.l}.status.${entry.value}`) : order.apiStatus}
    </StatusBadge>
  );
}

/** 明细里的物料：编码、名称、规格三行；档案还没读到时先画「—」。 */
export function ItemCell({
  item,
}: {
  readonly item: Item | undefined;
}): ReactElement {
  if (!item) return <Dash />;
  return (
    <span className='flex min-w-0 flex-col'>
      <span className='font-medium tabular-nums'>{item.code}</span>
      <span className='wrap-anywhere'>{item.name}</span>
      {item.spec ? (
        <span className='wrap-anywhere text-muted-foreground'>{item.spec}</span>
      ) : null}
    </span>
  );
}

/**
 * 展开筛选里的一个日子：共享日期字段给出 `YYYY-MM-DD`，换算成带时区的 ISO 串再写地址栏。
 * 地址栏里记的是带时区的 ISO 时间串（端点 `from` / `to` 的写法）。地址栏的值被别处改了
 * （「清空筛选」、浏览器后退）就按新值重画一个输入框。
 */
export function DateFilter({
  label,
  value,
  end = false,
  onChange,
}: {
  readonly label: string;
  /** 地址栏里的值（ISO 时间串），空串就是没筛。 */
  readonly value: string;
  /** `to` 含端点，取这一天的最后一毫秒。 */
  readonly end?: boolean;
  readonly onChange: (iso: string) => void;
}): ReactElement {
  return (
    <DateInput
      key={`${value}|${end}`}
      label={label}
      initial={dateFromIso(value) ?? ''}
      value={value}
      end={end}
      onChange={onChange}
    />
  );
}

function DateInput({
  label,
  initial,
  value,
  end,
  onChange,
}: {
  readonly label: string;
  readonly initial: string;
  readonly value: string;
  readonly end: boolean;
  readonly onChange: (iso: string) => void;
}): ReactElement {
  const commit = (text: string): void => {
    if (!text) {
      if (value) onChange('');
      return;
    }
    const day = parseDate(text);
    if (!day) return;
    const iso = end ? dayEnd(day) : dayStart(day);
    if (iso !== value) onChange(iso);
  };
  return (
    <DateField
      className='w-44'
      label={label}
      value={initial}
      onChange={commit}
    />
  );
}

export { Dash, PageField, CellField, SelectField };
