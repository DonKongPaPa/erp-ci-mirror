import { copyText, useApiClient, useToaster } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement } from 'react';
import { Link } from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
import { Button } from '#components/ui/button';
import {
  customerPrintPath,
  customerPrintRoute,
  formatCustomerPrintText,
  type CustomerPrintData,
  type CustomerPrintKind,
} from './customer-model.js';

/**
 * R-132：报价单 / 销售订单详情的动作区入口：打印视图与「复制单据文字」。
 * 显隐由调用方按对应 `docPrint*.print` 动作判断；复制走同一个打印数据端点，
 * 粘出来的纯文本不带导航、库存与内部状态码，成功有提示。
 */
export function CustomerDocActions({
  kind,
  id,
}: {
  readonly kind: CustomerPrintKind;
  readonly id: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const [busy, setBusy] = useState(false);

  const copyDocumentText = async (): Promise<void> => {
    setBusy(true);
    try {
      const data = await api.request<CustomerPrintData>({
        path: customerPrintPath(kind, id),
      });
      const ok = await copyText(formatCustomerPrintText(data, t, locale));
      if (!ok) throw new Error('clipboard unavailable');
      toaster.show({ type: 'success', title: t('docPrint.customer.copied') });
    } catch {
      toaster.show({ type: 'error', title: t('docPrint.customer.copyFailed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant='outline'
        nativeButton={false}
        render={<Link to={customerPrintRoute(kind, id)} />}
      >
        <ActionGlyph action='print' />
        {t('docPrint.print')}
      </Button>
      <Button
        variant='outline'
        disabled={busy}
        onClick={() => void copyDocumentText()}
      >
        <ActionGlyph action='copy' />
        {t('docPrint.customer.copy')}
      </Button>
    </>
  );
}
