import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useCallback, useMemo } from 'react';

import { useListData } from '#hooks/use-list-data';

import {
  DOCUMENT_CORRECTION_RESOURCE,
  correctionApplicant,
  type CorrectionPage,
} from './correction-shared.js';

/** 单据详情的「更」与「更正记录」共用按单取数：已通过的全量 + 当前用户自己的在途申请。 */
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
  const { session } = useAuthentication();
  const currentUserId =
    session?.user?.id === undefined ? undefined : String(session.user.id);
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
  const pendingPath = useMemo(() => {
    if (!docType || !docId) return '';
    const query = new URLSearchParams({
      docType,
      docId,
      status: 'requested',
      page: '1',
      pageSize: '100',
    });
    return `document-corrections?${query.toString()}`;
  }, [docType, docId]);
  const list = useListData<CorrectionPage>(path, {
    keepPreviousData: true,
    active,
  });
  const pending = useListData<CorrectionPage>(pendingPath, {
    keepPreviousData: true,
    active,
  });
  // 端点按 status=approved 过滤；UI 再守一次，非通过的申请绝不画成「更」。
  const items = (list.data?.items ?? []).filter(
    (item) => item.status === 'approved',
  );
  const inFlight = (pending.data?.items ?? []).filter(
    (item) =>
      item.status === 'requested' &&
      currentUserId !== undefined &&
      correctionApplicant(item).userId === currentUserId,
  );
  const listReload = list.reload;
  const pendingReload = pending.reload;
  const reload = useCallback(() => {
    listReload();
    pendingReload();
  }, [listReload, pendingReload]);
  return { list, pending, items, inFlight, path, reload };
}
