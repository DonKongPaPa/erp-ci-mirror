import { useTranslation } from '@nocobase/i18n/client';
import { useNavigate } from 'react-router';
import type { ReactElement } from 'react';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';

import { WorkReportForm } from './form.js';
import { WORK_REPORTS_PATH } from './page-id.js';

/** 报工新建：选工单与工序行、班次、员工，填数量后存草稿或直接过账。 */
export default function WorkReportNewPage(): ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <PageContainer>
      <PageHeader
        title={t('workReports.newTitle')}
        description={t('workReports.newDescription')}
      />
      <WorkReportForm
        mode='create'
        onDone={() => {
          void navigate(WORK_REPORTS_PATH);
        }}
      />
    </PageContainer>
  );
}
