import { renderWithApp } from '@nocobase/app-testing/client';
import type { ColumnDef } from '@tanstack/react-table';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { DataTable } from '../../client/components/data-table/index.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

/**
 * A5 事故的共用组件回归：DataTable 的列定义每次渲染都重建内联 cell 闭包时，
 * 格里的输入框不能被重挂（焦点掉到 BODY、逐字键入丢字符）。
 * TanStack 8.21 的 flexRender 会把新函数当新组件类型 createElement，DataTable 固定包一层
 * CellContent 后按元素类型更新，DOM 与焦点保留；带 hooks 的 cell 组件仍各自持有实例。
 */
const namespace = '@nocobase/data-table-cell-focus-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

type Row = { id: string; qty: string };

function CounterCell(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <button type='button' onClick={() => setCount((value) => value + 1)}>
      count:{count}
    </button>
  );
}

function Harness(): ReactElement {
  const [rows, setRows] = useState<Row[]>([{ id: 'r1', qty: '' }]);
  const setQty = (next: string): void => {
    setRows((old) =>
      old.map((row) => (row.id === 'r1' ? { ...row, qty: next } : row)),
    );
  };
  // 每次渲染重建 columns 与内联 cell 箭头：与业务表单里的写法一致。
  const columns: ColumnDef<Row>[] = [
    {
      id: 'qty',
      header: 'Quantity',
      cell: ({ row }) => (
        <input
          aria-label='Quantity'
          value={row.original.qty}
          onChange={(event) => setQty(event.target.value)}
        />
      ),
    },
    { id: 'counter', header: 'Counter', cell: CounterCell },
  ];
  return (
    <DataTable
      columns={columns}
      data={rows}
      showSelectedCount={false}
      pagination={false}
    />
  );
}

async function renderTable() {
  await renderWithApp(<Harness />, { namespace, namespaces });
}

describe('DataTable 单元格在列定义重建时保留 DOM 与焦点', () => {
  it('逐字键入 10：输入框不失焦、DOM 节点不替换、值完整', async () => {
    const user = userEvent.setup();
    await renderTable();
    const input = await screen.findByRole('textbox', { name: 'Quantity' });
    await user.click(input);
    for (const [index, char] of ['1', '0'].entries()) {
      await user.keyboard(char);
      expect(document.activeElement).toBe(input);
      expect(input.isConnected).toBe(true);
      expect(input).toHaveValue(['1', '10'][index]);
    }
    expect(input).toHaveValue('10');
    expect(
      await screen.findAllByRole('textbox', { name: 'Quantity' }),
    ).toHaveLength(1);
  });

  it('带 hooks 的 cell 组件仍有独立实例，父级重渲染后状态保留', async () => {
    const user = userEvent.setup();
    await renderTable();
    const counter = await screen.findByRole('button', { name: 'count:0' });
    await user.click(counter);
    expect(counter).toHaveTextContent('count:1');
    const input = await screen.findByRole('textbox', { name: 'Quantity' });
    await user.click(input);
    await user.keyboard('1');
    await user.keyboard('0');
    expect(
      await screen.findByRole('button', { name: 'count:1' }),
    ).toHaveTextContent('count:1');
    await user.click(screen.getByRole('button', { name: 'count:1' }));
    expect(
      await screen.findByRole('button', { name: 'count:2' }),
    ).toHaveTextContent('count:2');
  });
});
