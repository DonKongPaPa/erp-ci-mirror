import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';
import { useParams } from 'react-router';

import { Button } from '#components/ui/button';
import { formatAmount, formatNumber } from '../orders/model.js';
import {
  CUSTOMER_PRINT_KINDS,
  companyDisplayLines,
  customerPrintPath,
  hasCompanyInfo,
  type CustomerPrintData,
  type CustomerPrintKind,
} from './customer-model.js';
import './print.css';
import './customer-print.css';

/**
 * R-132：给客户看的报价单 / 销售订单打印视图（A4 纵向，浏览器打印或另存为 PDF）。
 * 进入时按对应 `docPrint*.print` 动作自检，没有就显示 403 且不发取数请求。
 * 手机上给一句「用浏览器的打印或分享另存为 PDF」。
 */
type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly data: CustomerPrintData }
  | { readonly kind: 'failed' };

/** 手机视口；matchMedia 不可用时按桌面处理。 */
function useMobileViewport(): boolean {
  const [mobile, setMobile] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 767px)').matches,
  );
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    )
      return;
    const query = window.matchMedia('(max-width: 767px)');
    const onChange = (): void => setMobile(query.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);
  return mobile;
}

const DASH = '—';
const money = (value: number | null | undefined, locale: string): string =>
  value === null || value === undefined ? DASH : formatAmount(value, locale);

