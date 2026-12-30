import { NavigationGuardProvider } from '@nocobase/app-client';
import {
  createTestI18nRuntime,
  TestI18nProvider,
} from '@nocobase/i18n/testing';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  MemoryRouter,
  Outlet,
  Route,
  Routes,
  type ReactElement,
} from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FormDialog,
  FormField,
  FormGrid,
  type FieldErrors,
  type FormApi,
} from '../../client/components/erp/form-dialog.js';
import { Input } from '../../client/components/ui/input.js';
import enUS from '../../client/locales/en-US.js';

const T = 15_000;
const WAIT = { timeout: T };

const runtime = await createTestI18nRuntime({
  application: { namespace: '@nocobase/app-template-default', resources: enUS },
});

function I18n({ children }: { readonly children: ReactElement }): ReactElement {
  return <TestI18nProvider runtime={runtime}>{children}</TestI18nProvider>;
}

interface Values {
  readonly name: string;
  readonly start: string;
  readonly end: string;
}

const EMPTY: Values = { name: '', start: '', end: '' };

/** 一张最小表单：name 必填且至少三位，start 必填，end 不得早于 start。 */
function validate(values: Values): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  const name = values.name.trim();
  if (!name) errors.name = 'Name is required';
  else if ([...name].length < 3) errors.name = 'Name too short';
  if (!values.start.trim()) errors.start = 'Start is required';
  if (values.end && values.start && values.end < values.start)
    errors.end = 'End must be after start';
  return errors;
}

function TextCell({
  form,
  field,
  label,
}: {
  readonly form: FormApi<Values>;
  readonly field: keyof Values;
  readonly label: string;
}): ReactElement {
  return (
    <FormField name={field} label={label} required={field !== 'end'}>
      {(id, invalid, describedBy) => (
        <Input
          id={id}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          value={form.values[field]}
          onChange={(event) => form.set(field, event.target.value)}
        />
      )}
    </FormField>
  );
}

function BlurForm({
  relatedFields,
  save = vi.fn(async () => undefined),
}: {
  readonly relatedFields?: Readonly<Record<string, readonly string[]>>;
  readonly save?: (values: Values) => Promise<undefined>;
}): ReactElement {
  return (
    <FormDialog
      title='Blur test'
      submitLabel='Save'
      initialValues={EMPTY}
      validate={validate}
      relatedFields={relatedFields}
      blockSubmitOn={['name']}
      save={save}
      onSuccess={() => undefined}
    >
      {(form) => (
        <FormGrid>
          <TextCell form={form} field='name' label='Name' />
          <TextCell form={form} field='start' label='Start' />
          <TextCell form={form} field='end' label='End' />
        </FormGrid>
      )}
    </FormDialog>
  );
}

