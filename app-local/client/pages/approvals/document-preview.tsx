import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { type ReactElement, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';

import { DocumentSection } from '#components/erp/document';
import type { DocFile } from '#components/erp/doc-files';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { errorText, type Translate } from '#components/erp/messages';
import { useListData } from '#hooks/use-list-data';
import { RouteDrawer } from '#components/route-drawer';
import { Button } from '#components/ui/button';

import { useFinanceRequest } from '../finance-requests/record.js';
import { FINANCE_REQUESTS_RESOURCE } from '../finance-requests/page-id.js';
import { FinanceRequestHeaderFields } from '../finance-requests/request-view.js';
import { usePurchaseRequest } from '../purchase-requests/record.js';
import { PURCHASE_REQUESTS_RESOURCE } from '../purchase-requests/page-id.js';
import {
  PurchaseRequestHeaderFields,
  PurchaseRequestLines,
} from '../purchase-requests/request-view.js';

import type { ApprovalDetail } from './client.js';
import { SnapshotContent } from './document-tabs.js';

/**
 * 审批详情的「打开单据」预览抽屉（子路由浮层，URL 直达 /approvals/:id/preview）。
 * 审批打开单据是为了查验数据：抽屉里是当前单据的只读渲染（表头 + 明细），审批页
 * 盖在下面不丢上下文；要深入看再点页脚右侧的「前往单据」跳到单据详情页。
 *
 * 只读渲染复用各单据详情页剥出的共享视图（request-view），不另写一套；没有登记
 * 业务页签的单据回落通用键值快照。没有单据读权限的审批人按 SIMU-F17 的口径留在
 * 审批侧：抽屉里给一行无权访问，仍可点「前往单据」按单据页自己的授权看结果。
 */
const DOCUMENT_PATHS: Readonly<Record<string, (key: string) => string>> = {
  financeRequestDocs: (key) => `/finance-requests/${encodeURIComponent(key)}`,
  purchaseRequests: (key) => `/purchase-requests/${encodeURIComponent(key)}`,
};

/**
 * 只读附件节。AttachmentPanel 在没有附件且不给 onUpload 时返回 null，
 * 只剩一个空标题 —— 预览是查验用的，这里改成一行「无附件」说明。
 */
function AttachmentSection({
  files,
  t,
}: {
  readonly files: readonly DocFile[];
  readonly t: Translate;
}): ReactElement {
  return (
    <DocumentSection title={t('erp.docFiles.title')}>
      {files.length === 0 ? (
        <p className='text-sm text-muted-foreground'>{t('erp.docFiles.empty')}</p>
      ) : (
        <DocFilesPanel
          files={files}
          ids={files.map((file) => file.id)}
          disabled
          onChange={() => {}}
        />
      )}
    </DocumentSection>
  );
}

function statusLine(error: unknown, loading: string, t: Translate): ReactNode {
  if (error !== undefined) {
    return (
      <p role='alert' className='text-sm'>
        {errorText(error, t)}
      </p>
    );
  }
  return (
    <p role='status' className='text-sm text-muted-foreground'>
      {t(loading)}
    </p>
  );
}

export default function ApprovalDocumentPreviewPage(): ReactElement {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const approval = useListData<{ data: ApprovalDetail }>(
    `approvals/${encodeURIComponent(id)}`,
    { active: true },
  );
  const detail = approval.data?.data;
  const collectionName = detail?.collectionName ?? '';
  const docKey = detail?.dataKey ?? '';
  const financeView = useCan({
    resource: FINANCE_REQUESTS_RESOURCE,
    action: 'view',
  });
  const purchaseView = useCan({
    resource: PURCHASE_REQUESTS_RESOURCE,
    action: 'view',
  });
  const financeRecord = useFinanceRequest(
    collectionName === 'financeRequestDocs' ? docKey : '',
    collectionName === 'financeRequestDocs' && financeView.can && docKey !== '',
  );
  const purchaseRecord = usePurchaseRequest(
    collectionName === 'purchaseRequests' ? docKey : '',
    collectionName === 'purchaseRequests' && purchaseView.can && docKey !== '',
  );
  // 原单范围外与不存在都是 404：不把「不在查看范围」说成「不存在」，也不给打不开的入口。
  const originalOutOfScope =
    (detail?.collectionName === 'financeRequestDocs' &&
      financeView.can &&
      financeRecord.notFound) ||
    (detail?.collectionName === 'purchaseRequests' &&
      purchaseView.can &&
      purchaseRecord.notFound);

  let body: ReactNode;
  if (detail === undefined) {
    body = statusLine(approval.error, 'status.loading', t);
  } else if (
    detail.collectionName === 'financeRequestDocs' &&
    financeView.can
  ) {
    body = financeRecord.data ? (
      <>
        <DocumentSection title={t('financeRequestDocs.form.header')}>
          <FinanceRequestHeaderFields
            request={financeRecord.data}
            withRecordLinks={false}
          />
        </DocumentSection>
        <AttachmentSection files={financeRecord.data.files} t={t} />
      </>
    ) : financeRecord.notFound ? (
      <p role='alert' className='text-sm'>
        {t('approvals.preview.documentOutOfScope')}
      </p>
    ) : (
      statusLine(financeRecord.error, 'status.loading', t)
    );
  } else if (detail.collectionName === 'purchaseRequests' && purchaseView.can) {
    body = purchaseRecord.data ? (
      <>
        <DocumentSection title={t('purchaseRequests.form.header')}>
          <PurchaseRequestHeaderFields
            request={purchaseRecord.data}
            withRecordLinks={false}
          />
        </DocumentSection>
        <DocumentSection title={t('purchaseRequests.fields.lines')}>
          <PurchaseRequestLines request={purchaseRecord.data} />
        </DocumentSection>
        <AttachmentSection files={purchaseRecord.data.files} t={t} />
      </>
    ) : purchaseRecord.notFound ? (
      <p role='alert' className='text-sm'>
        {t('approvals.preview.documentOutOfScope')}
      </p>
    ) : (
      statusLine(purchaseRecord.error, 'status.loading', t)
    );
  } else if (
    detail.collectionName === 'financeRequestDocs' ||
    detail.collectionName === 'purchaseRequests'
  ) {
    // 没有单据读权限：按窄授权的原则不回退成快照以外的内容，只说明无权访问。
    body = (
      <p role='status' className='text-sm text-muted-foreground'>
        {t('erp.errors.denied')}
      </p>
    );
  } else {
    body = <SnapshotContent detail={detail} />;
  }

  const documentPath =
    detail === undefined || originalOutOfScope
      ? null
      : (DOCUMENT_PATHS[detail.collectionName]?.(detail.dataKey) ?? null);
  const title =
    financeRecord.data?.docNo ??
    purchaseRecord.data?.docNo ??
    t('approvals.preview.title');

  return (
    // 请购单的明细是宽表：抽屉取规则 23 的宽表宽度。
    <RouteDrawer
      title={title}
      className='sm:max-w-2xl'
      footer={
        documentPath === null ? undefined : (
          <Button
            variant='outline'
            size='sm'
            nativeButton={false}
            render={<Link to={documentPath} />}
          >
            {t('approvals.preview.goToDocument')}
          </Button>
        )
      }
    >
      <div className='flex flex-col gap-4'>{body}</div>
    </RouteDrawer>
  );
}
