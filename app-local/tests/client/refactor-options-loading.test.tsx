/**
 * 选项加载的两个性能不变量：第一页拿到 total 后剩余页并发请求；同一 path 的二次挂载走缓存。
 * 测试用可控的应答延迟，让「并发」与「串行」在那里可以区分；数据全部编造。
 */
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { useOptionPage } from '../../client/components/erp/options';
import { PersonSelect } from '../../client/components/erp/person-select';

import { SELECT_LABELS } from '../helpers/search-select-harness';

const WAIT = { timeout: 15_000 };

function Probe({
  path,
  reloadLabel,
}: {
  readonly path: string;
  readonly reloadLabel?: string;
}): ReactElement {
  const { items, reload } = useOptionPage<string>(path, true, 2);
  return (
    <>
      <output data-testid='count'>{items ? items.length : 'pending'}</output>
      {reloadLabel ? <button onClick={reload}>{reloadLabel}</button> : null}
    </>
  );
}

describe('option loading', () => {
  it('requests all remaining pages together after the first one', async () => {
    const pages: (string | undefined)[] = [];
    let releaseSecond!: () => void;
    const secondPage = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    try {
      await renderWithApp(<Probe path='parallel-options' />, {
        fetch: answerApi(async (call: ApiCall) => {
          const page = call.query?.page as string | undefined;
          pages.push(page);
          if (page === '1') return { items: ['a', 'b'], total: 6 };
          if (page === '2') {
            await secondPage;
            return { items: ['c', 'd'], total: 6 };
          }
          return { items: ['e', 'f'], total: 6 };
        }),
      });

      // 第二页还扣着：串行瀑布不会发出第三页；一次 Promise.all 会一起发出。
      await waitFor(() => expect(pages).toContain('3'), WAIT);
      expect(pages.filter((page) => page === '1')).toHaveLength(1);

      await act(async () => {
        releaseSecond();
      });
      expect(await screen.findByTestId('count', {}, WAIT)).toHaveTextContent('6');
    } finally {
      releaseSecond();
    }
  });

  it('reuses cached items on a second mount, and reload still refetches', async () => {
    let rows = ['x'];
    const paths: string[] = [];
    const pages: (string | undefined)[] = [];
    const fetch = answerApi((call: ApiCall) => {
      paths.push(call.path);
      pages.push(call.query?.page as string | undefined);
      return { items: rows, total: rows.length };
    });

    function Host(): ReactElement {
      const [mounted, setMounted] = useState(true);
      return (
        <>
          <button onClick={() => setMounted((value) => !value)}>Toggle</button>
          {mounted ? (
            <Probe path='cache-options' reloadLabel='Reload' />
          ) : null}
        </>
      );
    }
    const view = await renderWithApp(<Host />, { fetch });
    expect(await screen.findByTestId('count', {}, WAIT)).toHaveTextContent('1');
    const firstPageCalls = (): number =>
      paths.filter(
        (path, index) => path === 'cache-options' && pages[index] === '1',
      ).length;
    expect(firstPageCalls()).toBe(1);

    // 同一个应用实例里卸载再挂载：缓存命中，第一页一次都不重发。
    await act(async () => {
      view.getByRole('button', { name: 'Toggle' }).click();
    });
    await act(async () => {
      view.getByRole('button', { name: 'Toggle' }).click();
    });
    expect(await screen.findByTestId('count', {}, WAIT)).toHaveTextContent('1');
    expect(firstPageCalls()).toBe(1);

    rows = ['x', 'y'];
    await act(async () => {
      view.getByRole('button', { name: 'Reload' }).click();
    });
    expect(await screen.findByTestId('count', {}, WAIT)).toHaveTextContent('2');
    expect(firstPageCalls()).toBe(2);
  });

  it('does not request person options while PersonSelect is disabled', async () => {
    const paths: string[] = [];
    function Host(): ReactElement {
      const [enabled, setEnabled] = useState(false);
      return (
        <>
          <button onClick={() => setEnabled(true)}>Enable</button>
          <PersonSelect
            value=''
            onChange={() => undefined}
            labels={SELECT_LABELS}
            enabled={enabled}
          />
          <Probe path='select-sentinel' />
        </>
      );
    }
    await renderWithApp(<Host />, {
      fetch: answerApi((call: ApiCall) => {
        paths.push(call.path);
        return { items: [], total: 0 };
      }),
    });

    // 先等到另一个选项请求落地，证明组件与 mock 都已经在跑，再断言人员端点一次没被碰。
    await waitFor(() => expect(paths).toContain('select-sentinel'), WAIT);
    expect(paths.filter((path) => path === 'person-options')).toHaveLength(0);

    await act(async () => {
      screen.getByRole('button', { name: 'Enable' }).click();
    });
    // 启用后仍要等输入：打开下拉不算搜索词。
    await userEvent.click(screen.getByRole('combobox', { name: 'Picker' }));
    await userEvent.type(await screen.findByPlaceholderText('Search', {}, WAIT), '张');
    await waitFor(() => expect(paths).toContain('person-options'), WAIT);
  });
});
