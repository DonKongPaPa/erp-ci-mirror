import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement, type ReactNode } from 'react';

import { PersonSelect } from '#components/erp/person-select';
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
import { Textarea } from '#components/ui/textarea';

/**
 * R-017 管理员指派弹窗。选人只用项目的窄读人员下拉（只回标识与姓名，
 * 页面只显示姓名），原因必填（纯空白不算），原因随提交一起进操作记录。
 */
export interface AssignDialogProps {
  readonly open: boolean;
  readonly busy?: boolean;
  readonly error?: ReactNode;
  readonly onCancel: () => void;
  readonly onConfirm: (toUserId: string, reason: string) => void | Promise<void>;
}

export function AssignDialog({
  open,
  busy = false,
  error,
  onCancel,
  onConfirm,
}: AssignDialogProps): ReactElement {
  const { t } = useTranslation();
  const [person, setPerson] = useState('');
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 每次打开都是一张新单：上次选的人与填的原因都不带到这一张。
        if (next) {
          setPerson('');
          setReason('');
        }
        if (!next && !busy) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('approvals.assign.title')}</DialogTitle>
          <DialogDescription>{t('approvals.assign.description')}</DialogDescription>
        </DialogHeader>
        <div className='flex flex-col gap-3'>
          <div className='flex flex-col gap-1'>
            <Label htmlFor='approval-assign-person'>
              {t('approvals.assign.personLabel')}
            </Label>
            <PersonSelect
              id='approval-assign-person'
              value={person}
              onChange={setPerson}
              disabled={busy}
              required
              labels={{
                ariaLabel: t('approvals.assign.personLabel'),
                placeholder: t('approvals.assign.personPlaceholder'),
                searchLabel: t('approvals.assign.searchLabel'),
                emptyLabel: t('approvals.assign.emptyLabel'),
                loadingLabel: t('approvals.assign.loadingLabel'),
                errorLabel: t('approvals.assign.errorLabel'),
                retryLabel: t('approvals.assign.retryLabel'),
                searchPrompt: t('approvals.assign.searchLabel'),
                clearLabel: t('approvals.assign.clearLabel'),
              }}
            />
          </div>
          <div className='flex flex-col gap-1'>
            <Label htmlFor='approval-assign-reason'>
              {t('approvals.assign.reasonLabel')}
            </Label>
            <Textarea
              id='approval-assign-reason'
              aria-label={t('approvals.assign.reasonLabel')}
              placeholder={t('approvals.assign.reasonPlaceholder')}
              value={reason}
              maxLength={2000}
              disabled={busy}
              data-testid='approval-assign-reason'
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {error}
        </div>
        <DialogFooter>
          <Button type='button' variant='outline' disabled={busy} onClick={onCancel}>
            {t('approvals.actions.cancel')}
          </Button>
          <Button
            type='button'
            disabled={busy || person === '' || trimmed === ''}
            data-testid='approval-assign-confirm'
            onClick={() => {
              if (person !== '' && trimmed !== '') void onConfirm(person, trimmed);
            }}
          >
            {t('approvals.actions.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
