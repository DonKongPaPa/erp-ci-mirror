import { ApiClientError, useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { Card } from '#components/ui/card';
import { Input } from '#components/ui/input';

/**
 * RS-SET-019：全局数量/单价小数位，默认 3、取值 0–6。
 * 「调高后不可降低」由服务端挡住（422 PRECISION_CANNOT_DECREASE），这里只把规则
 * 写在说明里并把规则码翻成文案；已有单据不会被重算。
 */
interface Precision {
  qty: number;
  price: number;
}

const KEYS = ['qty', 'price'] as const;

export default function PrecisionSettingsPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [precision, setPrecision] = useState<Precision | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request<Precision>({ path: 'settings/precision', signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setPrecision(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          toaster.show({ type: 'error', title: t('precisionSettings.loadFailed') });
        }
      });
    return () => controller.abort();
  }, [api, t, toaster]);

  const save = async (): Promise<void> => {
    if (precision === null) return;
    setSaving(true);
    try {
      const saved = await api.request<Precision>({
        path: 'settings/precision',
        method: 'PATCH',
        json: precision,
      });
      setPrecision(saved);
      toaster.show({ type: 'success', title: t('precisionSettings.saved') });
    } catch (error) {
      const cannotDecrease =
        error instanceof ApiClientError && error.reason === 'PRECISION_CANNOT_DECREASE';
      toaster.show({
        type: 'error',
        title: t(cannotDecrease ? 'precisionSettings.cannotDecrease' : 'precisionSettings.saveFailed'),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader
        title={t('precisionSettings.title')}
        description={t('precisionSettings.description')}
      />
      <Card className='flex flex-col gap-4 p-6'>
        {KEYS.map((key) => (
          <label key={key} className='flex flex-col gap-1 text-sm'>
            <span>{t(`precisionSettings.${key}`)}</span>
            <Input
              type='number'
              min={0}
              max={6}
              step={1}
              aria-label={t(`precisionSettings.${key}`)}
              value={precision?.[key] ?? ''}
              disabled={precision === null}
              className='w-32'
              onChange={(event) => {
                const value = Number(event.target.value);
                setPrecision((current) =>
                  current === null
                    ? current
                    : { ...current, [key]: Math.min(6, Math.max(0, Math.trunc(value))) },
                );
              }}
            />
          </label>
        ))}
        <p className='text-sm text-muted-foreground'>{t('precisionSettings.rule')}</p>
        <div>
          <PendingButton
            busy={saving}
            action='save'
            pendingLabel={t('precisionSettings.saving')}
            onClick={() => void save()}
          >
            {t('precisionSettings.save')}
          </PendingButton>
        </div>
      </Card>
    </PageContainer>
  );
}
