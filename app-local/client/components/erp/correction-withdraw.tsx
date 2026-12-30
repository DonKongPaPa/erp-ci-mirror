import { createUuid, useApiClient, useToaster } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement } from 'react';

import { Button } from '#components/ui/button';

import {
  DOCUMENT_CORRECTION_RESOURCE,
  correctionApplicant,
  type Correction,
} from './correction-shared.js';
import { errorText } from './messages.js';
import { VoidReasonDialog } from './void-reason-dialog.js';

/**
 * R-137：申请人自己的、仍在「已申请（requested）」且审批单还没人处理过的更正申请，
 * 可以填原因撤回（POST /api/document-corrections/:id/withdraw 已有）。别人提交的、
 * 已被处理过的（approvalStatus 不在 submitted）、已终态的都不显示按钮。
 */
export function CorrectionWithdrawButton({
  correction,
  onWithdrawn,
}: {
  readonly correction: Correction;
  readonly onWithdrawn?: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const { session } = useAuthentication();
  const request = useCan({ resource: DOCUMENT_CORRECTION_RESOURCE, action: 'request' });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const applicant = correctionApplicant(correction);
  const own = session?.user?.id !== undefined &&
    String(session.user.id) === applicant.userId;
  const unprocessed = correction.approvalStatus === undefined ||
    correction.approvalStatus === null ||
    correction.approvalStatus === 'submitted';
  if (!request.can || correction.status !== 'requested' || !own || !unprocessed) {
    return null;
  }
  const confirm = async (reason: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await api.request({
        path: `document-corrections/${encodeURIComponent(correction.id)}/withdraw`,
        method: 'POST',
        json: { reason },
        headers: { 'Idempotency-Key': createUuid() },
      });
      toaster.show({
        type: 'success',
        title: t('documentCorrections.withdraw.withdrawn'),
      });
      setOpen(false);
      onWithdrawn?.();
    } catch (next) {
      setError(errorText(next, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        size='sm'
        variant='outline'
        data-testid='correction-withdraw-button'
        onClick={() => {
          setError(undefined);
          setOpen(true);
        }}
      >
        {t('documentCorrections.withdraw.action')}
      </Button>
      <VoidReasonDialog
        open={open}
        reasonKind='correction-withdraw'
        summary={correction.docNo ?? correction.docId}
        busy={busy}
        error={error ? <span role='alert'>{error}</span> : undefined}
        onCancel={() => setOpen(false)}
        onConfirm={(reason) => confirm(reason)}
      />
    </>
  );
}
