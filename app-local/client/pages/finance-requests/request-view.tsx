import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router';

import { DocumentHeaderFields } from '#components/erp/document';
import type { DetailField } from '#components/erp/detail';
import type { Translate } from '#components/erp/messages';

import { formatAmount } from '../orders/model.js';
import type { FinanceRequest } from './client.js';

function money(value: number, locale: string, t: Translate): ReactNode {
  return (
    <span className='tabular-nums'>
      {t('financeRequestDocs.money', { amount: formatAmount(value, locale) })}
    </span>
  );
}

/**
 * 请款 / 报销单的表头只读字段，一处维护：单据详情页与审批的「打开单据」预览抽屉
 * 共用同一份字段清单，不各写一套。`withRecordLinks` 为 false（预览抽屉里）时
 * 不带「打开审批 / 打开支出记录」两行链接 —— 预览要留在审批页的上下文里，
 * 不把人从当前审批引走。
 */
export function FinanceRequestHeaderFields({
  request,
  withRecordLinks = true,
}: {
  readonly request: FinanceRequest;
  readonly withRecordLinks?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const fields: (DetailField | false)[] = [
    {
      label: t('financeRequestDocs.fields.docType'),
      value: t(`financeRequestDocs.docTypes.${request.docType}`),
    },
    {
      label: t('financeRequestDocs.fields.requestDate'),
      value: request.requestDate,
    },
    {
      label: t('financeRequestDocs.fields.expenseType'),
      value: request.expenseTypeLabel ?? request.expenseTypeCode,
    },
    {
      label: t('financeRequestDocs.fields.amount'),
      value: money(request.amount, locale, t),
    },
    {
      label: t('financeRequestDocs.fields.handler'),
      value: request.handler.name,
    },
    {
      label: t('financeRequestDocs.fields.project'),
      value: request.projectLabel ?? request.projectCode,
    },
    {
      label: t('financeRequestDocs.fields.reason'),
      value: request.reason,
      wide: true,
    },
    withRecordLinks && request.approvalId
      ? {
          label: t('financeRequestDocs.fields.approval'),
          value: (
            <Link
              to={`/approvals/${request.approvalId}?from=financeRequests&fromId=${encodeURIComponent(request.id)}`}
            >
              {t('financeRequestDocs.actions.openApproval')}
            </Link>
          ),
        }
      : false,
    withRecordLinks && request.expenseRecordId
      ? {
          label: t('financeRequestDocs.fields.convertedRecord'),
          value: (
            <Link to={`/expenses/${request.expenseRecordId}`}>
              {t('financeRequestDocs.actions.openRecord')}
            </Link>
          ),
        }
      : false,
  ];
  return <DocumentHeaderFields fields={fields} />;
}
