import { I18nRuntime } from '@nocobase/i18n';
import { I18nProvider } from '@nocobase/i18n/client';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import locales from '../../client/locales/index.js';
import { FeedbackSheetForm } from '../../client/pages/feedbacks/FeedbackSheetForm.js';
import type { FeedbackClient } from '../../client/pages/feedbacks/client.js';

/** 审计 #22：上传区换成现成的 AttachmentPanel 后，上传/删除/提交三件事仍要成立。 */
async function mount(client: FeedbackClient, onSave: () => void) {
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
        onSave={onSave}
        onCancel={() => undefined}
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

describe('反馈单附件面板复用现成件后的行为', () => {
  it('上传后文件进列表、删除后消失，提交只带剩下的 fileIds', async () => {
    let next = 0;
    const upload = vi.fn(async (file: File) => ({
      id: `file-${(next += 1)}`,
      filename: file.name,
      mimeType: file.type || 'image/png',
      size: file.size,
    }));
    const onSave = vi.fn();
    await mount({ upload } as unknown as FeedbackClient, onSave);

    const input = screen.getByTestId('attachment-file-input');
    fireEvent.change(input, {
      target: {
        files: [
          new File(['a'], 'first.png', { type: 'image/png' }),
          new File(['b'], 'second.png', { type: 'image/png' }),
        ],
      },
    });

    const list = await screen.findByTestId('feedback-attachment-list');
    await waitFor(() => {
      expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    });
    expect(within(list).getByText('first.png')).toBeVisible();
    expect(within(list).getByText('second.png')).toBeVisible();

    await fireEvent.click(
      within(list).getByRole('button', { name: /remove attachment first\.png/i }),
    );
    const confirm = await screen.findByRole('button', { name: 'Remove' });
    await fireEvent.click(confirm);

    await waitFor(() => {
      expect(within(list).queryByText('first.png')).not.toBeInTheDocument();
    });
    expect(within(list).getByText('second.png')).toBeVisible();

    await fireEvent.change(
      screen.getByRole('textbox', { name: 'Description' }),
      { target: { value: 'size deviation' } },
    );
    await fireEvent.click(
      screen.getByRole('button', { name: 'Submit feedback' }),
    );

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ attachmentIds: ['file-2'] }),
    );
  });
});
