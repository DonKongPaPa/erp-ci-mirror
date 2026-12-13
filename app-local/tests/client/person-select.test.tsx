import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { PersonSelect } from '../../client/components/erp/person-select';
import type { SearchSelectLabels } from '../../client/components/erp/search-select';

const WAIT = { timeout: 15_000 };

const LABELS: SearchSelectLabels = {
  ariaLabel: 'Picker',
  placeholder: 'Please select',
  searchLabel: 'Search',
  emptyLabel: 'No results',
  loadingLabel: 'Loading data',
  errorLabel: 'Load failed',
  retryLabel: 'Retry',
  clearLabel: 'Clear',
  searchPrompt: 'Type a name',
};

const ROWS = [
  {
    userId: 'u-1',
    name: 'Test Person One',
    departmentId: 'd-1',
    departmentName: 'Test Department One',
    // 收窄端点不会回这些列；即使夹具里有，选项里也不能出现。
    email: 'person-one@example.invalid',
    phone: '10000000000',
  },
  {
    userId: 'u-2',
    name: 'Test Person Two',
    departmentId: 'd-1',
    departmentName: 'Test Department One',
  },
];

/** 只按 q 回匹配行；所有请求都记下来，供「不带 q 的请求不存在」断言。 */
function personApi(calls: ApiCall[], fail = false) {
  return answerApi((call: ApiCall) => {
    if (call.path !== 'person-options') return { items: [], total: 0 };
    calls.push(call);
    if (fail) {
      return new Response(JSON.stringify({ error: { message: 'boom' } }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }
    const q = String(call.query?.q ?? '').toLowerCase();
    const items = ROWS.filter((row) => row.name.toLowerCase().includes(q));
    return { items, total: items.length, page: 1, pageSize: 20 };
  });
}

function Host({
  selected,
  initial = '',
}: {
  readonly selected?: {
    readonly userId: string;
    readonly name: string;
    readonly departmentName?: string | null;
  };
  readonly initial?: string;
}): ReactElement {
  const [value, setValue] = useState(initial);
  return (
    <>
      <output data-testid='value'>{value}</output>
      <PersonSelect
        value={value}
        onChange={setValue}
        labels={LABELS}
        selected={selected}
      />
    </>
  );
}

describe('PersonSelect', () => {
  it('shows a prompt before typing, sends no request, then searches with q', async () => {
    const calls: ApiCall[] = [];
    await renderWithApp(<Host />, { fetch: personApi(calls) });

    const trigger = await screen.findByRole('combobox', { name: 'Picker' });
    await userEvent.click(trigger);
    expect(await screen.findByText('Type a name', {}, WAIT)).toBeVisible();
    expect(screen.queryByText('Test Person One')).not.toBeInTheDocument();
    // 打开下拉不算输入：一条请求都不发。
    await waitFor(() => expect(calls).toHaveLength(0), WAIT);

    await userEvent.type(await screen.findByPlaceholderText('Search', {}, WAIT), 'One');
    const option = await screen.findByText(
      'Test Person One · Test Department One',
      {},
      WAIT,
    );
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => String(call.query?.q ?? '') !== '')).toBe(true);
    expect(String(calls.at(-1)?.query?.q).toLowerCase()).toContain('one');

    await userEvent.click(option);
    await waitFor(
      () => expect(screen.getByTestId('value')).toHaveTextContent('u-1'),
      WAIT,
    );
    await waitFor(
      () =>
        expect(screen.getByRole('combobox', { name: 'Picker' })).toHaveTextContent(
          'Test Person One · Test Department One',
        ),
      WAIT,
    );
  });

  it('supports keyboard selection with ArrowDown and Enter', async () => {
    const calls: ApiCall[] = [];
    await renderWithApp(<Host />, { fetch: personApi(calls) });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
    const input = await screen.findByPlaceholderText('Search', {}, WAIT);
    await userEvent.type(input, 'Two');
    await screen.findByText('Test Person Two · Test Department One', {}, WAIT);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await waitFor(
      () => expect(screen.getByTestId('value')).toHaveTextContent('u-2'),
      WAIT,
    );
  });

  it('clears back to the empty-state label', async () => {
    const calls: ApiCall[] = [];
    await renderWithApp(<Host />, { fetch: personApi(calls) });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
    await userEvent.type(await screen.findByPlaceholderText('Search', {}, WAIT), 'One');
    await userEvent.click(
      await screen.findByText('Test Person One · Test Department One', {}, WAIT),
    );
    await waitFor(
      () => expect(screen.getByTestId('value')).toHaveTextContent('u-1'),
      WAIT,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(
      () => expect(screen.getByTestId('value')).toBeEmptyDOMElement(),
      WAIT,
    );
    await waitFor(
      () =>
        expect(screen.getByRole('combobox', { name: 'Picker' })).toHaveTextContent(
          'Please select',
        ),
      WAIT,
    );
  });

  it('echoes the selected person from the record without a request', async () => {
    const calls: ApiCall[] = [];
    await renderWithApp(
      <Host
        initial='u-9'
        selected={{ userId: 'u-9', name: 'Known Person', departmentName: 'Known Dept' }}
      />,
      { fetch: personApi(calls) },
    );
    expect(
      await screen.findByRole('combobox', { name: 'Picker' }, WAIT),
    ).toHaveTextContent('Known Person · Known Dept');
    expect(calls).toHaveLength(0);
  });

  it('caps the popup min-width to the available width instead of the fixed anchor floor', async () => {
    const calls: ApiCall[] = [];
    await renderWithApp(<Host />, { fetch: personApi(calls) });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
    // 等浮层真的挂上，再读它带的宽度类（jsdom 没有布局，只能钉住类名）。
    await screen.findByPlaceholderText('Search', {}, WAIT);
    const popup = document.querySelector('[data-slot="combobox-content"]');
    expect(popup).not.toBeNull();
    const classes = popup?.className ?? '';
    // 375 宽时固定的「锚点 + 间距」下限会盖过 max-width，面板右缘超出视口。
    expect(classes).not.toContain(
      'min-w-[calc(var(--anchor-width)+--spacing(7))]',
    );
    expect(classes).toContain(
      'min-w-[min(calc(var(--anchor-width)+--spacing(7)),var(--available-width))]',
    );
    expect(classes).toContain('max-w-(--available-width)');
  });

  it('shows an error message instead of a blank screen when loading fails', async () => {
    const calls: ApiCall[] = [];
    await renderWithApp(<Host />, { fetch: personApi(calls, true) });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
    await userEvent.type(await screen.findByPlaceholderText('Search', {}, WAIT), 'One');
    expect(await screen.findByText('Load failed', {}, WAIT)).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Picker' })).toBeInTheDocument();
  });

  it('never shows email or phone columns in the options', async () => {
    const calls: ApiCall[] = [];
    await renderWithApp(<Host />, { fetch: personApi(calls) });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
    await userEvent.type(await screen.findByPlaceholderText('Search', {}, WAIT), 'One');
    await screen.findByText('Test Person One · Test Department One', {}, WAIT);
    expect(screen.queryByText('person-one@example.invalid')).not.toBeInTheDocument();
    expect(screen.queryByText('10000000000')).not.toBeInTheDocument();
  });
});
