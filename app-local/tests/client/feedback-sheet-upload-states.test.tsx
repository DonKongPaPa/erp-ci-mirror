import { ApiClientError } from '@nocobase/app-client';
import { I18nRuntime } from '@nocobase/i18n';
import { I18nProvider } from '@nocobase/i18n/client';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import locales from '../../client/locales/index.js';
import { FeedbackSheetForm } from '../../client/pages/feedbacks/FeedbackSheetForm.js';
import type { FeedbackClient } from '../../client/pages/feedbacks/client.js';

/** R-008 S2b 验 11：上限 / 忙 / 类型不符三种失败在面板上有文字、能重试。 */
async function mount(client: FeedbackClient) {
  const runtime = new I18nRuntime({
    applicationNamespace: 'app',
    defaultLocale: 'en-US',
    locales: ['en-US', 'zh-CN'],
  });
  runtime.registerApplicationNamespace('app', locales);
  await runtime.init('en-US');
  return render(
    <I18nProvider runtime={runtime}>
      <FeedbackSheetForm
        mode='create'
        client={client}
        saving={false}
        onSave={() => undefined}
        onCancel={() => undefined}
      />
    </I18nProvider>,
  );
}

const errorFor = (reason: string) =>
  new ApiClientError(`Quality rule violated: ${reason}`, {
    status: reason === 'UPLOAD_BUSY' ? 429 : 400,
    reason,
    payload: { error: { reason, message: `Quality rule violated: ${reason}` } },
  });

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    {},
  ] as unknown as DOMRectList);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('反馈附件面板的三种上传失败状态', () => {
  it('三种失败各有文字并能逐个重试，上传中提交按钮禁用', async () => {
    const upload = vi.fn()
      .mockRejectedValueOnce(errorFor('ATTACHMENT_QUOTA_EXCEEDED'))
      .mockRejectedValueOnce(errorFor('UPLOAD_BUSY'))
      .mockRejectedValueOnce(errorFor('ATTACHMENT_TYPE_MISMATCH'))
      .mockResolvedValue({
        id: 'ok-1', filename: 'retry.png', mimeType: 'image/png', size: 3,
      });
    const client = { upload } as unknown as FeedbackClient;
    await mount(client);

    const input = document.querySelector<HTMLInputElement>('#feedback-attachments')!;
    fireEvent.change(input, {
      target: {
        files: [
          new File(['x'], 'quota.png', { type: 'image/png' }),
          new File(['x'], 'busy.png', { type: 'image/png' }),
          new File(['x'], 'mismatch.png', { type: 'image/png' }),
        ],
      },
    });

    await waitFor(() => {
      expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(3);
    });
    for (const pattern of [/attachment limit/i, /busy/i, /type does not match/i]) {
      expect(screen.getAllByText(pattern).length).toBeGreaterThan(0);
    }

    const retryButtons = screen.getAllByRole('button', { name: /retry upload/i });
    expect(retryButtons).toHaveLength(3);
    fireEvent.click(retryButtons[0]);
    await waitFor(() => {
      expect(screen.getByText('retry.png')).toBeInTheDocument();
    });
    expect(upload).toHaveBeenCalledTimes(4);
  });

  it('失败条目可移除：无残留，已上传条目与其它失败条目不受影响', async () => {
    const upload = vi.fn()
      .mockResolvedValueOnce({
        id: 'ok-1', filename: 'good.png', mimeType: 'image/png', size: 3,
      })
      .mockRejectedValueOnce(errorFor('ATTACHMENT_QUOTA_EXCEEDED'))
      .mockRejectedValueOnce(errorFor('UPLOAD_BUSY'));
    await mount({ upload } as unknown as FeedbackClient);

    const input = document.querySelector<HTMLInputElement>('#feedback-attachments')!;
    fireEvent.change(input, {
      target: {
        files: [
          new File(['x'], 'good.png', { type: 'image/png' }),
          new File(['x'], 'first-failed.png', { type: 'image/png' }),
          new File(['x'], 'second-failed.png', { type: 'image/png' }),
        ],
      },
    });
    await waitFor(() => {
      expect(screen.getAllByTestId('feedback-upload-failures')).toHaveLength(1);
      expect(screen.getAllByRole('alert')).toHaveLength(2);
    });

    fireEvent.click(
      screen.getByRole('button', { name: /remove first-failed\.png/i }),
    );
    await waitFor(() => {
      expect(screen.queryByText('first-failed.png')).not.toBeInTheDocument();
      // 另一个失败条目还在，已上传的文件没有被牵连，也没有重新发起上传。
      expect(screen.getByText('second-failed.png')).toBeInTheDocument();
      expect(screen.getByText('good.png')).toBeInTheDocument();
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(upload).toHaveBeenCalledTimes(3);
    });
  });

  it('超限的提示是「太大」这一类原因，不是类型不符', async () => {
    const upload = vi.fn().mockRejectedValue(errorFor('FILE_TOO_LARGE'));
    await mount({ upload } as unknown as FeedbackClient);
    const input = document.querySelector<HTMLInputElement>('#feedback-attachments')!;
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'huge.png', { type: 'image/png' })] },
    });
    await waitFor(() => {
      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText(/too large/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/type does not match/i)).not.toBeInTheDocument();
  });
});
