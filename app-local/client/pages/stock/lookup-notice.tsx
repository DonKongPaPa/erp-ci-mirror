import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { Alert, AlertDescription } from '#components/ui/alert';

import type { LookupTruncated } from './lookup.js';

/** 目录翻满 10 页仍没读完时，在列表上方照实提示：这一页可能有对不出名字的标识。 */
export function LookupTruncationNotice({
  truncated,
}: {
  readonly truncated: LookupTruncated;
}): ReactElement | null {
  const { t } = useTranslation();
  return truncated ? (
    <Alert className='mb-3'>
      <AlertDescription>
        {t(`stock.lookupTruncated.${truncated}`)}
      </AlertDescription>
    </Alert>
  ) : null;
}
