import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useMemo } from 'react';

import { useListData } from '#hooks/use-list-data';

import {
  DOCUMENT_CORRECTION_RESOURCE,
  type CorrectionPage,
} from './correction-shared.js';

/** 单据详情的「更」与「更正记录」共用一次按单取数：只取已通过的申请。 */
export function useApprovedCorrections(docType?: string, docId?: string) {
  // 先授权后读：无权的人连按单列表都不发，页面也不会多出一块说明。
  const view = useCan({
    resource: DOCUMENT_CORRECTION_RESOURCE,
    action: 'view',
  });
  const review = useCan({
    resource: DOCUMENT_CORRECTION_RESOURCE,
    action: 'review',
  });
  const active = Boolean(docType && docId) && (view.can || review.can);
  const path = useMemo(() => {
    if (!docType || !docId) return '';
    const query = new URLSearchParams({
      docType,
      docId,
      status: 'approved',
      page: '1',
      pageSize: '100',
    });
    return `document-corrections?${query.toString()}`;
  }, [docType, docId]);
  const list = useListData<CorrectionPage>(path, {
    keepPreviousData: true,
    active,
  });
  // 端点按 status=approved 过滤；UI 再守一次，非通过的申请绝不画成「更」。
  const items = (list.data?.items ?? []).filter(
    (item) => item.status === 'approved',
  );
  return { list, items, path };
}
