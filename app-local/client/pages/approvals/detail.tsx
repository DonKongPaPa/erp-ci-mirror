import { ApiClientError, useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useParams, useSearchParams } from 'react-router';

import { useListData } from '#hooks/use-list-data';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Skeleton } from '#components/ui/skeleton';
import { StatusBadge } from '#components/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import {
  OperationLogPanel,
  type OperationLogPage,
} from '#components/erp/operation-log-panel';
import { errorText } from '#components/erp/messages';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';

import {
  ActionDialog,
  type ActionBody,
  type SimpleAction,
} from './ActionDialog.js';
import { AssignDialog } from './AssignDialog.js';
import { CandidatePicker } from './CandidatePicker.js';
import { ApprovalsClient } from './client.js';
import { approvalDocumentTabs } from './document-tabs-registry.js';
import { SnapshotContent } from './document-tabs.js';
import { APPROVAL_RESOURCE, statusLabel, statusTone } from './model.js';
import { ApprovalTimeline } from './Timeline.js';

type Picker = 'delegate' | 'add';

/** 服务端 available 里的审批人动作名，与写端点路径同名。 */
const REVIEW_AVAILABLE = [
  'approve',
  'reject',
  'return',
  'delegate',
  'add-sign',
] as const;

/**
 * 审批详情。两层显隐：useCan 管「功能给没给你」，详情内嵌的可用动作管
 * 「这张单现在能不能点」。审批按钮不再靠地址栏的任务 id 推断；任务 id 只用于发请求。
 * 服务端已按申请人/审批人判定行级资格，页面不做本地行级过滤。
 */
