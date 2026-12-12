/**
 * useCanAll 的行为契约：所有检查一起等待快照，只有整批都回来才从 pending 变成结果；
 * 返回按 key 索引，每个 key 的 can/isPending 与单条 useCan 同口径。
 */
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationCheck,
} from '@nocobase/app-plugin-authorization/client';
import { renderWithApp } from '@nocobase/app-testing/client';
import { act, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { useCanAll } from '../../client/hooks/use-can-all';

const WAIT = { timeout: 15_000 };
const checks = [
  { key: 'view', resource: { type: 'composite', id: 'demo' }, action: 'view' },
  { key: 'create', resource: { type: 'composite', id: 'demo' }, action: 'create' },
] as const;

function Probe(): ReactElement {
  const access = useCanAll(checks);
  return (
    <>
      <output data-testid='view'>{`${access.view.can}:${access.view.isPending}`}</output>
      <output data-testid='create'>{`${access.create.can}:${access.create.isPending}`}</output>
    </>
  );
}

describe('useCanAll', () => {
  it('stays pending for every key until the whole batch settles', async () => {
    let resolveView!: (value: boolean) => void;
    let resolveCreate!: (value: boolean) => void;
    const viewGate = new Promise<boolean>((resolve) => {
      resolveView = resolve;
    });
    const createGate = new Promise<boolean>((resolve) => {
      resolveCreate = resolve;
    });
    const can = vi.fn((requirement: AuthorizationCheck) =>
      requirement.action === 'view' ? viewGate : createGate,
    );
    const client = {
      can,
      revision: () => 0,
      onInvalidated: () => () => undefined,
      invalidate: () => undefined,
    } as unknown as AuthorizationClient;
    try {
      await renderWithApp(<Probe />, {
        services: (app) => {
          app.container.instance(authorizationClientToken, client);
        },
      });
      expect(screen.getByTestId('view')).toHaveTextContent('false:true');
      expect(screen.getByTestId('create')).toHaveTextContent('false:true');

      await act(async () => {
        resolveView(true);
      });
      // 单条 useCan 会让 view 先 fresh；一次 Promise.all 必须整批一起更新。
      expect(screen.getByTestId('view')).toHaveTextContent('false:true');
      expect(screen.getByTestId('create')).toHaveTextContent('false:true');

      await act(async () => {
        resolveCreate(false);
      });
      await waitFor(
        () => expect(screen.getByTestId('view')).toHaveTextContent('true:false'),
        WAIT,
      );
      expect(screen.getByTestId('create')).toHaveTextContent('false:false');
      expect(can).toHaveBeenCalledTimes(2);
    } finally {
      resolveView(false);
      resolveCreate(false);
    }
  });

  it('maps a rejected check to can=false and clears pending', async () => {
    const client = {
      can: vi.fn(async (requirement: AuthorizationCheck) => {
        if (requirement.action === 'view') return true;
        throw new Error('snapshot failed');
      }),
      revision: () => 0,
      onInvalidated: () => () => undefined,
      invalidate: () => undefined,
    } as unknown as AuthorizationClient;
    await renderWithApp(<Probe />, {
      services: (app) => {
        app.container.instance(authorizationClientToken, client);
      },
    });
    await waitFor(
      () => expect(screen.getByTestId('create')).toHaveTextContent('false:false'),
      WAIT,
    );
    expect(screen.getByTestId('view')).toHaveTextContent('true:false');
  });
});
