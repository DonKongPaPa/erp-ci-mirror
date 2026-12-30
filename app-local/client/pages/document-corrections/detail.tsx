import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { Link, useParams } from 'react-router';

import {
  CorrectionDetailList,
} from '#components/erp/correction-records';
import { CorrectionWithdrawButton } from '#components/erp/correction-withdraw';
import {
  correctionApplicant,
  correctionDocHref,
  correctionStatusTone,
  DOCUMENT_CORRECTION_RESOURCE,
  formatCorrectionTime,
  type CorrectionDetailResponse,
} from '#components/erp/correction-shared';
import { errorText } from '#components/erp/messages';
import { ActionGlyph } from '#components/action-glyph';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Skeleton } from '#components/ui/skeleton';
import { StatusBadge } from '#components/status-badge';
import { useListData } from '#hooks/use-list-data';

import { statusLabel } from './model.js';

/** 更正申请详情：原因、明细、关联审批单摘要与「打开原单据」。审批动作仍去审批页做。 */
export default function DocumentCorrectionDetailPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const { id = '' } = useParams();
  const view = useCan({ resource: DOCUMENT_CORRECTION_RESOURCE, action: 'view' });
  const review = useCan({ resource: DOCUMENT_CORRECTION_RESOURCE, action: 'review' });
  const access = view.can || review.can;
  const path = useMemo(
    () => `document-corrections/${encodeURIComponent(id)}`,
    [id],
  );
  const request = useListData<{ data: CorrectionDetailResponse }>(path, {
    active: access,
  });
  const item = request.data?.data;

  if (view.isPending || review.isPending || (request.loading && item === undefined))
    return (
      <div data-testid='correction-detail' aria-busy='true' className='flex flex-col gap-3 p-4'>
        <Skeleton className='h-6 w-1/3' />
        <Skeleton className='h-4 w-full' />
        <Skeleton className='h-4 w-2/3' />
      </div>
    );

  if (!access)
    return (
      <div data-testid='correction-detail' className='flex flex-col gap-3 p-4'>
        <p role='status' className='text-sm text-muted-foreground'>
          {t('documentCorrections.errors.forbidden')}
        </p>
      </div>
    );

  if (item === undefined)
    return (
      <div data-testid='correction-detail' className='flex flex-col gap-3 p-4'>
        <Alert variant='destructive' role='alert'>
          <AlertDescription>
            {request.error
              ? errorText(request.error, t)
              : t('documentCorrections.errors.notFound')}
          </AlertDescription>
        </Alert>
      </div>
    );

  const approvalId = item.approvalId;
  const applicant = correctionApplicant(item);
  return (
    <div data-testid='correction-detail' className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <h2 className='text-lg font-semibold'>{item.docNo ?? item.docId}</h2>
          <StatusBadge tone={correctionStatusTone(item.status)} size='sm'>
            {statusLabel(t, item.status)}
          </StatusBadge>
          <span className='text-sm text-muted-foreground'>{item.docType}</span>
        </div>
        <span className='flex flex-wrap items-center gap-2'>
          <CorrectionWithdrawButton
            correction={item}
            onWithdrawn={request.reload}
          />
          <Button
            size='sm'
            variant='outline'
            nativeButton={false}
            data-testid='correction-open-doc'
            render={<Link to={correctionDocHref(item.docType, item.docId)} />}
          >
            {t('documentCorrections.detail.openDoc')}
          </Button>
        </span>
      </div>

      <Card>
        <CardHeader className='pb-2'>
          <CardTitle className='text-sm'>{t('documentCorrections.detail.summary')}</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3 text-sm'>
          <div className='flex flex-col gap-1'>
            <span className='font-medium'>{t('documentCorrections.fields.applicant')}</span>
            <span data-testid='correction-applicant' className='flex flex-wrap gap-2'>
              <span>{applicant.name}</span>
              <span className='text-muted-foreground'>{applicant.userId}</span>
            </span>
          </div>
          <div className='flex flex-col gap-1'>
            <span className='font-medium'>{t('documentCorrections.fields.applied')}</span>
            <span>
              <StatusBadge
                tone={item.appliedAt ? 'success' : 'neutral'}
                size='sm'
                data-testid='correction-applied'
              >
                {t(
                  item.appliedAt
                    ? 'documentCorrections.records.applied'
                    : 'documentCorrections.records.recordOnly',
                )}
              </StatusBadge>
            </span>
          </div>
          <div className='flex flex-col gap-1'>
            <span className='font-medium'>{t('documentCorrections.fields.createdAt')}</span>
            <span>{formatCorrectionTime(item.createdAt, locale)}</span>
          </div>
          <div className='flex flex-col gap-1'>
            <span className='font-medium'>{t('documentCorrections.fields.reason')}</span>
            <span className='wrap-anywhere'>{item.reason}</span>
          </div>
          <div className='flex flex-col gap-1'>
            <span className='font-medium'>{t('documentCorrections.fields.details')}</span>
            <CorrectionDetailList details={item.details} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className='pb-2'>
          <CardTitle className='text-sm'>{t('documentCorrections.detail.approval')}</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-wrap items-center gap-2 text-sm'>
          {approvalId ? (
            <>
              <span data-testid='correction-approval-id'>{approvalId}</span>
              {item.approvalStatus ? (
                <StatusBadge tone='neutral' size='sm'>
                  {item.approvalStatus}
                </StatusBadge>
              ) : null}
              <Button
                size='sm'
                variant='outline'
                nativeButton={false}
                data-testid='correction-open-approval'
                render={<Link to={`/approvals/${encodeURIComponent(approvalId)}`} />}
              >
                <ActionGlyph action='review' />
                {t('documentCorrections.detail.openApproval')}
              </Button>
            </>
          ) : (
            <span className='text-muted-foreground'>—</span>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
