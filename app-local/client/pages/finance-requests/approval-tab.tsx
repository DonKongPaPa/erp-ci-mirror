/* eslint-disable react-refresh/only-export-components -- 这个文件给审批注册表提供一个渲染函数，只读视图的组件与它放在一起 */
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { type ReactElement } from 'react';
import { Link, useLocation } from 'react-router';

import { DetailFields } from '#components/erp/detail';
import { Button } from '#components/ui/button';

import { formatAmount } from '../orders/model.js';
import type { ApprovalDetail } from '../approvals/client.js';

/**
 * 审批快照里的窄列：服务端只给这些键，页面不推断人员电话、邮箱，也不回附件存储键。
 */
interface RequestSnapshot {
  readonly docNo?: unknown;
  readonly docType?: unknown;
  readonly requestDate?: unknown;
  readonly expenseTypeLabel?: unknown;
  readonly expenseTypeCode?: unknown;
  readonly amount?: unknown;
  readonly reason?: unknown;
  readonly handler?: unknown;
  readonly projectLabel?: unknown;
  readonly projectCode?: unknown;
  readonly files?: unknown;
}

const text = (value: unknown): string =>
  value === null || value === undefined || value === ''
    ? ''
    : typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : '';

const num = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;

/** 审批详情里的请款 / 报销页签：表头的只读视图，加一条打开原单的链接。 */
export function renderFinanceRequestApprovalTab(
  detail: ApprovalDetail,
): ReactElement {
  return <FinanceRequestApprovalContent detail={detail} />;
}

function FinanceRequestApprovalContent({
  detail,
}: {
  readonly detail: ApprovalDetail;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const round =
    detail.rounds.find((item) => item.round === detail.currentRound) ??
    detail.rounds.at(-1);
  const snap = (round?.snapshot ?? {}) as RequestSnapshot;
  const handler = snap.handler as { name?: unknown } | undefined;
  const docType =
    typeof snap.docType === 'string'
      ? t(`financeRequestDocs.docTypes.${snap.docType}`)
      : '';
  const files = Array.isArray(snap.files) ? snap.files.length : 0;
  const amount = num(snap.amount);

  return (
    <div
      data-testid='approval-finance-request'
      className='flex flex-col gap-4 text-sm'
    >
      <DetailFields
        layout='stack'
        fields={[
          {
            label: t('financeRequestDocs.fields.docNo'),
            value: text(snap.docNo),
          },
          { label: t('financeRequestDocs.fields.docType'), value: docType },
          {
            label: t('financeRequestDocs.fields.requestDate'),
            value: text(snap.requestDate),
          },
          {
            label: t('financeRequestDocs.fields.expenseType'),
            value: text(snap.expenseTypeLabel) || text(snap.expenseTypeCode),
          },
          {
            label: t('financeRequestDocs.fields.amount'),
            value: amount === null ? '' : formatAmount(amount, locale),
          },
          {
            label: t('financeRequestDocs.fields.handler'),
            value: text(handler?.name),
          },
          {
            label: t('financeRequestDocs.fields.project'),
            value: text(snap.projectLabel) || text(snap.projectCode),
          },
          {
            label: t('financeRequestDocs.fields.reason'),
            value: text(snap.reason),
          },
          { label: t('erp.docFiles.files'), value: String(files) },
        ]}
      />
      {/* 操作在卡片右下角；打开的是预览抽屉（子路由浮层），不再整页跳走。 */}
      <div className='flex justify-end'>
        <Button
          variant='outline'
          size='sm'
          nativeButton={false}
          render={<Link to={`preview${location.search}`} />}
        >
          {t('financeRequestDocs.actions.openRequest')}
        </Button>
      </div>
    </div>
  );
}
