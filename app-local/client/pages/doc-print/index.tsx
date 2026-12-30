import { useApiClient } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';
import { useParams } from 'react-router';

import { Button } from '#components/ui/button';
import { formatAmount } from '../orders/model.js';
import { DOC_PRINT_PATHS, type DocPrintPath } from './model.js';
import { rememberPrintTrace } from './trace.js';
import './print.css';

/**
 * R-076：浏览器打印视图。路径本身不登记页面授权；进入时按 docType 检查对应的
 * `print` 动作，没有就显示 403（且不发任何取数请求）。审批四键恒空，第一版不渲染。
 */
interface PrintLine {
  seq: number;
  itemCode: string;
  itemName: string;
  spec: string | null;
  unit: string;
  qty: number;
  batchNo: string;
  productionDate: string | null;
  expiryDate: string | null;
  note: string | null;
}
interface PrintData {
  docType: 'internal_use' | 'sales_issue' | 'purchase_receipt';
  docNo: string;
  docDate: string | null;
  header: {
    warehouseName: string;
    partnerName: string;
    contactName: string;
    deliveryAddress: string;
    customerOrderNo: string;
    projectName: string;
    handlerName: string;
    takerDepartmentName: string;
    takerName: string;
    remark: string;
  };
  lines: PrintLine[];
  /**
   * 金额只随 `printPrice` 回来；没有这个动作时这些键不出现，三联上画「—」。
   */
  totals: {
    totalQty: number | null;
    payableTotal?: number | null;
    taxIncludedTotal?: number | null;
    taxExcludedTotal?: number | null;
    taxTotal?: number | null;
    discountAmount?: number | null;
  };
  amountInWords?: string;
  printCount: number;
  /** R-132：销售出库单落款用；内部领用与采购入库没有这个键。 */
  company?: {
    readonly name: string;
    readonly address: string;
    readonly phone: string;
    readonly bankName: string;
    readonly accountNo: string;
  };
  preparedBy: { id: string; name: string };
}

/** RS-MFG-012：工单打印版式；没有三联、金额与打印痕迹。 */
interface WorkOrderPrintOperation {
  seq: number;
  code: string;
  name: string;
  workCenterName: string;
  planQty: number;
  goodQty: number;
  badQty: number;
  status: string;
}
interface WorkOrderPrintData {
  docType: 'work_order';
  docNo: string;
  name: string | null;
  status: string;
  product: { code: string; name: string; spec: string | null; unitCode: string };
  planQty: number;
  demandDate: string | null;
  priority: string | null;
  ownerName: string;
  salesOrderNo: string;
  lockedBom: { docNo: string; version: string };
  remark: string;
  operations: WorkOrderPrintOperation[];
  printedAt: string;
}
type PrintPayload = PrintData | WorkOrderPrintData;

/** 没有金额可印时用破折号，不让三联上出现空行或 `null`。 */
const DASH = '—';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly data: PrintPayload }
  | { readonly kind: 'failed' };

