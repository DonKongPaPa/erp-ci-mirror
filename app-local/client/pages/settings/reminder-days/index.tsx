import { useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { Card } from '#components/ui/card';
import { Input } from '#components/ui/input';

/**
 * RS-SET-026：全局提醒天数。五组是旧系统事实（2/2/2/0/0），范围 0–99。
 * 默认值来自服务端（库里没有行时用代码常量）；保存走 PATCH，没有删除入口。
 */
interface ReminderDays {
  salesDelivery: number;
  purchaseDelivery: number;
  productionDelivery: number;
  workOrder: number;
  operation: number;
}

const KEYS = [
  'salesDelivery',
  'purchaseDelivery',
  'productionDelivery',
  'workOrder',
  'operation',
] as const;

export default function ReminderDaysPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [days, setDays] = useState<ReminderDays | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request<ReminderDays>({ path: 'settings/reminder-days', signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setDays(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          toaster.show({ type: 'error', title: t('reminderDays.loadFailed') });
        }
      });
    return () => controller.abort();
  }, [api, t, toaster]);

  const save = async (): Promise<void> => {
    if (days === null) return;
    setSaving(true);
    try {
      const saved = await api.request<ReminderDays>({
        path: 'settings/reminder-days',
        method: 'PATCH',
        json: days,
      });
      setDays(saved);
      toaster.show({ type: 'success', title: t('reminderDays.saved') });
    } catch {
      toaster.show({ type: 'error', title: t('reminderDays.saveFailed') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader
        title={t('reminderDays.title')}
        description={t('reminderDays.description')}
      />
      <Card className='flex flex-col gap-4 p-6'>
        <p role='note' className='text-sm text-muted-foreground'>
          {t('reminderDays.pendingConfirmation')}
        </p>
        {KEYS.map((key) => (
          <label key={key} className='flex flex-col gap-1 text-sm'>
            <span>{t(`reminderDays.${key}`)}</span>
            <Input
              type='number'
              min={0}
              max={99}
              step={1}
              aria-label={t(`reminderDays.${key}`)}
              value={days?.[key] ?? ''}
              disabled={days === null}
              className='w-32'
              onChange={(event) => {
                const value = Number(event.target.value);
                setDays((current) =>
                  current === null
                    ? current
                    : { ...current, [key]: Math.min(99, Math.max(0, Math.trunc(value))) },
                );
              }}
            />
          </label>
        ))}
        <div>
          <PendingButton
            busy={saving}
            action='save'
            pendingLabel={t('reminderDays.saving')}
            onClick={() => void save()}
          >
            {t('reminderDays.save')}
          </PendingButton>
        </div>
      </Card>
    </PageContainer>
  );
}
