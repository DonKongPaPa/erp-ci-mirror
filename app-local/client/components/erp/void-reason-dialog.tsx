import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement, type ReactNode } from 'react';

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
import { Textarea } from '#components/ui/textarea';

/**
 * R-080 全站共用的「作废带原因」对话框（库存类先接，财务 / 订单 / 生产照此接）：
 * 一句说明写清作废哪张单、作废后不能恢复；原因是必填项，三个常用原因点一下填进输入框、
 * 仍可手改；空原因（含只有空白）时确认按钮不可用。
 *
 * 对外的接口只有单据摘要与确认后回传的原因，调用方不需要知道内部状态：
 *   <VoidReasonDialog open={...} summary={doc.docNo} busy={...} error={...}
 *     onCancel={() => setTarget(undefined)}
 *     onConfirm={(reason) => void runVoid(target, reason)} />
 */
export interface VoidReasonDialogProps {
  readonly open: boolean;
  /** 单据摘要（一般传单号），写进「作废 {{summary}}？」这句标题。 */
  readonly summary: string;
  /** 同一套必填原因弹窗也给撤回、取消用：只换文案键，不改交互。缺省仍是作废。 */
  readonly reasonKind?:
    | 'void'
    | 'withdraw'
    | 'correction-withdraw'
    | 'revokeComplete'
    | 'cancel-order'
    | 'stocktaking-cancel';
  /** 调用方补充的一句后果说明（例如取消订单后退回来源请购单）；缺省不显示。 */
  readonly note?: ReactNode;
  readonly busy?: boolean;
  readonly error?: ReactNode;
  /** R-138：作废前金额后果；没有时只显示通用说明。 */
  readonly details?: ReactNode;
  readonly onCancel: () => void;
  /** 只有 reason 去掉首尾空白后非空才调用；传出去的是 trim 后的文本。 */
  readonly onConfirm: (reason: string) => void | Promise<void>;
}

const QUICK_REASONS = [
  { key: 'typo', label: 'voidReason.quick.typo' },
  { key: 'duplicate', label: 'voidReason.quick.duplicate' },
  { key: 'agreed', label: 'voidReason.quick.agreed' },
] as const;

export function VoidReasonDialog({
  open,
  summary,
  reasonKind = 'void',
  note,
  busy = false,
  error,
  details,
  onCancel,
  onConfirm,
}: VoidReasonDialogProps): ReactElement {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  const keys =
    reasonKind === 'correction-withdraw'
      ? 'documentCorrections.withdraw'
      : reasonKind === 'revokeComplete'
        ? 'revokeCompleteReason'
        : reasonKind === 'withdraw'
          ? 'withdrawReason'
          : reasonKind === 'cancel-order'
            ? 'cancelOrderReason'
            : reasonKind === 'stocktaking-cancel'
              ? 'stocktaking.cancelConfirm'
              : 'voidReason';
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 每次打开都是一张新单：上一次填的原因不带到这一张。
        if (next) setReason('');
        if (!next && !busy) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(`${keys}.title`, { summary })}</DialogTitle>
          <DialogDescription>{t(`${keys}.description`)}</DialogDescription>
          {note === undefined ? null : (
            <p className='text-sm text-muted-foreground'>{note}</p>
          )}
        </DialogHeader>
        <div className='flex flex-col gap-3'>
          {details}
          <div className='flex flex-wrap gap-2'>
            {QUICK_REASONS.map(({ key, label }) => (
              <Button
                key={key}
                type='button'
                variant='outline'
                size='sm'
                disabled={busy}
                data-testid={`void-reason-quick-${key}`}
                onClick={() => setReason(t(label))}
              >
                {t(label)}
              </Button>
            ))}
          </div>
          <Textarea
            aria-label={t(`${keys}.reasonLabel`)}
            placeholder={t(`${keys}.reasonPlaceholder`)}
            value={reason}
            maxLength={200}
            disabled={busy}
            data-testid='void-reason-input'
            onChange={(event) => setReason(event.target.value)}
          />
          {error}
        </div>
        <DialogFooter>
          <Button
            type='button'
            variant='outline'
            disabled={busy}
            onClick={onCancel}
          >
            {t(`${keys}.cancel`)}
          </Button>
          <PendingButton
            type='button'
            variant='destructive'
            busy={busy}
            disabled={trimmed === ''}
            data-testid='void-reason-confirm'
            onClick={() => {
              if (trimmed !== '') void onConfirm(trimmed);
            }}
          >
            {t(`${keys}.confirm`)}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
