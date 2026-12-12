import { ApiClientError } from '@nocobase/app-client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

import packageMetadata from '../../package.json' with { type: 'json' };
import enUS from '../../client/locales/en-US.js';
import { DataError } from '../../client/components/erp/data-error.js';
import { useListData } from '../../client/hooks/use-list-data.js';

function failed(status: number): Response {
  return Response.json(
    { error: { code: 'READ_FAILED', message: 'Read failed' } },
    { status },
  );
}

function Viewer({
  id,
  path,
  retry,
}: {
  readonly id: string;
  readonly path: string;
  readonly retry?: number;
}) {
  const result = useListData<{ value: string }>(
    path,
    retry === undefined ? false : { retry },
  );
  return (
    <div>
      <output data-testid={`${id}-data`}>{result.data?.value ?? 'none'}</output>
      <output data-testid={`${id}-error`}>
        {result.error instanceof ApiClientError ? result.error.status : ''}
      </output>
      <output data-testid={`${id}-loading`}>
        {result.loading ? 'loading' : 'done'}
      </output>
      <button onClick={result.reload}>Reload {id}</button>
    </div>
  );
}

function mount(ui: ReactNode, answer: (call: ApiCall) => unknown) {
  return renderWithApp(ui, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(answer),
  });
}

it('shares one request between two views on the same path and reload makes a new one', async () => {
  const path = 'list-data-error/dedup';
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  let readCount = 0;
  const calls = vi.fn(({ path: called }: ApiCall) => {
    if (called !== path) return { value: 'other' };
    readCount += 1;
    return readCount === 1 ? first.promise : second.promise;
  });
  const pathCalls = () => calls.mock.calls.filter(([call]) => call.path === path);
  await mount(
    <>
      <Viewer id='a' path={path} />
      <Viewer id='b' path={path} />
    </>,
    calls,
  );

  try {
    await screen.findByTestId('b-loading');
    expect(screen.getByTestId('a-loading')).toHaveTextContent('loading');
    expect(screen.getByTestId('b-loading')).toHaveTextContent('loading');
    // Flush both effects: without de-duplication the second view has already sent its own read by now.
    await act(async () => {});
    expect(pathCalls()).toHaveLength(1);

    await act(async () => {
      first.resolve({ value: 'first' });
    });
    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('first'));
    expect(screen.getByTestId('b-data')).toHaveTextContent('first');

    await userEvent.click(screen.getByText('Reload a'));
    await act(async () => {
      second.resolve({ value: 'fresh' });
    });
    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('fresh'));
    // Reload belongs to the view that asked for it, as it did before de-duplication.
    expect(screen.getByTestId('b-data')).toHaveTextContent('first');
    expect(pathCalls()).toHaveLength(2);
  } finally {
    // Never leave the held requests hanging, including when an assertion fails.
    first.resolve({ value: 'first' });
    second.resolve({ value: 'fresh' });
  }
});

it('exposes a 500 to the caller while keeping the previous data', async () => {
  const path = 'list-data-error/failed-refresh';
  let reads = 0;
  const calls = vi.fn(() =>
    ++reads === 1 ? { value: 'old' } : failed(500),
  );
  await mount(<Viewer id='a' path={path} />, calls);

  await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('old'));
  await userEvent.click(screen.getByText('Reload a'));
  await waitFor(() =>
    expect(screen.getByTestId('a-error')).toHaveTextContent('500'),
  );
  expect(screen.getByTestId('a-data')).toHaveTextContent('old');
  // The default stays 0: existing views never silently start an extra read.
  expect(calls).toHaveBeenCalledTimes(2);
});

it('retries a 500 once when the caller opts in', async () => {
  const path = 'list-data-error/retry-once';
  let reads = 0;
  const calls = vi.fn(() => {
    reads += 1;
    return reads === 1 ? failed(500) : { value: 'recovered' };
  });
  await mount(<Viewer id='a' path={path} retry={1} />, calls);

  await waitFor(() =>
    expect(screen.getByTestId('a-data')).toHaveTextContent('recovered'),
  );
  expect(screen.getByTestId('a-error')).toBeEmptyDOMElement();
  expect(calls).toHaveBeenCalledTimes(2);
});

it.each([401, 403, 404])(
  'exposes %i without retrying and clears the previous data',
  async (status) => {
    const path = `list-data-error/status-${status}`;
    let reads = 0;
    const calls = vi.fn(() =>
      ++reads === 1 ? { value: 'old' } : failed(status),
    );
    await mount(<Viewer id='a' path={path} retry={1} />, calls);

    await waitFor(() => expect(screen.getByTestId('a-data')).toHaveTextContent('old'));
    await userEvent.click(screen.getByText('Reload a'));
    await waitFor(() =>
      expect(screen.getByTestId('a-error')).toHaveTextContent(String(status)),
    );
    // These statuses mean "no permission / no such record": a second read cannot help.
    expect(calls).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('a-data')).toHaveTextContent('none');
  },
);

function apiError(status: number): ApiClientError {
  return new ApiClientError('Read failed', {
    status,
    reason: 'READ_FAILED',
    method: 'GET',
    url: '/api/list',
  });
}

it('renders nothing when there is no error', async () => {
  await mount(
    <>
      <DataError error={undefined} />
      <output data-testid='probe'>ready</output>
    </>,
    () => null,
  );
  await screen.findByTestId('probe');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it.each([401, 403, 404])('stays silent for %i', async (status) => {
  await mount(
    <>
      <DataError error={apiError(status)} onRetry={vi.fn()} />
      <output data-testid='probe'>ready</output>
    </>,
    () => null,
  );
  await screen.findByTestId('probe');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: enUS.erp.archiveSelect.retry }),
  ).not.toBeInTheDocument();
});

it('warns about stale data and retries on other failures', async () => {
  const onRetry = vi.fn();
  await mount(
    <>
      <DataError error={apiError(500)} onRetry={onRetry} />
      <output data-testid='probe'>ready</output>
    </>,
    () => null,
  );
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(enUS.erp.listData.stale);
  await userEvent.click(
    screen.getByRole('button', { name: enUS.erp.archiveSelect.retry }),
  );
  expect(onRetry).toHaveBeenCalledTimes(1);
});
