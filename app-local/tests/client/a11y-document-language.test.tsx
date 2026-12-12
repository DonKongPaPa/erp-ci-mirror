import { I18nRuntime } from '@nocobase/i18n';
import { I18nProvider } from '@nocobase/i18n/client';
import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DocumentLanguage } from '../../client/document-language.js';
import locales from '../../client/locales/index.js';

async function runtime(): Promise<I18nRuntime> {
  const value = new I18nRuntime({
    applicationNamespace: 'app',
    defaultLocale: 'en-US',
    locales: ['en-US', 'zh-CN'],
  });
  value.registerApplicationNamespace('app', locales);
  await value.init('en-US');
  return value;
}

describe('document language (WCAG 3.1.1)', () => {
  it('sets html lang on mount and follows language changes', async () => {
    const before = document.documentElement.lang;
    const value = await runtime();
    try {
      document.documentElement.lang = 'xx-OLD';
      render(
        <I18nProvider runtime={value}>
          <DocumentLanguage />
        </I18nProvider>,
      );
      expect(document.documentElement.lang).toBe('en-US');

      await act(() => value.changeLanguage('zh-CN'));
      expect(document.documentElement.lang).toBe('zh-CN');

      await act(() => value.changeLanguage('en-US'));
      expect(document.documentElement.lang).toBe('en-US');
    } finally {
      document.documentElement.lang = before;
    }
  });
});