export default function DocPrintViewPage(): ReactElement {
  const { docType = '', docNo = '' } = useParams();
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const { session } = useAuthentication();
  const config = DOC_PRINT_PATHS[docType as DocPrintPath];
  const print = useCan(
    config === undefined
      ? undefined
      : { resource: { type: 'composite', id: config.resource }, action: config.action },
  );
  const [state, setState] = useState<{ readonly path: string; readonly value: State }>({
    path: '',
    value: { kind: 'loading' },
  });
  const [marking, setMarking] = useState(false);

  const path = `doc-print/${encodeURIComponent(docType)}/${encodeURIComponent(docNo)}`;
  useEffect(() => {
    if (config === undefined || print.isPending || !print.can) return;
    const controller = new AbortController();
    void api
      .request<PrintPayload>({ path, signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted)
          setState({ path, value: { kind: 'ready', data } });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setState({ path, value: { kind: 'failed' } });
      });
    return () => controller.abort();
  }, [api, path, config, print.isPending, print.can]);
  const viewState: State = state.path === path ? state.value : { kind: 'loading' };

  /** 痕迹记在「点打印」这一次；回执先写进本地状态，计数当场加一，再打开打印对话框。 */
  const markAndPrint = async (): Promise<void> => {
    // RS-MFG-012：工单没有打印痕迹列，也不调 print-mark；只触发浏览器打印。
    if (docType === 'work-order') {
      window.print?.();
      return;
    }
    setMarking(true);
    try {
      const marked = await api.request<{
        readonly printCount: number;
        readonly lastPrintedAt: string;
        readonly lastPrintedBy: string;
      }>({
        path: `${path}/print-mark`,
        method: 'POST',
      });
      if (viewState.kind === 'ready' && viewState.data.docType !== 'work_order') {
        setState({
          path,
          value: {
            kind: 'ready',
            data: { ...viewState.data, printCount: marked.printCount },
          },
        });
      }
      rememberPrintTrace(viewState.kind === 'ready' ? viewState.data.docNo : docNo, {
        printCount: marked.printCount,
        lastPrintedAt: marked.lastPrintedAt,
        lastPrintedBy: marked.lastPrintedBy,
        lastPrintedByName: session?.user.name ?? '',
      });
      window.print?.();
    } finally {
      setMarking(false);
    }
  };

  if (config === undefined || (!print.isPending && !print.can)) {
    return (
      <section className='doc-print-page' role='alert' data-testid='doc-print-denied'>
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
      <section className='doc-print-page' role='alert'>
        {t('docPrint.loadFailed')}
      </section>
    );
  }

  const data = viewState.data;
  // RS-MFG-012：工单是单页版式，不画三联、金额与打印次数。
  if (data.docType === 'work_order') {
    const headerRows: [string, string][] = [
      [t('docPrint.columns.docNo'), data.docNo],
      [t('docPrint.workOrder.product'), `${data.product.code} ${data.product.name}`.trim()],
      [t('docPrint.workOrder.planQty'), String(data.planQty)],
      [t('docPrint.workOrder.demandDate'), data.demandDate ?? ''],
      [t('docPrint.workOrder.status'), t(`workOrders.status.${data.status}`)],
      [t('docPrint.workOrder.priority'), data.priority ?? ''],
      [t('docPrint.workOrder.owner'), data.ownerName],
      [t('docPrint.workOrder.salesOrder'), data.salesOrderNo],
      [t('docPrint.workOrder.lockedBom'), `${data.lockedBom.docNo} / ${data.lockedBom.version}`.trim()],
      [t('docPrint.workOrder.remark'), data.remark],
    ];
    return (
      <div className='doc-print-page'>
        <div data-print-hide className='doc-print-actions'>
          <Button disabled={marking} onClick={() => void markAndPrint()}>
            {t('docPrint.print')}
          </Button>
        </div>
        <section className='doc-print-copy'>
          <h1 className='doc-print-title'>{t('docPrint.workOrder.title')}</h1>
          <table className='doc-print-sheet' data-testid='work-order-print-header'>
            <tbody>
              {headerRows.map(([label, value]) => (
                <tr key={label}>
                  <th>{label}</th>
                  <td>{value || DASH}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className='doc-print-sheet' data-testid='work-order-print-operations'>
            <thead>
              <tr>
                <th>{t('docPrint.columns.seq')}</th>
                <th>{t('docPrint.workOrder.operation')}</th>
                <th>{t('docPrint.workOrder.workCenter')}</th>
                <th>{t('docPrint.workOrder.planQty')}</th>
                <th>{t('docPrint.workOrder.goodQty')}</th>
                <th>{t('docPrint.workOrder.badQty')}</th>
                <th>{t('docPrint.workOrder.operationStatus')}</th>
              </tr>
            </thead>
            <tbody>
              {data.operations.map((operation) => (
                <tr key={operation.seq}>
                  <td>{operation.seq}</td>
                  <td>{`${operation.code} ${operation.name}`.trim()}</td>
                  <td>{operation.workCenterName || DASH}</td>
                  <td>{operation.planQty}</td>
                  <td>{operation.goodQty}</td>
                  <td>{operation.badQty}</td>
                  <td>{t(`workOrders.operation.status.${operation.status}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className='doc-print-signoff'>{t('docPrint.workOrder.signoff')}</p>
        </section>
      </div>
    );
  }
  const internal = docType === 'internal-use';
  const title = t(internal ? 'docPrint.title.internalUse' : `docPrint.title.${docType}`);
  const headerCells = internal
    ? [
        [t('docPrint.columns.docNo'), data.docNo],
        [t('docPrint.columns.warehouse'), data.header.warehouseName],
        [t('docPrint.columns.docDate'), data.docDate ?? ''],
        [t('docPrint.columns.department'), data.header.takerDepartmentName],
        [t('docPrint.columns.taker'), data.header.takerName],
      ]
    : [
        [t('docPrint.columns.docNo'), data.docNo],
        [t('docPrint.columns.warehouse'), data.header.warehouseName],
        [t('docPrint.columns.docDate'), data.docDate ?? ''],
        [t('docPrint.columns.partner'), data.header.partnerName],
        [t('docPrint.columns.contact'), data.header.contactName],
      ];
  const lineHeaders = [
    t('docPrint.columns.seq'),
    t('docPrint.columns.itemCode'),
    t('docPrint.columns.itemName'),
    t('docPrint.columns.spec'),
    t('docPrint.columns.unit'),
    t('docPrint.columns.qty'),
    t('docPrint.columns.note'),
  ];

  return (
    <div className='doc-print-page'>
      <div data-print-hide className='doc-print-actions'>
        <Button disabled={marking} onClick={() => void markAndPrint()}>
          {t('docPrint.print')}
        </Button>
        <span data-testid='print-count'>{data.printCount}</span>
      </div>
      {[1, 2, 3].map((copy) => (
        <section key={copy} data-copy={copy} className='doc-print-copy'>
          <h1 className='doc-print-title'>{title}</h1>
          <table className='doc-print-sheet' data-testid={`doc-print-header-${copy}`}>
            <tbody>
              <tr>
                {headerCells.map(([label]) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
              <tr>
                {headerCells.map(([label, value]) => (
                  <td key={label}>{value}</td>
                ))}
              </tr>
            </tbody>
          </table>
          <table className='doc-print-sheet' data-testid={`doc-print-lines-${copy}`}>
            <thead>
              <tr>
                {lineHeaders.map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.lines.map((line) => (
                <tr key={line.seq}>
                  <td>{line.seq}</td>
                  <td>{line.itemCode}</td>
                  <td>{line.itemName}</td>
                  <td>{line.spec ?? ''}</td>
                  <td>{line.unit}</td>
                  <td>{line.qty}</td>
                  <td>{line.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p data-testid={`doc-print-totals-${copy}`}>
            {t('docPrint.totalQty')}: {data.totals.totalQty ?? DASH}
          </p>
          <p data-testid={`doc-print-amount-${copy}`}>
            {t('docPrint.payableTotal')}:{' '}
            {data.totals.payableTotal === null ||
            data.totals.payableTotal === undefined
              ? DASH
              : formatAmount(data.totals.payableTotal, locale)}
          </p>
          <p data-testid={`doc-print-amount-words-${copy}`}>
            {t('docPrint.amountInWords')}: {data.amountInWords ?? DASH}
          </p>
          {docType === 'sales-issue' ? (
            <div className='doc-print-signoff' data-testid={`doc-print-signoff-${copy}`}>
              {data.company?.name ? <p>{data.company.name}</p> : null}
              {data.company?.address ? (
                <p>{t('companyInfo.address')}：{data.company.address}</p>
              ) : null}
              {data.company?.phone ? (
                <p>{t('companyInfo.phone')}：{data.company.phone}</p>
              ) : null}
              {data.company?.bankName ? (
                <p>{t('companyInfo.bankName')}：{data.company.bankName}</p>
              ) : null}
              {data.company?.accountNo ? (
                <p>{t('companyInfo.accountNo')}：{data.company.accountNo}</p>
              ) : null}
              <p>
                {t('docPrint.salesIssue.sender')}：{data.header.handlerName || data.preparedBy?.name || DASH}
              </p>
            </div>
          ) : (
            <p className='doc-print-signoff'>{t('docPrint.signoff')}</p>
          )}
        </section>
      ))}
    </div>
  );
}
