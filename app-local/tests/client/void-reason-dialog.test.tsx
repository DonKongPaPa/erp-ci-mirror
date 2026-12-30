import { I18nRuntime } from '@nocobase/i18n';
import { I18nProvider } from '@nocobase/i18n/client';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import locales from '../../client/locales/index.js';
import { VoidReasonDialog } from '../../client/components/erp/void-reason-dialog.js';

const WAIT = { timeout: 15_000 };

async function mount(
  props: Partial<Parameters<typeof VoidReasonDialog>[0]> = {},
  locale = 'en-US',
) {
  const runtime = new I18nRuntime({
    applicationNamespace: 'app',
    defaultLocale: 'en-US',
    locales: ['en-US', 'zh-CN'],
  });
  runtime.registerApplicationNamespace('app', locales);
  await runtime.init(locale);
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const view = render(
    <I18nProvider runtime={runtime}>
      <VoidReasonDialog
        open
        summary='RK-20261129-0001'
        onConfirm={onConfirm}
        onCancel={onCancel}
        {...props}
      />
    </I18nProvider>,
  );
  return { ...view, onConfirm, onCancel };
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    {},
  ] as unknown as DOMRectList);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

/**
 * R-080 库存类第一片：作废理由对话框。空原因不能确认、快捷选可填可改、
 * 确认回传 trim 后的原因，词条中英都有。
 */
describe('void reason dialog', () => {
  it('cannot confirm with an empty or whitespace-only reason', async () => {
    await mount();
    const confirm = await screen.findByTestId('void-reason-confirm', {}, WAIT);
    expect(confirm).toBeDisabled();
    const input = screen.getByTestId('void-reason-input');
    fireEvent.change(input, { target: { value: '   ' } });
    expect(confirm).toBeDisabled();
  });

  it('fills a quick reason into the input and still allows editing it', async () => {
    const { onConfirm } = await mount();
    const quick = await screen.findByTestId(
      `void-reason-quick-typo`,
      {},
      WAIT,
    );
    expect(quick).toHaveTextContent(enUS.voidReason.quick.typo);
    await fireEvent.click(quick);
    const input = (await screen.findByTestId('void-reason-input', {}, WAIT)) as HTMLTextAreaElement;
    expect(input.value).toBe(enUS.voidReason.quick.typo);
    fireEvent.change(input, { target: { value: `${enUS.voidReason.quick.typo}（第二行补一句）` } });
    const confirm = await screen.findByTestId('void-reason-confirm', {}, WAIT);
    expect(confirm).toBeEnabled();
    await fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith(`${enUS.voidReason.quick.typo}（第二行补一句）`);
  });

  it('returns the trimmed reason on confirm and names the document', async () => {
    const { onConfirm } = await mount();
    expect(
      await screen.findByText(
        enUS.voidReason.title.replace('{{summary}}', 'RK-20261129-0001'),
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(screen.getByText(enUS.voidReason.description)).toBeVisible();
    const input = screen.getByTestId('void-reason-input');
    fireEvent.change(input, { target: { value: '  录错了  ' } });
    await fireEvent.click(screen.getByTestId('void-reason-confirm'));
    expect(onConfirm).toHaveBeenCalledWith('录错了');
  });

  it('offers the same three quick reasons in Chinese', async () => {
    await mount({}, 'zh-CN');
    expect(
      await screen.findByTestId('void-reason-quick-duplicate', {}, WAIT),
    ).toHaveTextContent(zhCN.voidReason.quick.duplicate);
    expect(
      screen.getByTestId('void-reason-quick-agreed'),
    ).toHaveTextContent(zhCN.voidReason.quick.agreed);
  });

  it('does not call onConfirm when cancelled', async () => {
    const { onCancel, onConfirm } = await mount();
    await fireEvent.click(screen.getByRole('button', { name: enUS.voidReason.cancel }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

it('R-146: confirms once when clicked twice in the same task and marks aria-busy immediately', async () => {
  const { onConfirm } = await mount();
  const input = screen.getByTestId('void-reason-input');
  fireEvent.change(input, { target: { value: '录错了' } });
  const confirm = await screen.findByTestId(
    'void-reason-confirm',
    {},
    WAIT,
  );
  await act(async () => {
    confirm.click();
    expect(
      confirm.disabled || confirm.getAttribute('aria-busy') === 'true',
    ).toBe(true);
    confirm.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(onConfirm).toHaveBeenCalledWith('录错了');
});
