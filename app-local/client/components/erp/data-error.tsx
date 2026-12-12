import { ApiClientError } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';

/**
 * A failed list read shown next to data the view still displays. Returns
 * nothing when there is no error, and stays silent for 401/403/404: those
 * already mean "sign in", "no permission" or "no such record", not a failed
 * read the user can retry. Reuses the shared Alert and Button primitives.
 */
export function DataError({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry?: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  if (
    error === undefined ||
    error === null ||
    (error instanceof ApiClientError &&
      [401, 403, 404].includes(error.status))
  )
    return null;
  return (
    <Alert variant='destructive' className='flex items-center gap-2 py-1.5'>
      <AlertDescription className='min-w-0 flex-1'>
        {t('erp.listData.stale')}
      </AlertDescription>
      {onRetry ? (
        <Button size='sm' variant='outline' onClick={onRetry}>
          {t('erp.archiveSelect.retry')}
        </Button>
      ) : null}
    </Alert>
  );
}
