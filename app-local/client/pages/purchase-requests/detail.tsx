import {
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import {
  Link,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useResolvedPath,
} from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
import { ConfirmDialog } from '#components/erp/confirm';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  DocumentPage,
  DocumentSection,
  DocumentStatusBar,
} from '#components/erp/document';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { errorText } from '#components/erp/messages';
import { OperationLogPanel } from '#components/erp/operation-log-panel';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';

import { useAncestorSearch } from '../../routing/route-context.js';
import { PurchaseRequestsClient } from './client.js';
import { RequestStatusBadge } from './fields.js';
import {
  PURCHASE_REQUESTS_LIST_KEYS,
  PURCHASE_REQUESTS_RESOURCE,
} from './page-id.js';
import { usePurchaseRequest } from './record.js';
import {
  PurchaseRequestHeaderFields,
  PurchaseRequestLines,
} from './request-view.js';

/** 一张请购单的详情：表头、明细、表尾合计、审批状态与这一刻能做的操作。 */
export default function PurchaseRequestDetailPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const { session } = useAuthentication();
  const navigate = useNavigate();
  const location = useLocation();
  const id = useParams().purchaseRequestId ?? '';
  const client = useMemo(() => new PurchaseRequestsClient(api), [api]);
  const view = useCan({ resource: PURCHASE_REQUESTS_RESOURCE, action: 'view' });
  const update = useCan({
    resource: PURCHASE_REQUESTS_RESOURCE,
    action: 'update',
  });
  const submit = useCan({
    resource: PURCHASE_REQUESTS_RESOURCE,
    action: 'submit',
  });
  const voiding = useCan({
    resource: PURCHASE_REQUESTS_RESOURCE,
    action: 'void',
  });
  const convert = useCan({
    resource: PURCHASE_REQUESTS_RESOURCE,
    action: 'convert',
  });
  const record = usePurchaseRequest(id, view.can);
  const request = record.data;
  const editable =
    request?.status === 'draft' || request?.status === 'rejected';
  // 只有申请人本人能在审批中撤回；服务端仍按 requesterUserId 做 403 兜底。
  const isApplicant =
    request?.requester.userId === session?.user.id && session?.user.id !== undefined;

  const owner = useResolvedPath('..').pathname;
  const listLevel = {
    label: t('navigation.purchaseRequests'),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, PURCHASE_REQUESTS_LIST_KEYS),
    },
  };
  usePageBreadcrumb([
    listLevel,
    { label: request?.docNo ?? t('purchaseRequests.detailTitle') },
  ]);

  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<'void' | 'withdraw' | undefined>();
  const [actionConfirm, setActionConfirm] = useState<'submit' | 'convert' | undefined>();
  const [actionError, setActionError] = useState<string>();
  const [filesBusy, setFilesBusy] = useState(false);
  const [fileError, setFileError] = useState<string>();

  const act = async (
    kind: 'submit' | 'void' | 'convert' | 'withdraw',
    reason?: string,
  ): Promise<void> => {
    if (!request) return;
    setBusy(true);
    setActionError(undefined);
    try {
      if (kind === 'convert') {
        const result = await client.createOrder(request.id);
        toaster.show({
          type: 'success',
          title: t('purchaseRequests.toasts.converted', {
            name: request.docNo,
          }),
        });
        await navigate(`/purchase-orders/${result.purchaseOrderId}`);
        return;
      }
      if (kind === 'void') await client.void(request.id, reason ?? '');
      else if (kind === 'withdraw') await client.withdraw(request.id, reason ?? '');
      else await client[kind](request.id);
      toaster.show({
        type: 'success',
        title: t(
          kind === 'void'
            ? 'purchaseRequests.toasts.voided'
            : kind === 'withdraw'
              ? 'purchaseRequests.toasts.withdrawn'
              : 'purchaseRequests.toasts.submitted',
          { name: request.docNo },
        ),
      });
      setConfirming(undefined);
    } catch (next) {
      const text = errorText(next, t);
      if (kind === 'void' || kind === 'withdraw') setActionError(text);
      else toaster.show({ type: 'error', title: text });
    } finally {
      setBusy(false);
      // 动作之后这一张单可能已经不是加载时的状态：重新读一次。
      record.reload();
    }
  };

  const changeFiles = async (ids: readonly string[]): Promise<void> => {
    if (!request || !editable || !update.can) return;
    setFilesBusy(true);
    setFileError(undefined);
    try {
      await client.update(request.id, { fileIds: [...ids] });
      record.reload();
    } catch (next) {
      setFileError(errorText(next, t));
    } finally {
      setFilesBusy(false);
    }
  };

  let status: ReactNode;
  if (!view.isPending && !view.can)
    status = (
      <DocumentStatusBar tone='destructive'>
        {t('erp.errors.denied')}
      </DocumentStatusBar>
    );
  else if (!request)
    status = (
      <DocumentStatusBar tone='destructive'>
        {record.error !== undefined ? (
          errorText(record.error, t)
        ) : (
          <p role='status'>{t('status.loading')}</p>
        )}
      </DocumentStatusBar>
    );
  else
    status = (
      <DocumentStatusBar
        tone={request.status === 'rejected' ? 'destructive' : 'neutral'}
      >
        {t(`purchaseRequests.statusBar.${request.status}`)}
      </DocumentStatusBar>
    );

  const base = `/purchase-requests/${encodeURIComponent(request?.id ?? id)}`;

  return (
    <>
      <DocumentPage
        title={request?.docNo ?? t('purchaseRequests.detailTitle')}
        badge={
          request ? <RequestStatusBadge status={request.status} /> : undefined
        }
        correction={
          request
            ? { docType: 'purchaseRequests', docId: request.id, editable }
            : undefined
        }
        status={status}
        actions={
          request ? (
            <>
              {editable && update.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={{ pathname: `${base}/edit`, search: location.search }}
                    />
                  }
                >
                  {t('purchaseRequests.actions.edit')}
                </Button>
              ) : null}
              {editable && voiding.can ? (
                <Button
                  variant='outline'
                  disabled={busy}
                  onClick={() => setConfirming('void')}
                >
                  <ActionGlyph action='void' />
                  {t('purchaseRequests.actions.void')}
                </Button>
              ) : null}
              {request.status === 'approving' && submit.can && isApplicant ? (
                <Button
                  variant='outline'
                  disabled={busy}
                  onClick={() => setConfirming('withdraw')}
                >
                  <ActionGlyph action='cancel' />
                  {t('purchaseRequests.actions.withdraw')}
                </Button>
              ) : null}
              {editable && submit.can ? (
                <PendingButton
                  busy={busy}
                  action='submit'
                  onClick={() => setActionConfirm('submit')}
                >
                  {t('purchaseRequests.actions.submit')}
                </PendingButton>
              ) : null}
              {request.status === 'approved' && convert.can ? (
                <Button disabled={busy} onClick={() => setActionConfirm('convert')}>
                  {t('purchaseRequests.actions.convert')}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {request ? (
          <>
            <DocumentSection title={t('purchaseRequests.form.header')}>
              <PurchaseRequestHeaderFields request={request} />
            </DocumentSection>
            <DocumentSection title={t('purchaseRequests.fields.lines')}>
              <PurchaseRequestLines request={request} />
            </DocumentSection>
            <DocumentSection title={t('erp.docFiles.title')}>
              <DocFilesPanel
                files={request.files}
                ids={request.files.map((file) => file.id)}
                disabled={filesBusy || !editable || !update.can}
                onChange={(ids) => void changeFiles(ids)}
              />
              {fileError ? (
                <p role='alert' className='text-sm text-destructive'>
                  {fileError}
                </p>
              ) : null}
            </DocumentSection>
            {/*
              R-079 / SIMU-F10：转出采购订单后，这一侧也能看到「转为采购订单 …」一行。
              读取端点与授权沿用服务端现成的 operation-logs/doc；没读权限时组件只给一句说明。
            */}
            <DocumentSection title={t('operationLog.tab')}>
              <OperationLogPanel
                key={`${request.status}:${request.updatedAt}`}
                docType='purchaseRequests'
                docId={request.id}
              />
            </DocumentSection>
          </>
        ) : null}
      </DocumentPage>
      <ConfirmDialog
        open={actionConfirm !== undefined}
        title={
          actionConfirm === undefined
            ? ''
            : t(
                `purchaseRequests.${actionConfirm === 'submit' ? 'submitConfirm' : 'convertConfirm'}.title`,
                { name: request?.docNo ?? '' },
              )
        }
        description={
          actionConfirm === undefined
            ? ''
            : t(
                `purchaseRequests.${actionConfirm === 'submit' ? 'submitConfirm' : 'convertConfirm'}.description`,
              )
        }
        confirmLabel={
          actionConfirm === undefined
            ? ''
            : t(`purchaseRequests.actions.${actionConfirm}`)
        }
        busy={busy}
        onCancel={() => setActionConfirm(undefined)}
        onConfirm={() => {
          const kind = actionConfirm;
          setActionConfirm(undefined);
          if (kind !== undefined) void act(kind);
        }}
      />
      <VoidReasonDialog
        open={confirming !== undefined}
        reasonKind={confirming}
        summary={request?.docNo ?? ''}
        error={
          actionError ? <span role='alert'>{actionError}</span> : undefined
        }
        busy={busy}
        onCancel={() => setConfirming(undefined)}
        onConfirm={(reason) => void act(confirming ?? 'void', reason)}
      />
      <Outlet />
    </>
  );
}
