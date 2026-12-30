import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement } from 'react';

import { FeedbackForm } from '#components/feedback-form';
import { PersonSelect } from '#components/erp/person-select';
import { personSelectLabels } from '#components/erp/select-labels';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Label } from '#components/ui/label';

/** 结束盘点：财务填监盘人。只有持 stocktakings.finish 的人才看得到这个对话框。 */
export function FinishDialog({
  busy,
  error,
  onClose,
  onConfirm,
}: {
  readonly busy: boolean;
  readonly error?: string;
  readonly onClose: () => void;
  readonly onConfirm: (supervisorUserId: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [supervisor, setSupervisor] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <FeedbackForm
          onSubmit={(event) => {
            event.preventDefault();
            if (supervisor) onConfirm(supervisor);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('stocktaking.finishTitle')}</DialogTitle>
            <DialogDescription>
              {t('stocktaking.finishDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-1'>
            <Label htmlFor='stocktaking-supervisor'>
              {t('stocktaking.fields.supervisor')}
            </Label>
            <PersonSelect
              id='stocktaking-supervisor'
              value={supervisor}
              onChange={setSupervisor}
              disabled={busy}
              labels={personSelectLabels(t, t('stocktaking.fields.supervisor'))}
            />
            {error ? (
              <p role='alert' className='text-sm text-destructive'>
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={busy} onClick={onClose}>
              {t('actions.cancel')}
            </Button>
            <PendingButton type='submit' busy={busy} disabled={!supervisor}>
              {t('stocktaking.actions.finish')}
            </PendingButton>
          </DialogFooter>
        </FeedbackForm>
      </DialogContent>
    </Dialog>
  );
}
