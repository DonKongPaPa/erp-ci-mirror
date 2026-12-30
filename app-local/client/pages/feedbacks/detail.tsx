import { ApiClientError, useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link, useParams } from 'react-router';

import { DetailFields } from '#components/erp/detail';
import { RouteDialog } from '#components/route-dialog';
import { dateTimeText } from '#lib/format';
import { useRouteOverlay } from '#components/use-route-overlay';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Skeleton } from '#components/ui/skeleton';
import { StatusBadge } from '#components/status-badge';

import { FeedbackClient, type FeedbackRow } from './client.js';
import { DiscardControl } from './discard.js';
import {
  FeedbackSheetForm,
  type FeedbackFormValues,
} from './FeedbackSheetForm.js';
import { FQC_RESOURCE } from './page-id.js';
import { FeedbackProgressDetails } from './progress.js';
import { feedbackErrorText } from './reasons.js';

/**
 * 详情与编辑。持「维护反馈单」的人可以改字段与丢弃；只持「提交反馈」的人打开的是
 * 自己那张单的只读详情（按建单人本人判），没有会落库的按钮。两个动作都没有时只看到一句说明。
 * 原文只读，更正走备注。
 */
export default function FeedbackDetailPage(): ReactElement {
  const { t } = useTranslation();
  return (
    <RouteDialog title={t('feedbacks.form.titleEdit')}>
      <FeedbackDetailSheet />
    </RouteDialog>
  );
}

