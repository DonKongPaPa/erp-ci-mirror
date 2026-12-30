import { useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { Card } from '#components/ui/card';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';

/**
 * R-132：公司信息（名称、地址、电话、开户行、账号），五项都可留空。
 * 服务端只允许 root 读写（bizDict.manage）；这里只做表单与保存反馈。
 */
interface CompanyInfo {
  name: string;
  address: string;
  phone: string;
  bankName: string;
  accountNo: string;
}

const EMPTY: CompanyInfo = {
  name: '',
  address: '',
  phone: '',
  bankName: '',
  accountNo: '',
};
const KEYS = ['name', 'address', 'phone', 'bankName', 'accountNo'] as const;

export default function CompanyInfoSettingsPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [info, setInfo] = useState<CompanyInfo | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request<CompanyInfo>({
        path: 'settings/company-info',
        signal: controller.signal,
      })
      .then((value) => {
        if (!controller.signal.aborted) setInfo({ ...EMPTY, ...value });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          toaster.show({ type: 'error', title: t('companyInfo.loadFailed') });
        }
      });
    return () => controller.abort();
  }, [api, t, toaster]);

  const save = async (): Promise<void> => {
    if (info === null) return;
    setSaving(true);
    try {
      const saved = await api.request<CompanyInfo>({
        path: 'settings/company-info',
        method: 'PATCH',
        json: info,
      });
      setInfo({ ...EMPTY, ...saved });
      toaster.show({ type: 'success', title: t('companyInfo.saved') });
    } catch {
      toaster.show({ type: 'error', title: t('companyInfo.saveFailed') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader
        title={t('companyInfo.title')}
        description={t('companyInfo.description')}
      />
      <Card className='flex max-w-3xl flex-col gap-4 p-6'>
        {KEYS.map((key) =>
          key === 'address' ? (
            <label key={key} className='flex flex-col gap-1 text-sm'>
              <span>{t(`companyInfo.${key}`)}</span>
              <Textarea
                aria-label={t(`companyInfo.${key}`)}
                value={info?.[key] ?? ''}
                disabled={info === null}
                onChange={(event) => {
                  const value = event.target.value;
                  setInfo((current) =>
                    current === null ? current : { ...current, [key]: value },
                  );
                }}
              />
            </label>
          ) : (
            <label key={key} className='flex flex-col gap-1 text-sm'>
              <span>{t(`companyInfo.${key}`)}</span>
              <Input
                aria-label={t(`companyInfo.${key}`)}
                value={info?.[key] ?? ''}
                disabled={info === null}
                onChange={(event) => {
                  const value = event.target.value;
                  setInfo((current) =>
                    current === null ? current : { ...current, [key]: value },
                  );
                }}
              />
            </label>
          ),
        )}
        <div>
          <PendingButton
            busy={saving}
            action='save'
            pendingLabel={t('companyInfo.saving')}
            disabled={info === null}
            onClick={() => void save()}
          >
            {t('companyInfo.save')}
          </PendingButton>
        </div>
      </Card>
    </PageContainer>
  );
}
