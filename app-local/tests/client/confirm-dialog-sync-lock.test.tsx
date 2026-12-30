import { I18nRuntime } from '@nocobase/i18n';
import { I18nProvider } from '@nocobase/i18n/client';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialog } from '../../client/components/erp/confirm.js';
import locales from '../../client/locales/index.js';

const WAIT = { timeout: 15_000 };

async function mount(onConfirm: () => void, busy = false) {
  const runtime = new I18nRuntime({
    applicationNamespace: 'app',
    defaultLocale: 'en-US',
    locales: ['en-US', 'zh-CN'],
  });
  runtime.registerApplicationNamespace('app', locales);
  await runtime.init('en-US');
  return render(
    <I18nProvider runtime={runtime}>
      <ConfirmDialog
        open
        title='Post RK-1?'
        description='Posting changes stock.'
        confirmLabel='Post'
        busy={busy}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    {},
  ] as unknown as DOMRectList);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('ConfirmDialog 提交同步锁（确认框类入口共用）', () => {
  it('R-146：同一任务连点两次只调用一次 onConfirm，第一击后按钮已置忙', async () => {
    const onConfirm = vi.fn();
    await mount(onConfirm);
    const confirm = await screen.findByRole('button', { name: 'Post' }, WAIT);
    await act(async () => {
      confirm.click();
      expect(
        confirm.disabled || confirm.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      confirm.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(confirm).toBeEnabled(), WAIT);
  });

  it('R-146：busy 为真时确认按钮禁用，点击不触发 onConfirm', async () => {
    const onConfirm = vi.fn();
    await mount(onConfirm, true);
    const confirm = await screen.findByRole('button', { name: /Post|Saving/u }, WAIT);
    expect(confirm).toBeDisabled();
    confirm.click();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