function mount(
  relatedFields?: Readonly<Record<string, readonly string[]>>,
  save?: (values: Values) => Promise<undefined>,
) {
  return render(
    <MemoryRouter basename='/main' initialEntries={['/main/things/new']}>
      <NavigationGuardProvider>
        <Routes>
          <Route
            path='/things'
            element={
              <>
                <span>Things</span>
                <Outlet />
              </>
            }
          >
            <Route
              path='new'
              element={save ? <BlurForm relatedFields={relatedFields} save={save} /> : <BlurForm relatedFields={relatedFields} />}
            />
          </Route>
        </Routes>
      </NavigationGuardProvider>
    </MemoryRouter>,
    { wrapper: I18n },
  );
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue(
    [] as unknown as DOMRectList,
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('FormDialog 失焦校验', () => {
  it('必填字段失焦且为空，当场出现红字，且红字与输入框用 aria 关联', async () => {
    mount();
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await userEvent.click(name);
    await userEvent.tab();
    const message = await screen.findByText('Name is required', {}, WAIT);
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    expect(message).toBeVisible();
    expect(name).toHaveAttribute('aria-describedby', message.id);
  });

  it('输入过程中不弹红字，离开字段后才校验', async () => {
    mount();
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await userEvent.click(name);
    await userEvent.type(name, '12');
    // 还没离开字段：即使值不合法也不该报红。
    // eslint-disable-next-line app-local/no-sync-query-after-action -- 断言的是未出现的元素（只许用于断言不出现，findBy/waitFor 等不到，前面须有 await 稳态动作）
    expect(screen.queryByText('Name too short')).toBeNull();
    await userEvent.tab();
    expect(await screen.findByText('Name too short', {}, WAIT)).toBeVisible();
  });

  it('改成合法值再失焦，红字当场消失', async () => {
    mount();
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await userEvent.click(name);
    await userEvent.tab();
    expect(await screen.findByText('Name is required', {}, WAIT)).toBeVisible();
    await userEvent.clear(name);
    await userEvent.type(name, 'Alice');
    await userEvent.tab();
    await waitFor(
      () => expect(screen.queryByText('Name is required')).toBeNull(),
      WAIT,
    );
    expect(name).toHaveAttribute('aria-invalid', 'false');
  });

  it('跨字段规则：相关字段失焦时，另一字段的红字跟着重算（无需表单声明）', async () => {
    mount();
    const start = await screen.findByRole('textbox', { name: 'Start' }, WAIT);
    const end = await screen.findByRole('textbox', { name: 'End' }, WAIT);
    await userEvent.type(start, '2024-01-01');
    await userEvent.tab();
    await userEvent.type(end, '2024-02-01');
    await userEvent.tab();
    // eslint-disable-next-line app-local/no-sync-query-after-action -- 断言的是未出现的元素（只许用于断言不出现，findBy/waitFor 等不到，前面须有 await 稳态动作）
    expect(screen.queryByText('End must be after start')).toBeNull();
    // 改开始日并失焦，End 上的跨字段错误应一起重算出来。
    await userEvent.clear(start);
    await userEvent.type(start, '2024-03-01');
    await userEvent.tab();
    expect(
      await screen.findByText('End must be after start', {}, WAIT),
    ).toBeVisible();
  });

  it('跨字段规则：声明 relatedFields 后，未失焦的关联字段也会被一起激活', async () => {
    mount({ start: ['end'], end: ['start'] });
    const start = await screen.findByRole('textbox', { name: 'Start' }, WAIT);
    const end = await screen.findByRole('textbox', { name: 'End' }, WAIT);
    // End 只改值、不失焦；Start 失焦时通过 relatedFields 把 End 一并激活。
    fireEvent.change(end, { target: { value: '2024-01-01' } });
    await userEvent.click(start);
    await userEvent.type(start, '2024-03-01');
    await userEvent.tab();
    expect(
      await screen.findByText('End must be after start', {}, WAIT),
    ).toBeVisible();
  });

  it('提交时仍然全量校验，未失焦字段的错也一并标出', async () => {
    mount();
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await userEvent.type(name, 'Alice');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Start is required', {}, WAIT)).toBeVisible();
  });

  it('失焦只标当前字段，别的字段的错不被提前标红', async () => {
    mount();
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await userEvent.type(name, 'Alice');
    await userEvent.tab();
    // Start 从未失焦，它的必填错不该提前出现。
    // eslint-disable-next-line app-local/no-sync-query-after-action -- 断言的是未出现的元素（只许用于断言不出现，findBy/waitFor 等不到，前面须有 await 稳态动作）
    expect(screen.queryByText('Start is required')).toBeNull();
    // eslint-disable-next-line app-local/no-sync-query-after-action -- 断言的是未出现的元素（只许用于断言不出现，findBy/waitFor 等不到，前面须有 await 稳态动作）
    expect(screen.queryByText('Name is required')).toBeNull();
  });

  it('一个字段都没碰过直接提交，所有必填项都标红', async () => {
    mount();
    await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    // 等最后一项也出现再断言，避免 findAllByText 在第一项出现时就提前返回。
    await screen.findByText('Start is required', {}, WAIT);
    expect(await screen.findAllByText('Name is required', {}, WAIT)).toHaveLength(1);
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });

  it('先失焦一个字段标红再提交，提交仍跑全量，别的必填项也标红', async () => {
    mount();
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await userEvent.click(name);
    await userEvent.tab();
    expect(await screen.findByText('Name is required', {}, WAIT)).toBeVisible();
    // Name 在 blockSubmitOn 里且有红字；这只该影响异步查重的禁用，不该挡住提交。
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Start is required', {}, WAIT)).toBeVisible();
    expect(screen.getByText('Name is required')).toBeVisible();
  });
});

describe('R-146 FormDialog 提交同步锁', () => {
  it('保存同一任务连点两次只调用一次 save，第一击后按钮已置忙', async () => {
    let settle!: () => void;
    const save = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          settle = () => resolve(undefined);
        }),
    );
    mount(undefined, save);
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    const start = await screen.findByRole('textbox', { name: 'Start' }, WAIT);
    await userEvent.type(name, 'Alice');
    await userEvent.type(start, '2024-01-01');
    const button = await screen.findByRole('button', { name: 'Save' }, WAIT);
    await act(async () => {
      button.click();
      expect(
        button.disabled || button.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => settle());
  });
});