export default function ApprovalDetailPage(): ReactElement {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const taskId = searchParams.get('task') ?? '';
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new ApprovalsClient(api), [api]);
  const submit = useCan({ resource: APPROVAL_RESOURCE, action: 'submit' });
  const review = useCan({ resource: APPROVAL_RESOURCE, action: 'review' });
  const assign = useCan({ resource: APPROVAL_RESOURCE, action: 'assign' });
  const request = useListData<{ data: import('./client.js').ApprovalDetail }>(
    `approvals/${encodeURIComponent(id)}`,
    { active: true },
  );
  const detail = request.data?.data;
  const detailId = detail?.id;
  // 有业务页签的单据（请购单）不再显示通用键值快照；没有登记的仍照旧显示快照。
  const documentTabs = detail
    ? approvalDocumentTabs(detail.collectionName)
    : [];
  const showSnapshot = documentTabs.length === 0;
  // 审批操作记录的可见范围是「申请人 ∪ 各轮审批人」，是行级范围，useCan 推不出来；
  // 只能问服务端那个专用端点：回 200 才显示页签，404（连单据存在与否都不透露）就不显示。
  // 探测只读一页一条；页签里的表体仍由 OperationLogPanel 调同一个端点取数。
  const operationLogPath = useMemo(
    () =>
      detailId === undefined
        ? ''
        : `operation-logs/doc/approval/${encodeURIComponent(detailId)}?page=1&pageSize=1`,
    [detailId],
  );
  const operationLogRead = useListData<OperationLogPage>(operationLogPath, {
    active: detailId !== undefined,
  });
  const showOperationLogTab = operationLogRead.data !== undefined;
  const [action, setAction] = useState<SimpleAction>();
  const [assignOpen, setAssignOpen] = useState(false);
  const [picker, setPicker] = useState<Picker>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [resolvedTaskId, setResolvedTaskId] = useState('');

  const backSearch = useMemo(() => {
    const next = new URLSearchParams(searchParams);
    next.delete('task');
    next.delete('from');
    next.delete('fromId');
    const text = next.toString();
    return text ? `?${text}` : '';
  }, [searchParams]);
  const from = searchParams.get('from');
  const fromId = searchParams.get('fromId') ?? '';
  const backTo =
    from === 'tasks'
      ? '/approvals/tasks'
      : from === 'purchaseRequests' && fromId !== ''
        ? `/purchase-requests/${encodeURIComponent(fromId)}`
        : from === 'financeRequests' && fromId !== ''
          ? `/finance-requests/${encodeURIComponent(fromId)}`
          : '/approvals/mine';
  const available = new Set(detail?.available ?? []);
  // 兼容 lifecycle 的转移名（sendBack / addSign），服务端给的是写端点同名动作。
  const hasReview = (name: (typeof REVIEW_AVAILABLE)[number] | 'addSign') =>
    available.has(name) ||
    (name === 'return' && available.has('sendBack')) ||
    (name === 'add-sign' && available.has('addSign'));
  const canReview =
    review.can && REVIEW_AVAILABLE.some((name) => hasReview(name));
  const canSubmit = submit.can;
  const canAssign = assign.can;
  const urlTaskMatches =
    detail?.records.some(
      (record) =>
        record.id === taskId &&
        (record.status === 'pending' || record.status === 'assigned'),
    ) ?? false;
  const reviewTaskId = urlTaskMatches ? taskId : resolvedTaskId;

  // 详情可以直接打开（通知链接未必带 task 参数）；待办端点只回本人的任务，用它定位任务。
  useEffect(() => {
    let active = true;
    if (!canReview || !detailId || urlTaskMatches) return;
    void client
      .tasks({
        scope: 'pending',
        q: '',
        page: 1,
        pageSize: 100,
        sortBy: 'createdAt',
        sortDir: 'desc',
      })
      .then((page) => {
        if (active)
          setResolvedTaskId(
            page.data.find((row) => row.approvalId === detailId)?.id ?? '',
          );
      })
      .catch(() => {
        if (active) setResolvedTaskId('');
      });
    return () => {
      active = false;
    };
  }, [canReview, client, detailId, urlTaskMatches]);

  const toastTitle = (kind: SimpleAction | Picker): string => {
    switch (kind) {
      case 'approve':
        return t('approvals.actions.approveSaved');
      case 'reject':
        return t('approvals.actions.rejectSaved');
      case 'return':
        return t('approvals.actions.returnSaved');
      case 'delegate':
        return t('approvals.actions.delegateSaved');
      case 'add':
        return t('approvals.actions.addSignSaved');
      case 'withdraw':
        return t('approvals.actions.withdrawSaved');
      case 'abort':
        return t('approvals.actions.abortSaved');
      case 'resubmit':
        return t('approvals.actions.resubmitSaved');
      default:
        return t('approvals.actions.saved');
    }
  };

  const run = async (
    kind: SimpleAction | Picker,
    body: ActionBody & {
      readonly ids?: readonly string[];
      readonly position?: 'before' | 'after';
    },
    reason?: string,
  ): Promise<void> => {
    if (!detail) return;
    setBusy(true);
    setError(undefined);
    try {
      if (kind === 'delegate' || kind === 'add') {
        if (!reviewTaskId) return;
        const ids = body.ids ?? [];
        await client.review(
          reviewTaskId,
          kind === 'delegate' ? 'delegate' : 'add-sign',
          kind === 'delegate'
            ? { toUserId: ids[0], comment: body.comment }
            : {
                userIds: [...ids],
                comment: body.comment,
                position: body.position ?? 'before',
              },
        );
      } else if (kind === 'withdraw' || kind === 'abort') {
        await client.applicant(detail.id, kind, reason);
      } else if (kind === 'resubmit') {
        await client.resubmit(detail.id, body.data ?? {});
      } else if (reviewTaskId) {
        await client.review(reviewTaskId, kind, {
          comment: body.comment,
          ...(body.returnToNodeKey
            ? { returnToNodeKey: body.returnToNodeKey }
            : {}),
        });
      }
      setAction(undefined);
      setPicker(undefined);
      toaster.show({ type: 'success', title: toastTitle(kind) });
      request.reload();
    } catch (next) {
      setError(errorText(next, t));
    } finally {
      setBusy(false);
    }
  };

  const runAssign = async (toUserId: string, reason: string): Promise<void> => {
    if (!detail) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.assign(detail.id, { toUserId, reason });
      setAssignOpen(false);
      toaster.show({ type: 'success', title: t('approvals.actions.assignSaved') });
      request.reload();
    } catch (next) {
      setError(errorText(next, t));
    } finally {
      setBusy(false);
    }
  };

  const loading =
    submit.isPending ||
    review.isPending ||
    assign.isPending ||
    (request.loading && detail === undefined);
  // 页级动作收进 PageHeader：返回最左且次要，通过是唯一主操作，破坏性的终止在最后。
  const pageActions = (
    <>
      <Button
        variant='outline'
        size='sm'
        nativeButton={false}
        render={<Link to={{ pathname: backTo, search: backSearch }} />}
      >
        {t('approvals.detail.back')}
      </Button>
      {detail ? (
        <>
          <StatusBadge
            tone={statusTone(detail.status)}
            size='sm'
            className='min-w-0 shrink'
          >
            <span className='truncate'>{statusLabel(t, detail.status)}</span>
          </StatusBadge>
          {canReview && hasReview('approve') ? (
            <Button
              size='sm'
              disabled={busy || !reviewTaskId}
              onClick={() => setAction('approve')}
            >
              {t('approvals.actions.approve')}
            </Button>
          ) : null}
          {canReview && hasReview('reject') ? (
            <Button
              size='sm'
              variant='outline'
              disabled={busy || !reviewTaskId}
              onClick={() => setAction('reject')}
            >
              {t('approvals.actions.reject')}
            </Button>
          ) : null}
          {canReview && hasReview('return') ? (
            <Button
              size='sm'
              variant='outline'
              disabled={busy || !reviewTaskId}
              onClick={() => setAction('return')}
            >
              {t('approvals.actions.return')}
            </Button>
          ) : null}
          {canReview && hasReview('delegate') ? (
            <Button
              size='sm'
              variant='outline'
              disabled={busy || !reviewTaskId}
              onClick={() => setPicker('delegate')}
            >
              {t('approvals.actions.delegate')}
            </Button>
          ) : null}
          {canReview && hasReview('add-sign') ? (
            <Button
              size='sm'
              variant='outline'
              disabled={busy || !reviewTaskId}
              onClick={() => setPicker('add')}
            >
              {t('approvals.actions.addSign')}
            </Button>
          ) : null}
          {canSubmit && available.has('submit') ? (
            <Button
              size='sm'
              variant='outline'
              disabled={busy}
              onClick={() => setAction('resubmit')}
            >
              {t('approvals.actions.resubmit')}
            </Button>
          ) : null}
          {canSubmit && available.has('withdraw') ? (
            <Button
              size='sm'
              variant='outline'
              disabled={busy}
              onClick={() => setAction('withdraw')}
            >
              {t('approvals.actions.withdraw')}
            </Button>
          ) : null}
          {canAssign &&
          (detail.status === 'submitted' || detail.status === 'processing') ? (
            <Button
              size='sm'
              variant='outline'
              disabled={busy}
              onClick={() => setAssignOpen(true)}
            >
              {t('approvals.actions.assign')}
            </Button>
          ) : null}
          {canSubmit && available.has('abort') ? (
            <Button
              size='sm'
              variant='destructive'
              disabled={busy}
              onClick={() => setAction('abort')}
            >
              {t('approvals.actions.abort')}
            </Button>
          ) : null}
        </>
      ) : null}
    </>
  );

  return (
    <PageContainer
      data-testid='approval-detail'
      aria-busy={loading ? 'true' : undefined}
      className='max-w-4xl'
    >
      {loading ? (
        <div className='flex flex-col gap-3'>
          <Skeleton className='h-6 w-1/3' />
          <Skeleton className='h-4 w-full' />
          <Skeleton className='h-4 w-2/3' />
        </div>
      ) : (
        <>
          <PageHeader
            title={t('approvals.detail.title')}
            description={
              detail
                ? t('approvals.detail.round', { round: detail.currentRound })
                : undefined
            }
            actions={pageActions}
          />

          {error ? (
            <Alert variant='destructive' role='alert'>
              <AlertTriangle className='size-4' />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          {detail === undefined ? (
            <Card>
              <CardContent className='text-sm text-muted-foreground'>
                {request.error
                  ? request.error instanceof ApiClientError &&
                    request.error.status === 404
                    ? t('approvals.detail.outOfScope')
                    : errorText(request.error, t)
                  : t('approvals.detail.notFound')}
              </CardContent>
            </Card>
          ) : (
            <div className='flex flex-col gap-4'>
              {detail.status === 'approved' ? (
                <p role='status' className='text-sm text-muted-foreground'>
                  {t('approvals.detail.approvedNotice')}
                </p>
              ) : null}
              {!canSubmit && !canReview && !canAssign ? (
                <p role='status' className='text-sm text-muted-foreground'>
                  {t('approvals.detail.noAccess')}
                </p>
              ) : null}
              <Card>
                <CardHeader>
                  <CardTitle>{t('approvals.detail.document')}</CardTitle>
                </CardHeader>
                <CardContent>
                  <Tabs
                    defaultValue={
                      showSnapshot ? 'snapshot' : documentTabs[0]?.key
                    }
                  >
                    <TabsList
                      variant='line'
                      className='max-w-full overflow-x-auto'
                    >
                      {showSnapshot ? (
                        <TabsTrigger value='snapshot' className='shrink-0 px-3'>
                          {t('approvals.detail.snapshot')}
                        </TabsTrigger>
                      ) : null}
                      {documentTabs.map((tab) => (
                        <TabsTrigger
                          key={tab.key}
                          value={tab.key}
                          className='shrink-0 px-3'
                        >
                          {t(tab.titleKey)}
                        </TabsTrigger>
                      ))}
                      {showOperationLogTab ? (
                        <TabsTrigger
                          value='operationLog'
                          className='shrink-0 px-3'
                        >
                          {t('operationLog.tab')}
                        </TabsTrigger>
                      ) : null}
                    </TabsList>
                    {showSnapshot ? (
                      <TabsContent value='snapshot'>
                        <SnapshotContent detail={detail} />
                      </TabsContent>
                    ) : null}
                    {documentTabs.map((tab) => (
                      <TabsContent key={tab.key} value={tab.key}>
                        {tab.render(detail)}
                      </TabsContent>
                    ))}
                    {showOperationLogTab ? (
                      <TabsContent value='operationLog'>
                        <OperationLogPanel
                          docType='approval'
                          docId={detail.id}
                        />
                      </TabsContent>
                    ) : null}
                  </Tabs>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>{t('approvals.detail.timeline')}</CardTitle>
                </CardHeader>
                <CardContent>
                  <ApprovalTimeline detail={detail} />
                </CardContent>
              </Card>
            </div>
          )}

          {action === 'withdraw' || action === 'abort' ? (
            <VoidReasonDialog
              open={detail !== undefined}
              summary={detail?.id ?? ''}
              busy={busy}
              error={error ? <span role='alert'>{error}</span> : undefined}
              onCancel={() => setAction(undefined)}
              onConfirm={(reason) => void run(action, {}, reason)}
            />
          ) : action && detail ? (
            <ActionDialog
              action={action}
              detail={detail}
              onClose={() => setAction(undefined)}
              onConfirm={(body) => void run(action, body)}
            />
          ) : null}
          {assignOpen && detail ? (
            <AssignDialog
              open={assignOpen}
              busy={busy}
              onCancel={() => setAssignOpen(false)}
              onConfirm={(toUserId, reason) => void runAssign(toUserId, reason)}
            />
          ) : null}
          {picker && reviewTaskId ? (
            <CandidatePicker
              taskId={reviewTaskId}
              type={picker}
              client={client}
              onClose={() => setPicker(undefined)}
              onConfirm={(body) => void run(picker, body)}
            />
          ) : null}
          {/* 「打开单据」的预览抽屉是这里的子路由浮层；页面留在原处，不丢页签与滚动。 */}
          <Outlet />
        </>
      )}
    </PageContainer>
  );
}
