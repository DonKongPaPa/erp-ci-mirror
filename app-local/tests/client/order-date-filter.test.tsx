import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useSearchParams } from 'react-router';
import { describe, expect, it } from 'vitest';

import { DateFilter } from '../../client/pages/orders/fields.js';
import { dayEnd, dayStart, parseDate } from '../../client/pages/orders/model.js';

const WAIT = { timeout: 15_000 };

/** 11 个列表共用的筛选：地址栏两个条件各自写回，和 list-state 的 setFilter 一样。 */
function Harness() {
  const [params, setParams] = useSearchParams();
  const setFilter = (key: string, value: string): void => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };
  return (
    <>
      <output data-testid='location'>{params.toString()}</output>
      <DateFilter
        label='From'
        value={params.get('from') ?? ''}
        onChange={(value) => setFilter('from', value)}
      />
      <DateFilter
        label='To'
        value={params.get('to') ?? ''}
        end
        onChange={(value) => setFilter('to', value)}
      />
    </>
  );
}

describe('shared order date filter', () => {
  it('puts both filter days in the URL and removes both when cleared', async () => {
    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    );

    const from = await screen.findByLabelText('From', {}, WAIT);
    const to = await screen.findByLabelText('To', {}, WAIT);
    // 应用级 DatePicker 是可打字的文本框，日历从按钮打开，不再是浏览器原生日期控件。
    expect(from).toHaveAttribute('type', 'text');
    expect(to).toHaveAttribute('type', 'text');

    fireEvent.change(from, { target: { value: '2026-11-01' } });
    fireEvent.change(to, { target: { value: '2026-11-30' } });
    // value 变了会重画输入框，重新取节点，别拿旧引用断言。
    expect(await screen.findByLabelText('From', {}, WAIT)).toHaveValue(
      '2026-11-01',
    );
    expect(await screen.findByLabelText('To', {}, WAIT)).toHaveValue(
      '2026-11-30',
    );

    // 端点要的是带时区的 ISO 串，URL 里存的就是这两个 YYYY-MM-DD 日子换算出来的值。
    // 用同一个换算函数算期望值，测试就不依赖跑在哪个时区。
    const location = screen.getByTestId('location');
    const stored = new URLSearchParams(location.textContent ?? '');
    expect(stored.get('from')).toBe(dayStart(parseDate('2026-11-01')!));
    expect(stored.get('to')).toBe(dayEnd(parseDate('2026-11-30')!));

    fireEvent.change(await screen.findByLabelText('From', {}, WAIT), {
      target: { value: '' },
    });
    fireEvent.change(await screen.findByLabelText('To', {}, WAIT), {
      target: { value: '' },
    });
    expect(location).not.toHaveTextContent('from=');
    expect(location).not.toHaveTextContent('to=');
  });
});
