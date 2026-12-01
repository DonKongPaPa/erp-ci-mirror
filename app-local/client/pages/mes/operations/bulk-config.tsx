import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement } from 'react';

import { archiveSelectLabels as selectLabels } from '#components/erp/select-labels';
import { WorkCenterSelect } from '#components/erp/work-center-select';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { MES_OPERATION_LIMITS, MES_OPERATION_SWITCHES } from '../page-id.js';

type PatchValues = Record<string, string>;

/**
 * RS-MFG-004 的「统一配置」对话框：九个工序字段，没填的不进 patch，
 * 服务端只改勾选的行。开关用三态下拉，空值表示这一字段保持原值。
 */
export function OperationsBulkConfigDialog({
  count,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  readonly count: number;
  readonly busy: boolean;
  readonly error?: string;
  readonly onClose: () => void;
  readonly onConfirm: (patch: Record<string, unknown>) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [values, setValues] = useState<PatchValues>({});
  const set = (key: string, value: string): void =>
    setValues((old) => {
      const next = { ...old };
      if (value === '') delete next[key];
      else next[key] = value;
      return next;
    });
  const filled = Object.keys(values).length;
  const switchOption = (key: string): ReactElement => (
    <div key={key} className='flex flex-col gap-1'>
      <Label htmlFor={`bulk-config-${key}`}>
        {t(`mesSettings.fields.${key}`)}
      </Label>
      <Select
        value={values[key] ?? ''}
        onValueChange={(value) => set(key, value ?? '')}
        disabled={busy}
      >
        <SelectTrigger
          id={`bulk-config-${key}`}
          aria-label={t(`mesSettings.fields.${key}`)}
        >
          <SelectValue placeholder={t('mesSettings.bulk.keep')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value=''>{t('mesSettings.bulk.keep')}</SelectItem>
          <SelectItem value='true'>{t('mesSettings.fields.yes')}</SelectItem>
          <SelectItem value='false'>{t('mesSettings.fields.no')}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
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
            const patch: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(values)) {
              if (key === 'unitHourlyCapacity') patch[key] = Number(value);
              else if (value === 'true' || value === 'false') patch[key] = value === 'true';
              else patch[key] = value;
            }
            onConfirm(patch);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('mesSettings.bulk.title')}</DialogTitle>
            <DialogDescription>
              {t('mesSettings.bulk.description', { count })}
            </DialogDescription>
          </DialogHeader>
          <div className='grid gap-4 md:grid-cols-2'>
            <div className='flex flex-col gap-1'>
              <Label htmlFor='bulk-config-workCenter'>
                {t('mesSettings.fields.defaultWorkCenter')}
              </Label>
              <WorkCenterSelect
                id='bulk-config-workCenter'
                value={values.defaultWorkCenterId ?? ''}
                onChange={(value) => set('defaultWorkCenterId', value)}
                labels={selectLabels(t, t('mesSettings.fields.defaultWorkCenter'))}
              />
            </div>
            <div className='flex flex-col gap-1'>
              <Label htmlFor='bulk-config-capacity'>
                {t('mesSettings.fields.unitHourlyCapacity')}
              </Label>
              <Input
                id='bulk-config-capacity'
                type='number'
                value={values.unitHourlyCapacity ?? ''}
                onChange={(event) => set('unitHourlyCapacity', event.target.value)}
              />
            </div>
            <div className='flex flex-col gap-1'>
              <Label htmlFor='bulk-config-displayStatus'>
                {t('mesSettings.fields.displayStatus')}
              </Label>
              <Select
                value={values.displayStatus ?? ''}
                onValueChange={(value) => set('displayStatus', value ?? '')}
                disabled={busy}
              >
                <SelectTrigger
                  id='bulk-config-displayStatus'
                  aria-label={t('mesSettings.fields.displayStatus')}
                >
                  <SelectValue placeholder={t('mesSettings.bulk.keep')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value=''>{t('mesSettings.bulk.keep')}</SelectItem>
                  <SelectItem value='active'>
                    {t('mesSettings.fields.displayStatusOn')}
                  </SelectItem>
                  <SelectItem value='inactive'>
                    {t('mesSettings.fields.displayStatusOff')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            {MES_OPERATION_SWITCHES.map((key) => switchOption(key))}
            {MES_OPERATION_LIMITS.map((key) => (
              <div key={key} className='flex flex-col gap-1'>
                <Label htmlFor={`bulk-config-${key}`}>
                  {t(`mesSettings.fields.${key}`)}
                </Label>
                <Input
                  id={`bulk-config-${key}`}
                  value={values[key] ?? ''}
                  onChange={(event) => set(key, event.target.value)}
                />
              </div>
            ))}
          </div>
          {error ? (
            <p role='alert' className='text-sm text-destructive'>
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <span className='text-sm text-muted-foreground'>
              {t('mesSettings.bulk.hint')}
            </span>
            <Button
              type='button'
              variant='outline'
              disabled={busy}
              onClick={onClose}
            >
              {t('actions.cancel')}
            </Button>
            <Button type='submit' disabled={busy || filled === 0}>
              {t('mesSettings.bulk.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
