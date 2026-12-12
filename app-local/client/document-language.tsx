import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, type PropsWithChildren, type ReactElement } from 'react';

/**
 * Keeps `<html lang>` in the visitor's language (WCAG 3.1.1). The client
 * application already applies its locale at startup and on language changes;
 * this mirrors that onto the i18n provider's language so every tree rendered
 * under it reports the language its text is actually in.
 */
export function DocumentLanguage({
  children,
}: PropsWithChildren): ReactElement {
  const { i18n } = useTranslation();
  const language = i18n.language;

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  return <>{children}</>;
}
