import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import type {
  ArchiveSelectProps,
  SearchSelectLabels,
} from '../../client/components/erp/search-select';

export const SELECT_LABELS: SearchSelectLabels = {
  ariaLabel: 'Picker',
  placeholder: 'Please select',
  searchLabel: 'Search',
  emptyLabel: 'No results',
  loadingLabel: 'Loading data',
  errorLabel: 'Load failed',
  retryLabel: 'Retry',
  clearLabel: 'Clear',
};

/** 选项页一页读完，不让 useOptionPage 再要第二页。 */
export function paged(rows: readonly unknown[]): unknown {
  return { items: rows, total: rows.length, page: 1, pageSize: 100 };
}

export interface SelectCase {
  readonly name: string;
  readonly path: string;
  readonly rows: readonly Record<string, unknown>[];
  readonly Control: (props: ArchiveSelectProps) => ReactElement;
  readonly firstLabel: string;
  readonly firstValue: string;
  readonly secondLabel: string;
  readonly filterTerm: string;
  /** 人员用例用：数据里带了也不能显示的字段值。 */
  readonly forbidden?: readonly string[];
  /** 物料用例用：额外端点（单位字典）的应答。 */
  readonly respond?: (call: ApiCall) => unknown;
}

function defaultRespond(path: string, rows: readonly Record<string, unknown>[]) {
  return (call: ApiCall): unknown => {
    if (call.path !== path) return paged([]);
    const page = call.query?.page;
    return page === undefined || page === '1' ? paged(rows) : paged([]);
  };
}

function failed(): Response {
  return new Response(JSON.stringify({ error: { message: 'boom' } }), {
    status: 500,
    headers: { 'content-type': 'application/json' },
  });
}

/** 五个档案下拉共用的行为用例：渲染/过滤/回传/清空/键盘/失败不白屏。 */
export function runSelectSuite(testCase: SelectCase): void {
  const {
    name,
    path,
    rows,
    Control,
    firstLabel,
    firstValue,
    secondLabel,
    filterTerm,
    forbidden = [],
    respond = defaultRespond(path, rows),
  } = testCase;

  function Host(): ReactElement {
    const [value, setValue] = useState('');
    return (
      <>
        <output data-testid='value'>{value}</output>
        <Control
          value={value}
          onChange={setValue}
          labels={SELECT_LABELS}
        />
      </>
    );
  }

  async function renderControl(loadFailed = false) {
    return renderWithApp(
      <Host />,
      {
        fetch: answerApi((call) => (loadFailed ? failed() : respond(call))),
      },
    );
  }

  describe(`${name}`, () => {
    it('renders the empty-state label and returns the selected id', async () => {
      await renderControl();
      const trigger = await screen.findByRole('combobox', { name: 'Picker' });
      expect(trigger).toHaveTextContent('Please select');
      await userEvent.click(trigger);
      const option = await screen.findByText(firstLabel, {}, { timeout: 15_000 });
      await userEvent.click(option);
      expect(screen.getByTestId('value')).toHaveTextContent(firstValue);
      expect(screen.getByRole('combobox', { name: 'Picker' })).toHaveTextContent(
        firstLabel,
      );
    });

    it('filters by typing and keeps only matching options', async () => {
      await renderControl();
      await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
      await screen.findByText(secondLabel, {}, { timeout: 15_000 });
      await userEvent.type(screen.getByPlaceholderText('Search'), filterTerm);
      await waitFor(
        () => expect(screen.queryByText(secondLabel)).not.toBeInTheDocument(),
        { timeout: 15_000 },
      );
      expect(screen.getByText(firstLabel)).toBeInTheDocument();
    });

    it('supports keyboard selection with ArrowDown and Enter', async () => {
      await renderControl();
      await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
      const input = await screen.findByPlaceholderText('Search', {}, { timeout: 15_000 });
      await userEvent.type(input, filterTerm);
      await userEvent.keyboard('{ArrowDown}{Enter}');
      await waitFor(
        () => expect(screen.getByTestId('value')).toHaveTextContent(firstValue),
        { timeout: 15_000 },
      );
    });

    it('clears back to the empty-state label', async () => {
      await renderControl();
      await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
      await userEvent.click(await screen.findByText(firstLabel, {}, { timeout: 15_000 }));
      expect(screen.getByTestId('value')).toHaveTextContent(firstValue);
      await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
      expect(screen.getByTestId('value')).toBeEmptyDOMElement();
      expect(screen.getByRole('combobox', { name: 'Picker' })).toHaveTextContent(
        'Please select',
      );
    });

    it('shows an error message instead of a blank screen when loading fails', async () => {
      await renderControl(true);
      const trigger = await screen.findByRole('combobox', { name: 'Picker' });
      await userEvent.click(trigger);
      expect(await screen.findByText('Load failed', {}, { timeout: 15_000 })).toBeVisible();
      expect(screen.getByRole('combobox', { name: 'Picker' })).toBeInTheDocument();
    });

    if (forbidden.length > 0) {
      it('never shows email or phone columns in the options', async () => {
        await renderControl();
        await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
        await screen.findByText(firstLabel, {}, { timeout: 15_000 });
        for (const text of forbidden) {
          expect(screen.queryByText(text)).not.toBeInTheDocument();
        }
      });
    }
  });
}