function FeedbackDetailSheet(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const { feedbackId = '' } = useParams();
  const api = useApiClient();
  const toaster = useToaster();
  const { close } = useRouteOverlay();
  const client = useMemo(() => new FeedbackClient(api), [api]);
  const maintain = useCan({ resource: FQC_RESOURCE, action: 'maintain' });
  const submit = useCan({ resource: FQC_RESOURCE, action: 'submit' });

  const [item, setItem] = useState<FeedbackRow>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  /** 详情每次真正换成新数据就自增；表单以它为 key，状态跟着新详情重建。 */
  const [formVersion, setFormVersion] = useState(0);

  const permissionsReady = !maintain.isPending && !submit.isPending;
  const allowed = permissionsReady && (maintain.can || submit.can);

  const load = useCallback(
    () => (maintain.can ? client.get(feedbackId) : client.mineDetail(feedbackId)),
    [client, feedbackId, maintain.can],
  );

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    load().then(
      (result) => {
        if (active) {
          setItem(result);
          setFormVersion((value) => value + 1);
        }
      },
      (next: unknown) => {
        if (active) setError(feedbackErrorText(next, t));
      },
    );
    return () => {
      active = false;
    };
  }, [allowed, load, reloadToken, t]);

  const onSave = async (values: FeedbackFormValues): Promise<void> => {
    if (!item) return;
    setSaving(true);
    try {
      const {
        channel: _channel,
        content: _content,
        senderName: _senderName,
        senderContact: _senderContact,
        ...update
      } = values;
      // 带上表单加载时读到的附件旧值，服务端才认得出别人的改动；冲突后重新拉详情。
      const updated = await client.update(item.id, {
        ...update,
        expectedAttachmentIds: item.attachmentIds ?? [],
      });
      setItem(updated);
      setError(undefined);
      toaster.show({ type: 'success', title: t('feedbacks.form.saved') });
    } catch (error) {
      if (error instanceof ApiClientError && error.reason === 'FEEDBACK_CONFLICT') {
        // 表单会因 reloadToken 重建、丢掉自己的行内报错，把这句话提到页面层。
        setError(feedbackErrorText(error, t));
        setReloadToken((value) => value + 1);
      }
      throw error;
    } finally {
      setSaving(false);
    }
  };

  // 页面模块已随入口包就绪；占位只在权限判定与详情读取中出现，高度接近表单即可，不撑满视口。
  return (
    <>
      {!permissionsReady ? (
        <p role='status' className='flex items-center gap-2 text-sm'>
          <Loader2 className='size-4 animate-spin' />
          {t('feedbacks.loading')}
        </p>
      ) : !allowed ? (
        <p role='status' className='text-sm text-muted-foreground'>
          {t('feedbacks.detailNoAccess')}
        </p>
      ) : !item ? (
        error ? (
          <Alert variant='destructive' role='alert'>
            <AlertTriangle className='size-4' />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : (
          <div aria-busy='true' className='flex flex-col gap-3'>
            <Skeleton className='h-4 w-1/2' />
            <Skeleton className='h-4 w-full' />
            <Skeleton className='h-4 w-2/3' />
          </div>
        )
      ) : !maintain.can ? (
        <div className='flex flex-col gap-4'>
          {error ? (
            <Alert variant='destructive' role='alert'>
              <AlertTriangle className='size-4' />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className='flex flex-wrap items-center gap-2'>
            <StatusBadge tone={item.status === 'open' ? 'info' : 'neutral'} size='sm'>
              {t(`feedbacks.status.${item.status}`)}
            </StatusBadge>
            <span className='text-xs text-muted-foreground'>
              {dateTimeText(item.createdAt, locale)}
            </span>
          </div>
          <FeedbackProgressDetails progress={item.progress} locale={locale} />
          <DetailFields
            fields={[
              { label: t('feedbacks.form.customerName'), value: item.customerName },
              { label: t('feedbacks.form.productName'), value: item.productName },
              { label: t('feedbacks.form.model'), value: item.model },
              { label: t('feedbacks.form.batchNo'), value: item.batchNo },
              {
                label: t('feedbacks.form.bizDocType'),
                value: item.bizDocType
                  ? t(`feedbacks.bizDocTypes.${item.bizDocType}`, {
                      defaultValue: item.bizDocType,
                    })
                  : null,
              },
              { label: t('feedbacks.form.bizDocNo'), value: item.bizDocNo },
              {
                label: t('feedbacks.form.content'),
                value: (
                  <p className='whitespace-pre-wrap leading-6'>{item.content}</p>
                ),
                wide: true,
              },
            ]}
          />
          {item.attachments.length > 0 ? (
            <ul className='flex flex-wrap gap-3 text-sm'>
              {item.attachments.map((file) => (
                <li key={file.id}>
                  {file.purgedAt ? (
                    <span className='text-muted-foreground'>
                      {file.filename} ·{' '}
                      {t('feedbacks.attachmentPurged', {
                        date: dateTimeText(file.purgedAt, locale),
                      })}
                    </span>
                  ) : (
                    <a className='underline' href={file.url}>
                      {file.filename}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : (
        <div className='flex flex-col gap-4'>
          {error ? (
            <Alert variant='destructive' role='alert'>
              <AlertTriangle className='size-4' />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className='flex flex-wrap items-center gap-2'>
            <StatusBadge tone={item.status === 'open' ? 'info' : 'neutral'} size='sm'>
              {t(`feedbacks.status.${item.status}`)}
            </StatusBadge>
            <StatusBadge tone='neutral' size='sm'>
              {t('feedbacks.detail.submitter', { name: item.submitterName ?? '-' })}
            </StatusBadge>
            <span className='text-xs text-muted-foreground'>
              {dateTimeText(item.createdAt, locale)}
            </span>
          </div>

          {item.screening ? (
            <div className='rounded-md border bg-muted/30 p-3 text-sm'>
              <p className='font-medium'>{t('feedbacks.detail.screening')}</p>
              <p className='text-muted-foreground'>
                {t('feedbacks.detail.screeningSummary', {
                  outcome: t(`feedbacks.outcomes.${item.screening.outcome}`, {
                    defaultValue: item.screening.outcome,
                  }),
                  summary: item.screening.summary ?? '-',
                })}
              </p>
            </div>
          ) : null}
          {item.ticket ? (
            <div className='flex items-center gap-2 text-sm'>
              <StatusBadge tone='info' size='sm'>
                {t('feedbacks.detail.ticket', { code: item.ticket.code })}
              </StatusBadge>
              <Button nativeButton={false} render={<Link to='/quality' />} variant='outline' size='sm'>
                {t('feedbacks.detail.goConfirm')}
              </Button>
            </div>
          ) : null}
          {item.attachments.length > 0 ? (
            <ul className='flex flex-wrap gap-3 text-sm'>
              {item.attachments.map((file) => (
                <li key={file.id}>
                  {file.purgedAt ? (
                    <span className='text-muted-foreground'>
                      {file.filename} ·{' '}
                      {t('feedbacks.attachmentPurged', {
                        date: dateTimeText(file.purgedAt, locale),
                      })}
                    </span>
                  ) : (
                    <a className='underline' href={file.url}>
                      {file.filename}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : null}

          {item.canEdit ? (
            <FeedbackSheetForm
              // 冲突后详情换新数据，表单的附件/文本 state 都必须跟着重建；否则表单里
              // 还是旧附件，却配上新版本发出去，别人刚加的附件会被静默解绑。
              key={formVersion}
              mode='edit'
              client={client}
              feedback={item}
              saving={saving}
              onSave={onSave}
              onCancel={() => void close()}
            />
          ) : (
            <p role='status' className='text-sm text-muted-foreground'>
              {t('feedbacks.detail.readOnly')}
            </p>
          )}

          {item.canDiscard ? (
            <DiscardControl
              item={item}
              client={client}
              onDiscarded={() => setReloadToken((value) => value + 1)}
            />
          ) : null}
        </div>
      )}
    </>
  );
}
