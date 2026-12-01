import { useTranslation } from '@nocobase/i18n/client';
import { GripVertical } from 'lucide-react';
import { useRef, useState, type ReactElement } from 'react';

import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';

export interface OperationsReorderRow {
  readonly id: string;
  readonly label: string;
}

/**
 * RS-MFG-004 的「保存排序」对话框：拖动行调整顺序，保存时按当前顺序重排
 * 1..n 的 sortOrder。排序整批写回，服务端拒重复值与不存在的行。
 */
export function OperationsReorderDialog({
  busy,
  error,
  rows,
  onClose,
  onConfirm,
}: {
  readonly busy: boolean;
  readonly error?: string;
  readonly rows: readonly OperationsReorderRow[];
  readonly onClose: () => void;
  readonly onConfirm: (
    items: readonly { readonly id: string; readonly sortOrder: number }[],
  ) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [order, setOrder] = useState<readonly OperationsReorderRow[]>(rows);
  const dragFromRef = useRef<number | null>(null);

  const move = (to: number): void => {
    const index = dragFromRef.current;
    if (index === null || index === to) return;
    setOrder((old) => {
      const next = [...old];
      const [moved] = next.splice(index, 1);
      if (moved === undefined) return old;
      next.splice(to, 0, moved);
      return next;
    });
    dragFromRef.current = to;
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onConfirm(
              order.map((row, index) => ({ id: row.id, sortOrder: index + 1 })),
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('mesSettings.reorder.title')}</DialogTitle>
            <DialogDescription>
              {t('mesSettings.reorder.description')}
            </DialogDescription>
          </DialogHeader>
          <ol
            data-testid='operations-reorder-list'
            className='flex flex-col gap-1 rounded-lg border border-border p-2'
          >
            {order.map((row, index) => (
              <li key={row.id}>
                <Button
                  type='button'
                  variant='ghost'
                  draggable={!busy}
                  aria-label={t('mesSettings.reorder.rowLabel', {
                    name: row.label,
                    index: index + 1,
                  })}
                  data-testid={`reorder-row-${row.id}`}
                  className='w-full cursor-grab justify-start gap-2'
                  onDragStart={() => {
                    dragFromRef.current = index;
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    move(index);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    dragFromRef.current = null;
                  }}
                  onDragEnd={() => {
                    dragFromRef.current = null;
                  }}
                >
                  <GripVertical aria-hidden='true' className='size-4' />
                  <span className='truncate'>{row.label}</span>
                </Button>
              </li>
            ))}
          </ol>
          {error ? (
            <p role='alert' className='text-sm text-destructive'>
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <span className='text-sm text-muted-foreground'>
              {t('mesSettings.reorder.hint')}
            </span>
            <Button
              type='button'
              variant='outline'
              disabled={busy}
              onClick={onClose}
            >
              {t('actions.cancel')}
            </Button>
            <Button type='submit' disabled={busy || order.length === 0}>
              {t('mesSettings.reorder.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
