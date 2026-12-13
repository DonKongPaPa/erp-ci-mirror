import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { usePersonOption } from '../../client/components/erp/options.js';
import { PersonOptionsQuery } from '../../server/routes/biz-dict.js';

const WAIT = { timeout: 15_000 };

function Echo({ userId }: { readonly userId: string }) {
  const person = usePersonOption(userId, true);
  return <output data-testid='person'>{person?.name ?? ''}</output>;
}

/**
 * R028 尾巴 C（D1）：回显请求由客户端拼查询参数，上限由服务端的
 * `PersonOptionsQuery` 定义。两边各写一遍数字，谁改漏一处都不会被
 * 假接口发现（#1012 的测试就是这样假绿的），所以把客户端真正发出的查询参数
 * 直接喂给服务端真实的 zod schema。
 */
describe('person-options 回显请求与服务端查询 schema 的契约', () => {
  it('按 userId 回显时发出的查询参数能通过 PersonOptionsQuery', async () => {
    const calls: ApiCall[] = [];
    const fetch = answerApi((call: ApiCall) => {
      calls.push(call);
      return {
        items: [
          {
            userId: 'u-contract',
            name: 'Contract Person',
            departmentId: null,
            departmentName: null,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      };
    });
    await renderWithApp(<Echo userId='u-contract' />, { fetch });
    await waitFor(
      () =>
        expect(screen.getByTestId('person')).toHaveTextContent(
          'Contract Person',
        ),
      WAIT,
    );

    const echo = calls.find((call) => call.path === 'person-options');
    if (echo === undefined) {
      throw new Error('回显应当按 userId 发一次 person-options 请求');
    }
    const parsed = PersonOptionsQuery.safeParse(echo.query);
    if (!parsed.success) {
      throw new Error(
        `回显查询参数未通过 PersonOptionsQuery：${parsed.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; ')}`,
      );
    }
    expect(parsed.data.pageSize).toBe(20);
    expect(parsed.data.userId).toBe('u-contract');
  });
});
