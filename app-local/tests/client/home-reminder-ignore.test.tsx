import { apiClientToken } from '@nocobase/app-client';
import { authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import {
  IGNORED_REMINDERS_KEY,
  MAX_IGNORED_REMINDERS,
} from '../../client/pages/home/dashboard-config.js';
import HomePage from '../../client/pages/home/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-086 第三批复刻（RS-HOM-009）：提醒行可忽略，忽略状态存账户偏好，
 * 刷新后仍不显示；从「已忽略」恢复后重新出现。数据全部编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const unrestricted: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const REMINDER = {
  salesOrderId: 'o1',
  orderNo: 'XS-20261128-0001',
  customer: { id: 'c1', code: 'CU001', name: 'Sample Customer' },
  baselineDate: '2026-11-20',
  overdueDays: 8,
  scope: 'overdue',
};
const IGNORED_KEY = IGNORED_REMINDERS_KEY;

const session = vi.hoisted(() => ({ userId: 'u-reminder' }));
vi.mock('@nocobase/app-plugin-authentication/client', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@nocobase/app-plugin-authentication/client')
    >();
  return {
    ...actual,
    useAuthentication: () => ({
      client: {},
      session: {
        user: { id: session.userId },
        session: { id: 's-reminder' },
      },
      isPending: false,
      refresh: vi.fn(),
      preparation: 'ready',
      retryPreparation: vi.fn(),
    }),
  };
});

let stored: Record<string, unknown> = {};
const calls: ApiCall[] = [];

async function renderHome() {
  calls.length = 0;
  return renderWithApp(<HomePage />, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi((call) => {
      calls.push(call);
      if (call.path === 'authorization/permissions')
        return { data: unrestricted };
      if (call.path === 'users/me/preferences') return { data: { ...stored } };
      if (call.path.startsWith('users/me/preferences/')) {
        if (call.method === 'PUT' && call.json && typeof call.json === 'object') {
          stored[IGNORED_KEY] = (call.json as { value: unknown }).value;
        }
        return {};
      }
      if (call.path === 'home/delivery-reminders') {
        return { items: [REMINDER], total: 1 };
      }
      if (call.path.startsWith('approvals/')) return { data: [] };
      return new Response(null, { status: 404 });
    }),
    services: (app) => {
      app.container.instance(authenticationClientToken, {});
      app.container.singleton(
        authorizationClientToken,
        (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
      );
    },
  });
}

beforeEach(() => {
  localStorage.clear();
  stored = {};
  calls.length = 0;
});

describe('home reminder ignore (RS-HOM-009)', () => {
  it('uses a key the preference service accepts', () => {
    // 服务端只收小写、数字、点、连字符与下划线；旧的大驼峰键会 400 INVALID_PREFERENCE_KEY。
    expect(IGNORED_REMINDERS_KEY).toMatch(/^[a-z][a-z0-9._-]{0,99}$/u);
  });

  it('ignores a reminder through the account preference and restores it', async () => {
    const user = userEvent.setup();
    const first = await renderHome();
    const block = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
    expect(
      await within(block).findByRole(
        'link',
        { name: `Open order ${REMINDER.orderNo}` },
        WAIT,
      ),
    ).toBeVisible();

    await user.click(
      within(block).getByRole('button', { name: enUS.homeDelivery.ignore }),
    );
    await waitFor(() => {
      expect(stored[IGNORED_KEY]).toEqual(['delivery:sales:o1']);
    }, WAIT);
    expect(
      within(block).queryByRole('link', {
        name: `Open order ${REMINDER.orderNo}`,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(block).getByRole('button', {
        name: enUS.homeDelivery.ignoredCount.replace('{{count}}', '1'),
      }),
    ).toBeVisible();
    first.unmount();

    // 重新打开（等价于刷新或换浏览器）：偏好从服务端读回，这一行仍不显示。
    const second = await renderHome();
    const reopened = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
    expect(
      within(reopened).queryByRole('link', {
        name: `Open order ${REMINDER.orderNo}`,
      }),
    ).not.toBeInTheDocument();
    await user.click(
      within(reopened).getByRole('button', {
        name: enUS.homeDelivery.ignoredCount.replace('{{count}}', '1'),
      }),
    );
    await user.click(
      await within(reopened).findByRole(
        'button',
        { name: enUS.homeDelivery.restore },
        WAIT,
      ),
    );
    await waitFor(() => expect(stored[IGNORED_KEY]).toEqual([]), WAIT);
    expect(
      await within(reopened).findByRole(
        'link',
        { name: `Open order ${REMINDER.orderNo}` },
        WAIT,
      ),
    ).toBeVisible();
    second.unmount();
  });

  it('stops at the byte-aligned cap and tells the viewer instead of silently dropping', async () => {
    const user = userEvent.setup();
    stored = {
      [IGNORED_KEY]: Array.from(
        { length: MAX_IGNORED_REMINDERS },
        (_, index) => `delivery:sales:x${index}`,
      ),
    };
    await renderHome();
    const block = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
    expect(
      await within(block).findByRole(
        'link',
        { name: `Open order ${REMINDER.orderNo}` },
        WAIT,
      ),
    ).toBeVisible();

    await user.click(
      within(block).getByRole('button', { name: enUS.homeDelivery.ignore }),
    );
    expect(
      await within(block).findByText(
        enUS.homeDelivery.ignoreLimit.replace(
          '{{count}}',
          String(MAX_IGNORED_REMINDERS),
        ),
        {},
        WAIT,
      ),
    ).toBeVisible();
    // 到顶不写偏好：提醒行保持可见，也没有把第 N+1 条塞进数组。
    expect(
      calls.some(
        (call) =>
          call.path.startsWith('users/me/preferences/') &&
          call.method === 'PUT',
      ),
    ).toBe(false);
    expect(
      within(block).getByRole('link', {
        name: `Open order ${REMINDER.orderNo}`,
      }),
    ).toBeVisible();
  });
});
