import { useTranslation } from '@nocobase/i18n/client';
import { resolveAssetUrl } from '@nocobase/app-client';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

export interface AppBrandProps {
  readonly compact?: boolean;
}

export function AppBrand(inputProps: AppBrandProps): ReactElement {
  const { t } = useTranslation();
  const { compact = false } = inputProps;

  // The app theme is a class on <html> (`client/theme/theme-preferences.ts:46-48`
  // adds `light` / `dark` from the user's menu choice), not an OS media preference.
  // `<source media="(prefers-color-scheme: dark)">` only reads the OS setting, so a
  // light app on a dark OS picks the white logo and shows nothing on a white sidebar.
  // Keep both <img>s in the DOM and switch them with Tailwind's `dark:` variants.
  // A hidden <img> is still downloaded (~12 KB each): accepting that cost beats a
  // logo that users cannot see. Intrinsic width/height stay to prevent CLS.
  return (
    <Link
      aria-label={t('navigation.brandHome', { defaultValue: 'NocoBase home' })}
      className='flex min-w-0 items-center text-foreground'
      to='/'
    >
      {compact ? (
        <span className='size-9 shrink-0 overflow-hidden'>
          <img
            src={resolveAssetUrl('/assets/logo-mark.png')}
            alt=''
            className='size-full object-contain dark:hidden'
            width={72}
            height={63}
          />
          <img
            src={resolveAssetUrl('/assets/logo-mark-dark.png')}
            alt=''
            className='hidden size-full object-contain dark:block'
            width={72}
            height={63}
          />
        </span>
      ) : (
        <span className='h-8 min-w-0 overflow-hidden'>
          <img
            src={resolveAssetUrl('/assets/logo.png')}
            alt='NocoBase'
            className='h-full w-auto object-contain dark:hidden'
            width={386}
            height={64}
          />
          <img
            src={resolveAssetUrl('/assets/logo-dark.png')}
            alt='NocoBase'
            className='hidden h-full w-auto object-contain dark:block'
            width={386}
            height={64}
          />
        </span>
      )}
    </Link>
  );
}
