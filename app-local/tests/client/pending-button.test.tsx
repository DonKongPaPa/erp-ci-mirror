import { createRef, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PendingButton } from '../../client/components/pending-button';
import { useSubmission } from '@nocobase/app-client';

function Editor({ operation }: { readonly operation: () => Promise<void> }) {
  const submission = useSubmission({ scope: 'pending-button-test' });
  return (
    <form
      aria-label='Editor'
      onSubmit={(event) => {
        event.preventDefault();
        void submission
          .run({ name: 'Draft' }, operation)
          .catch(() => undefined);
      }}
    >
      <input aria-label='Name' defaultValue='Draft' />
      <output data-testid='recoverable'>{String(submission.pending)}</output>
      <PendingButton
        type='submit'
        busy={submission.submitting}
        pendingLabel='Saving'
      >
        Save
      </PendingButton>
    </form>
  );
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
it('locks immediately, preserves native props/ref, announces once and clears on completion', () => {
  const ref = createRef<HTMLButtonElement>();
  const view = render(
    <PendingButton
      ref={ref}
      form='editor'
      type='submit'
      busy={false}
      pendingLabel='Saving changes'
    >
      Save
    </PendingButton>,
  );
  expect(ref.current).toBe(
    screen.getByRole('button', { name: 'Save', exact: true }),
  );
  view.rerender(
    <PendingButton
      ref={ref}
      form='editor'
      type='submit'
      busy
      pendingLabel='Saving changes'
    >
      Save
    </PendingButton>,
  );
  expect(ref.current).toBeDisabled();
  expect(ref.current).toHaveAttribute('aria-busy', 'true');
  expect(ref.current).toHaveAttribute('form', 'editor');
  expect(ref.current).toHaveAttribute('type', 'submit');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  act(() => vi.advanceTimersByTime(300));
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Saving changes' })).toBeDisabled();
  act(() => vi.advanceTimersByTime(9700));
  expect(screen.getByRole('status')).toHaveTextContent(
    'This is taking longer than usual',
  );
  view.rerender(
    <PendingButton busy={false} disabled pendingLabel='Saving changes'>
      Save
    </PendingButton>,
  );
  expect(
    screen.getByRole('button', { name: 'Save', exact: true }),
  ).toBeDisabled();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('puts the mapped action icon before the label', () => {
  const view = render(
    <PendingButton busy={false} action='post'>
      Post
    </PendingButton>,
  );
  const button = screen.getByRole('button', { name: 'Post' });
  expect(button.querySelector('[data-icon="inline-start"]')).not.toBeNull();
  view.rerender(
    <PendingButton busy={false}>Post</PendingButton>,
  );
  expect(
    screen
      .getByRole('button', { name: 'Post' })
      .querySelector('[data-icon="inline-start"]'),
  ).toBeNull();
});

it('shares the submission lock across click and form submission, retains input on failure and permits retry', async () => {
  vi.useRealTimers();
  let reject!: (error: Error) => void;
  const operation = vi.fn(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
  );
  render(<Editor operation={operation} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
  fireEvent.submit(screen.getByRole('form', { name: 'Editor' }));
  expect(operation).toHaveBeenCalledTimes(1);
  await act(async () => reject(new Error('Rejected')));
  expect(screen.getByRole('textbox')).toHaveValue('Draft');
  expect(screen.getByTestId('recoverable')).toHaveTextContent('true');
  expect(
    screen.getByRole('button', { name: 'Save', exact: true }),
  ).toBeEnabled();
  fireEvent.submit(screen.getByRole('form', { name: 'Editor' }));
  expect(operation).toHaveBeenCalledTimes(2);
  await act(async () => reject(new Error('Rejected again')));
});

it('locks synchronously and marks aria-busy before React re-renders; a second click in the same task does not run the handler', async () => {
  vi.useRealTimers();
  const handler = vi.fn();
  render(
    <PendingButton busy={false} onClick={handler}>
      Save
    </PendingButton>,
  );
  const button = screen.getByRole('button', { name: 'Save', exact: true });
  await act(async () => {
    button.click();
    // 第一击的处理函数返回后立即读 DOM（还没有等到异步重渲染）。
    expect(button).toHaveAttribute('aria-busy', 'true');
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(handler).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(button).toBeEnabled());
});

it('releases the synchronous lock when a synchronous handler never marks busy, so validation failures can retry', async () => {
  vi.useRealTimers();
  const handler = vi.fn();
  render(
    <PendingButton busy={false} onClick={handler}>
      Save
    </PendingButton>,
  );
  const button = screen.getByRole('button', { name: 'Save', exact: true });
  await act(async () => {
    button.click();
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(handler).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(handler).toHaveBeenCalledTimes(2);
});

it('locks a type=submit button synchronously in the same task and still submits the form once', async () => {
  vi.useRealTimers();
  let settle!: () => void;
  const operation = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
  );
  render(<Editor operation={operation} />);
  const button = screen.getByRole('button', { name: 'Save', exact: true });
  await act(async () => {
    button.click();
    expect(button).toHaveAttribute('aria-busy', 'true');
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(operation).toHaveBeenCalledTimes(1);
  await act(async () => settle());
  await waitFor(() => expect(button).toBeEnabled());
});

it('syncLock={false} keeps an always-effective click action repeatable', async () => {
  vi.useRealTimers();
  const handler = vi.fn();
  render(
    <PendingButton busy={false} syncLock={false} onClick={handler}>
      Toggle
    </PendingButton>,
  );
  const button = screen.getByRole('button', { name: 'Toggle', exact: true });
  await act(async () => {
    button.click();
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(handler).toHaveBeenCalledTimes(2);
});


function ConcurrentForm({
  request,
}: {
  readonly request: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const run = (): void => {
    setBusy(true);
    void request().finally(() => setBusy(false));
  };
  return (
    <form
      id='concurrent-form'
      aria-label='Concurrent'
      onSubmit={(event) => {
        event.preventDefault();
        run();
      }}
    >
      <input aria-label='Name' defaultValue='Draft' />
      <PendingButton
        type='submit'
        form='concurrent-form'
        lockGroup='concurrent-form'
        busy={busy}
      >
        Save
      </PendingButton>
      <PendingButton
        type='button'
        lockGroup='concurrent-form'
        busy={busy}
        onClick={run}
      >
        Save and register
      </PendingButton>
    </form>
  );
}

it('locks Enter submit and button click in the same task to one call', async () => {
  vi.useRealTimers();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = vi.fn(() => gate);
  render(<ConcurrentForm request={request} />);
  const form = screen.getByRole('form', { name: 'Concurrent' });
  const save = screen.getByRole('button', { name: 'Save', exact: true });
  await act(async () => {
    fireEvent.submit(form);
    expect(
      save.disabled || save.getAttribute('aria-busy') === 'true',
    ).toBe(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Save and register' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => {
    release();
  });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
});
