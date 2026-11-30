import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { departmentChoices } from '../../client/components/erp/options';
import { DepartmentSelect } from '../../client/components/erp/department-select';
import {
  SELECT_LABELS,
  runSelectSuite,
} from '../helpers/search-select-harness';

const ROWS = [
  { id: 'd-1', name: 'Test Department One' },
  { id: 'd-2', name: 'Test Department Two' },
];

/** The real `/department-options` answers `{ items }` once: no `total`, no paging. */
function departmentAnswer(
  rows: readonly { id: string; name: string }[],
): (call: ApiCall) => unknown {
  return (call) =>
    call.path === 'department-options' ? { items: rows } : { items: [] };
}

runSelectSuite({
  name: 'DepartmentSelect',
  path: 'department-options',
  rows: ROWS,
  Control: DepartmentSelect,
  firstLabel: 'Test Department One',
  firstValue: 'd-1',
  secondLabel: 'Test Department Two',
  filterTerm: 'Department One',
  respond: departmentAnswer(ROWS),
});

describe('DepartmentSelect against a no-total endpoint', () => {
  async function openWith(rows: readonly { id: string; name: string }[]) {
    const calls: ApiCall[] = [];
    function Host(): ReactElement {
      const [value, setValue] = useState('');
      return (
        <DepartmentSelect value={value} onChange={setValue} labels={SELECT_LABELS} />
      );
    }
    await renderWithApp(<Host />, {
      fetch: answerApi((call) => {
        calls.push(call);
        return departmentAnswer(rows)(call);
      }),
    });
    await userEvent.click(await screen.findByRole('combobox', { name: 'Picker' }));
    await screen.findByText('Test Department One', {}, { timeout: 15_000 });
    return calls.filter((call) => call.path === 'department-options');
  }

  it('fetches the one-page endpoint once and shows each value once', async () => {
    const calls = await openWith(ROWS);
    expect(calls).toHaveLength(1);
    const options = await screen.findAllByRole('option', {}, { timeout: 15_000 });
    const values = options.map((option) => option.textContent);
    expect(values).toEqual(ROWS.map((row) => row.name));
    expect(new Set(values).size).toBe(values.length);
  });

  it('dedupes repeated values from another no-total endpoint', () => {
    const choices = departmentChoices([
      { id: 'd-1', name: 'Test Department One' },
      { id: 'd-1', name: 'Test Department One' },
      { id: 'd-2', name: 'Test Department Two' },
    ]);
    expect(choices.map((choice) => choice.value)).toEqual(['d-1', 'd-2']);
  });
});
