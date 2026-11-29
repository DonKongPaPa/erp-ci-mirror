import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';

import { WorkReportsClient, type WorkReportRow } from './client.js';
import { workReportErrorText } from './errors.js';
import { WorkReportForm } from './form.js';
import { WORK_REPORTS_PATH } from './page-id.js';

/** 草稿编辑：只走 PATCH，数量按服务端重算后的累计上限校验；已过账的从详情进不来。 */
export default function WorkReportEditPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const navigate = useNavigate();
  const id = useParams().reportId ?? '';
  const client = useMemo(() => new WorkReportsClient(api), [api]);
  const [row, setRow] = useState<WorkReportRow>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const result = await client.detail(id);
        if (!alive) return;
        if (result.status !== 'draft') {
          setError(t('workReports.errors.REPORT_NOT_DRAFT'));
          return;
        }
        setRow(result);
      } catch (next) {
        if (alive) setError(workReportErrorText(next, t));
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, id, t]);

  return (
    <PageContainer>
      <PageHeader
        title={t('workReports.editTitle')}
        description={t('workReports.editDescription')}
      />
      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : row ? (
        <WorkReportForm
          mode='edit'
          initial={row}
          onDone={() => {
            void navigate(`${WORK_REPORTS_PATH}/${encodeURIComponent(id)}`);
          }}
        />
      ) : null}
    </PageContainer>
  );
}
