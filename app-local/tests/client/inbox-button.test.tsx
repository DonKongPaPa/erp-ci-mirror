import { renderWithApp } from '@nocobase/app-testing/client';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { inboxBadge } from '../../client/components/inbox-badge.js';
import { InboxButton } from '../../client/components/inbox-button.js';
import enUS from '../../client/locales/en-US.js';

const namespace = '@nocobase/inbox-button-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
  },
};

async function renderBadge(unread: number): Promise<void> {
  await renderWithApp(<InboxButton badge={inboxBadge(0, unread)} />, {
    namespace,
    namespaces,
  });
}

describe('InboxButton hit area', () => {
  it('keeps the inbox entry at a 44px target on a phone', async () => {
    await renderBadge(5);
    expect(screen.getByTestId('nocobase-inbox-button')).toHaveClass(
      'max-md:size-[var(--tap-target)]',
    );
  });

  it('shows the unread count at 12px or larger', async () => {
    await renderBadge(5);
    const badge = screen.getByTestId('nocobase-inbox-badge');
    expect(badge).toHaveClass('text-xs');
    expect(badge.className).not.toMatch(/text-\[11px\]/);
  });

  it('keeps the 99+ pill at 12px or larger too', async () => {
    await renderBadge(123);
    const badge = screen.getByTestId('nocobase-inbox-badge');
    expect(badge).toHaveClass('text-xs');
    expect(badge.className).not.toMatch(/text-\[9px\]/);
  });

  // R-086 第三批复刻（RS-HOM-011）：未读数口径 —— 0 条时不画角标，入口仍在。
  it('shows no badge at zero unread and keeps the entry', async () => {
    await renderBadge(0);
    expect(screen.queryByTestId('nocobase-inbox-badge')).not.toBeInTheDocument();
    expect(screen.getByTestId('nocobase-inbox-button')).toHaveAttribute(
      'href',
      '/inbox',
    );
    expect(screen.getByRole('link', { name: 'Inbox' })).toBeVisible();
  });
});