export function CustomerPrintView({
  kind,
}: {
  readonly kind: CustomerPrintKind;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const params = useParams();
  const mobile = useMobileViewport();
  const config = CUSTOMER_PRINT_KINDS[kind];
  const id = params[config.param] ?? '';
  const print = useCan({
    resource: { type: 'composite', id: config.resource },
    action: 'print',
  });
  const path = customerPrintPath(kind, id);
  const [state, setState] = useState<{
    readonly path: string;
    readonly value: State;
  }>({
    path: '',
    value: { kind: 'loading' },
  });
  const [marking, setMarking] = useState(false);

  useEffect(() => {
    if (id === '' || print.isPending || !print.can) return;
    const controller = new AbortController();
    void api
      .request<CustomerPrintData>({ path, signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted)
          setState({ path, value: { kind: 'ready', data } });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setState({ path, value: { kind: 'failed' } });
      });
    return () => controller.abort();
  }, [api, path, id, print.isPending, print.can]);
  const viewState: State =
    state.path === path ? state.value : { kind: 'loading' };

  const markAndPrint = async (): Promise<void> => {
    setMarking(true);
    try {
      await api.request<unknown>({
        path: `${path}/print-mark`,
        method: 'POST',
      });
      window.print?.();
    } catch {
      // 痕迹没记上就不调打印面板：与既有打印视图同一口径，不假装打印过。
    } finally {
      setMarking(false);
    }
  };

  if (!print.isPending && !print.can) {
    return (
      <section
        className='doc-print-page'
        role='alert'
        data-testid='doc-print-denied'
      >
        <h1>{t('docPrint.deniedTitle')}</h1>
        <p>{t('docPrint.deniedDescription')}</p>
      </section>
    );
  }
  if (print.isPending || viewState.kind === 'loading') {
    return <section className='doc-print-page'>{t('status.loading')}</section>;
  }
  if (viewState.kind === 'failed') {
    return (
      <section
        className='doc-print-page'
        role='alert'
        data-testid='customer-print-failed'
      >
        {t('docPrint.loadFailed')}
      </section>
    );
  }

  const data = viewState.data;
  const title = t(
    kind === 'quotation'
      ? 'docPrint.title.quotation'
      : 'docPrint.title.salesOrder',
  );
  const companyRows = companyDisplayLines(data.company);
  const showCompanyHeader = hasCompanyInfo(data.company);
  const metaRows: readonly [string, string][] = [
    [t('docPrint.columns.docNo'), data.docNo],
    [t('docPrint.customer.date'), data.docDate],
    ...(data.docType === 'quotation'
      ? [
          [t('docPrint.customer.validUntil'), data.validUntil ?? DASH] as [
            string,
            string,
          ],
        ]
      : []),
    [t('docPrint.customer.customer'), data.customerName || DASH],
    ...(data.contactName
      ? [
          [t('docPrint.customer.contactName'), data.contactName] as [
            string,
            string,
          ],
        ]
      : []),
    ...(data.contactPhone
      ? [
          [t('docPrint.customer.contactPhone'), data.contactPhone] as [
            string,
            string,
          ],
        ]
      : []),
    ...(data.deliveryAddress
      ? [
          [t('docPrint.customer.deliveryAddress'), data.deliveryAddress] as [
            string,
            string,
          ],
        ]
      : []),
  ];

  return (
    <div
      className='doc-print-page customer-print-page'
      data-testid='customer-print-page'
    >
      <div
        data-print-hide
        className='doc-print-actions flex flex-wrap items-center gap-2'
      >
        <Button disabled={marking} onClick={() => void markAndPrint()}>
          {t('docPrint.print')}
        </Button>
        {mobile ? (
          <span
            data-testid='customer-print-mobile-hint'
            className='text-sm text-muted-foreground'
          >
            {t('docPrint.customer.mobileHint')}
          </span>
        ) : null}
      </div>
      <section
        className='doc-print-copy customer-print-sheet'
        data-testid='customer-print-sheet'
      >
        {data.voided ? (
          <div
            className='customer-print-watermark'
            data-testid='customer-print-watermark'
          >
            {t('docPrint.customer.watermark')}
          </div>
        ) : null}
        <header
          className='customer-print-header'
          data-testid='customer-print-header'
        >
          {showCompanyHeader ? (
            <div
              className='customer-print-company'
              data-testid='customer-print-company'
            >
              {data.company.name ? (
                <div className='customer-print-company-name'>
                  {data.company.name}
                </div>
              ) : null}
              {data.company.address ? (
                <div>
                  {t('companyInfo.address')}：{data.company.address}
                </div>
              ) : null}
              {data.company.phone ? (
                <div>
                  {t('companyInfo.phone')}：{data.company.phone}
                </div>
              ) : null}
            </div>
          ) : null}
          <h1 className='doc-print-title' data-testid='customer-print-title'>
            {title}
          </h1>
        </header>

        <dl className='customer-print-meta' data-testid='customer-print-meta'>
          {metaRows.map(([label, value]) => (
            <div key={label} className='customer-print-meta-row'>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>

        <table
          className='customer-print-table'
          data-testid='customer-print-lines'
        >
          <thead>
            <tr>
              <th scope='col'>{t('docPrint.columns.seq')}</th>
              <th scope='col'>{t('docPrint.columns.itemName')}</th>
              <th scope='col'>{t('docPrint.columns.spec')}</th>
              <th scope='col'>{t('docPrint.columns.unit')}</th>
              <th scope='col'>{t('docPrint.columns.qty')}</th>
              <th scope='col'>{t('docPrint.columns.price')}</th>
              <th scope='col'>{t('docPrint.columns.deliveryDate')}</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((line) => (
              <tr key={line.seq}>
                <td>{line.seq}</td>
                <td className='customer-print-wrap'>{line.itemName}</td>
                <td className='customer-print-wrap'>{line.spec ?? ''}</td>
                <td>{line.unit}</td>
                <td className='customer-print-number'>
                  {formatNumber(line.qty, locale)}
                </td>
                <td className='customer-print-number'>
                  {line.price === null
                    ? DASH
                    : formatAmount(line.price, locale)}
                </td>
                <td>{line.deliveryDate ?? DASH}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div
          className='customer-print-totals'
          data-testid='customer-print-totals'
        >
          <div>
            <span>{t('docPrint.customer.taxIncludedTotal')}</span>
            <span className='customer-print-number'>
              {money(data.totals.taxIncludedTotal, locale)}
            </span>
          </div>
          <div>
            <span>{t('docPrint.customer.taxExcludedTotal')}</span>
            <span className='customer-print-number'>
              {money(data.totals.taxExcludedTotal, locale)}
            </span>
          </div>
          <div>
            <span>{t('docPrint.customer.taxTotal')}</span>
            <span className='customer-print-number'>
              {money(data.totals.taxTotal, locale)}
            </span>
          </div>
          {data.docType === 'quotation' ? (
            <>
              <div>
                <span>{t('docPrint.customer.discountAmount')}</span>
                <span className='customer-print-number'>
                  {money(data.totals.discountAmount, locale)}
                </span>
              </div>
              <div>
                <span>{t('docPrint.customer.payableTotal')}</span>
                <span className='customer-print-number'>
                  {money(data.totals.payableTotal, locale)}
                </span>
              </div>
            </>
          ) : null}
        </div>

        {data.remark ? (
          <p className='customer-print-remark'>
            {t('docPrint.customer.remark')}：{data.remark}
          </p>
        ) : null}

        <footer
          className='customer-print-signoff'
          data-testid='customer-print-signoff'
        >
          {companyRows.map(({ labelKey, value }) => (
            <p key={labelKey}>
              {t(labelKey)}：{value}
            </p>
          ))}
          <p>
            {t('docPrint.customer.handler')}：{data.handlerName || DASH}
          </p>
        </footer>
      </section>
    </div>
  );
}
