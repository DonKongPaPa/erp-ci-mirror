import { I18nRuntime } from '@nocobase/i18n';
import { I18nProvider } from '@nocobase/i18n/client';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import locales from '../../client/locales/index.js';
import {
  LegacyDocLinks,
  LegacySourceBadge,
} from '../../client/components/erp/legacy-docs.js';

async function mount(node: React.ReactNode, locale = 'en-US') {
  const runtime = new I18nRuntime({
    applicationNamespace: 'app',
    defaultLocale: 'en-US',
    locales: ['en-US', 'zh-CN'],
  });
  runtime.registerApplicationNamespace('app', locales);
  await runtime.init(locale);
  return render(
    <I18nProvider runtime={runtime}>
      <MemoryRouter>{node}</MemoryRouter>
    </I18nProvider>,
  );
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([] as unknown as DOMRectList);
});

describe('迁移档案的关联区与来源标记', () => {
  it('双向边各自给出关系、旧单号与可点的对端详情', async () => {
    await mount(
      <LegacyDocLinks links={[
        { relation: 'order_to_inbound', domain: 'stock_in', docNo: 'IN-LEGACY-1', id: 'sd-1' },
        { relation: 'order_to_outbound', domain: 'stock_out', docNo: 'OUT-LEGACY-1', id: 'sd-2' },
      ]} />,
    );
    const inbound = await screen.findByRole('link', { name: 'IN-LEGACY-1' });
    const outbound = await screen.findByRole('link', { name: 'OUT-LEGACY-1' });
    expect(inbound).toHaveAttribute('href', '/inbound-orders/sd-1');
    expect(outbound).toHaveAttribute('href', '/outbound-orders/sd-2');
    expect(screen.getByText('Inbound')).toBeVisible();
    expect(screen.getByText('Outbound')).toBeVisible();
    // 窄屏单列、sm 起两列；375 宽时不会挤成横向滚动。
    expect(screen.getByRole('list')).toHaveClass('grid');
    expect(screen.getByRole('list')).toHaveClass('sm:grid-cols-2');
  });

  it('原生单不画来源标记；迁移档案画；完结加只读', async () => {
    const view = await mount(
      <div>
        <LegacySourceBadge sourceSystem='' />
        <LegacySourceBadge sourceSystem='legacy' />
        <LegacySourceBadge sourceSystem='legacy' readonly />
      </div>,
    );
    expect(screen.getAllByText('Migrated archive')).toHaveLength(1);
    expect(screen.getByText('Migrated archive · closed, read-only')).toBeVisible();
    void view;
  });
});
