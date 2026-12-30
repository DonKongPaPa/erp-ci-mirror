import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { Pencil } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useParams } from 'react-router';

import { ConfirmDialog } from '#components/erp/confirm';
import { DetailFields } from '#components/erp/detail';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';

import { WorkReportsClient, type WorkReportRow } from './client.js';
import { workReportErrorText } from './errors.js';
import { formatDateTime } from '../orders/model.js';
import { goodRateText, statusText } from './model.js';
import { WORK_REPORTS_PATH, WORK_REPORTS_RESOURCE } from './page-id.js';

/** 报工详情：已过账只读；草稿可编辑、可过账。没有删除，也没有改过账单数量的入口。 */
export default function WorkReportDetailPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const id = useParams().reportId ?? '';
  const client = useMemo(() => new WorkReportsClient(api), [api]);
  const view = useCan({ resource: WORK_REPORTS_RESOURCE, action: 'view' });
  const post = useCan({ resource: WORK_REPORTS_RESOURCE, action: 'post' });
  const [row, setRow] = useState<WorkReportRow>();
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (view.isPending || !view.can) return;
    let alive = true;
    void (async () => {
      try {
        const result = await client.detail(id);
        if (alive) setRow(result);
      } catch (next) {
        if (alive) setError(workReportErrorText(next, t));
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, id, t, view.can, view.isPending]);

  /** 确认框里失败也必须在 finally 收起来，不能把用户扣在弹层上。 */
  const runPost = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await client.post(id);
      setRow(result);
      toaster.show({
        type: 'success',
        title: t('workReports.toasts.posted', { docNo: result.docNo }),
      });
      setConfirming(false);
    } catch (next) {
      setError(workReportErrorText(next, t));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  const draft = row?.status === 'draft';
  const operationText = row?.operation
    ? `${row.operation.stepNo} ${row.operation.name}`
    : '';
  const defect = row?.defectItems?.[0]?.defectItem;
  const defectText = defect === undefined ? '' : `${defect.code} ${defect.name}`;
  return (
    <PageContainer>
      <PageHeader
        title={row?.docNo ?? t('workReports.detailTitle')}
        description={t('workReports.detailDescription')}
        actions={
          row ? (
            <StatusBadge size='sm' tone={draft ? 'warning' : 'success'}>
              {statusText(t, row.status)}
            </StatusBadge>
          ) : undefined
        }
      />
      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : null}
      {row ? (
        <div className='flex flex-col gap-6'>
          <DetailFields
            layout='pair'
            fields={[
              {
                label: t('workReports.fields.workOrder'),
                value: row.workOrder?.docNo ?? '',
              },
              {
                label: t('workReports.fields.operation'),
                value: operationText,
              },
              { label: t('workReports.fields.shift'), value: row.shift?.title ?? '' },
              {
                label: t('workReports.fields.employeeReadOnly'),
                value: row.employee.name || row.employee.userId,
              },
              {
                label: t('workReports.fields.goodQty'),
                value: <span className='tabular-nums'>{row.goodQty}</span>,
              },
              {
                label: t('workReports.fields.badQty'),
                value: <span className='tabular-nums'>{row.badQty}</span>,
              },
              {
                label: t('workReports.fields.goodRate'),
                value: <span className='tabular-nums'>{goodRateText(row.goodRate)}</span>,
              },
              {
                label: t('workReports.fields.defectItem'),
                value: defectText,
              },
              // RS-MFG-013：设备与备注保存后回读。
              {
                label: t('workReports.fields.equipment'),
                value: row.equipment || '',
              },
              {
                label: t('workReports.fields.note'),
                value: row.note || '',
                wide: true,
              },
              {
                label: t('workReports.fields.simultaneousComplete'),
                value: row.simultaneousComplete
                  ? t('erp.status.active')
                  : t('erp.status.inactive'),
              },
              {
                label: t('workReports.fields.reportedAt'),
                value: row.reportedAt ? formatDateTime(row.reportedAt, locale) : null,
              },
            ]}
          />

          <div className='flex flex-wrap gap-3'>
            <Button
              type='button'
              variant='outline'
              nativeButton={false}
              render={<Link to={`${WORK_REPORTS_PATH}/${encodeURIComponent(id)}`} />}
            >
              {t('workReports.actions.back')}
            </Button>
            {draft && post.can ? (
              <>
                <Button
                  type='button'
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`${WORK_REPORTS_PATH}/${encodeURIComponent(id)}/edit`}
                      aria-label={t('workReports.actions.edit')}
                    />
                  }
                >
                  <Pencil data-icon='inline-start' aria-hidden='true' />
                  {t('workReports.actions.edit')}
                </Button>
                <PendingButton
                  type='button'
                  busy={busy}
                  action='post'
                  onClick={() => setConfirming(true)}
                >
                  {t('workReports.actions.post')}
                </PendingButton>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirming}
        title={t('workReports.confirm.postTitle', { docNo: row?.docNo ?? '' })}
        description={t('workReports.confirm.postDescription')}
        confirmLabel={t('workReports.actions.confirmPost')}
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void runPost()}
      />
      {/* 编辑页盖在详情上；过账成功后留在同一个地址。 */}
      <Outlet />
    </PageContainer>
  );
}
