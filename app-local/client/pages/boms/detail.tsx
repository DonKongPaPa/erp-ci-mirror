import { labelOrDash } from '../../lib/display-values.js';
import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Link, Outlet, useNavigate, useParams } from 'react-router';

import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import { PendingButton } from '#components/pending-button';
import { downloadCsv, toCsv } from '#components/erp/list-import-export-csv';
import {
  DocumentHeaderFields,
  DocumentPage,
  DocumentSection,
  DocumentStatusBar,
  LinesTable,
} from '#components/erp/document';
import { errorText } from '#components/erp/messages';
import { useRecord } from '#components/erp/record';
import { RecordLink } from '#components/record-link';
import { Button } from '#components/ui/button';
import { UNIT_COST_MESSAGE_KEYS } from '#lib/unit-cost';

import { useAncestorSearch } from '../../routing/route-context.js';
import {
  BomsClient,
  type Bom,
  type BomLine,
  type BomOperation,
} from './client.js';
import { ExplodeDialog } from './explode-dialog.js';
import { BomStatusBadge } from './fields.js';
import { BOMS_EXPORT_FILENAME, bomExportColumns } from './export.js';
import { formatDateTime } from '../orders/model.js';
import { moneyText, qtyText } from './format.js';
import { BOMS_LIST_KEYS, BOMS_RESOURCE } from './page-id.js';

/** 一张 BOM 的详情：表头 + 配件行 + 创建子 BOM + 展开结构；维护入口按业务动作显隐。 */
export default function BomDetailPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const id = useParams().bomId ?? '';
  const client = useMemo(() => new BomsClient(api), [api]);
  const view = useCan({ resource: BOMS_RESOURCE, action: 'view' });
  const record = useRecord<Bom>(id ? `boms/${encodeURIComponent(id)}` : '', view.can);
  const bom = record.data;
  const error = record.error;
  const create = useCan({ resource: BOMS_RESOURCE, action: 'create' });
  const update = useCan({ resource: BOMS_RESOURCE, action: 'update' });
  const voiding = useCan({ resource: BOMS_RESOURCE, action: 'void' });
  const explode = useCan({ resource: BOMS_RESOURCE, action: 'explode' });
  // RS-ITM-020：配件行基准采购价跟 items.viewPurchasePrice 走。
  const purchasePrice = useCan({
    resource: { type: 'composite', id: 'items' },
    action: 'viewPurchasePrice',
  });

  const [voidOpen, setVoidOpen] = useState(false);
  const [explodeOpen, setExplodeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copying, setCopying] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const navigate = useNavigate();

  const owner = '/boms';
  const search = useAncestorSearch(owner, BOMS_LIST_KEYS);

  /** RS-ITM-023：复制成功后落到新 BOM 的详情，不留在原单上。 */
  const runCopy = async (): Promise<void> => {
    setCopying(true);
    setActionError(undefined);
    try {
      const copied = await client.copy(id);
      toaster.show({
        type: 'success',
        title: t('boms.toasts.copied', { name: copied.docNo }),
      });
      await navigate({ pathname: `${owner}/${encodeURIComponent(copied.id)}`, search });
    } catch (cause) {
      setActionError(errorText(cause, t));
    } finally {
      setCopying(false);
    }
  };

  const runVoid = async (reason: string): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.void(id, reason);
      toaster.show({
        type: 'success',
        title: t('boms.toasts.voided', { name: bom?.docNo ?? '' }),
      });
      setVoidOpen(false);
      record.reload();
    } catch (cause) {
      setVoidOpen(false);
      setActionError(errorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<BomLine>[]>(
    () => [
      {
        id: 'lineNo',
        header: t('boms.fields.lineNo'),
        cell: ({ row }: CellContext<BomLine, unknown>) => row.original.lineNo,
      },
      {
        id: 'item',
        header: t('boms.fields.item'),
        cell: ({ row }) => `${row.original.item.code} ${row.original.item.name}`,
      },
      {
        id: 'qty',
        header: t('boms.fields.qty'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{qtyText(row.original.qty, locale)}</span>
        ),
      },
      {
        id: 'lossRate',
        header: t('boms.fields.lossRate'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {qtyText(row.original.lossRate * 100, locale)}%
          </span>
        ),
      },
      {
        id: 'childBomId',
        header: t('boms.fields.childBomId'),
        cell: ({ row }) => labelOrDash(row.original.childBomId, t('boms.fields.none')),
      },
      ...(purchasePrice.can
        ? [
            {
              id: 'basePurchasePrice',
              header: t('boms.fields.basePurchasePrice'),
              cell: ({ row }: CellContext<BomLine, unknown>) =>
                row.original.item.basePurchasePrice === undefined ||
                row.original.item.basePurchasePrice === null
                  ? t('boms.fields.none')
                  : moneyText(row.original.item.basePurchasePrice, locale),
            } as ColumnDef<BomLine>,
          ]
        : []),
      {
        id: 'note',
        header: t('boms.fields.note'),
        cell: ({ row }) => row.original.note ?? '',
      },
      ...(create.can
        ? [
            {
              id: 'child',
              header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
              cell: ({ row }: CellContext<BomLine, unknown>) => (
                <Button
                  nativeButton={false}
                  size='sm'
                  variant='outline'
                  render={
                    <Link
                      to={{
                        pathname: '/boms/new',
                        search: `?productId=${encodeURIComponent(row.original.itemId)}`,
                      }}
                    />
                  }
                >
                  {t('boms.actions.createChild')}
                </Button>
              ),
            } as ColumnDef<BomLine>,
          ]
        : []),
    ],
    [t, locale, create.can, purchasePrice.can],
  );

  // 工序区：工序编号与名称是保存时的快照；工作中心与负责人只显示名称，不画标识。
  const operationColumns = useMemo<ColumnDef<BomOperation>[]>(
    () => [
      {
        id: 'stepNo',
        header: t('boms.fields.stepNo'),
        cell: ({ row }) => row.original.stepNo,
      },
      {
        id: 'operation',
        header: t('boms.fields.operation'),
        cell: ({ row }) => (
          <span className='flex min-w-0 flex-col'>
            <span className='font-medium tabular-nums'>
              {row.original.operationCode}
            </span>
            <span className='wrap-anywhere'>{row.original.name}</span>
          </span>
        ),
      },
      {
        id: 'unitWorkload',
        header: t('boms.fields.unitWorkload'),
        cell: ({ row }) =>
          row.original.unitWorkload === null
            ? t('boms.fields.none')
            : qtyText(row.original.unitWorkload, locale),
      },
      {
        id: 'workCenter',
        header: t('boms.fields.workCenter'),
        cell: ({ row }) =>
          row.original.workCenter?.name ?? t('boms.fields.none'),
      },
      {
        id: 'owner',
        header: t('boms.fields.owner'),
        cell: ({ row }) => row.original.owner?.name ?? t('boms.fields.none'),
      },
      {
        id: 'unitPrice',
        header: t('boms.fields.unitPrice'),
        cell: ({ row }) =>
          row.original.unitPrice === null
            ? t('boms.fields.none')
            : moneyText(row.original.unitPrice, locale),
      },
      {
        id: 'note',
        header: t('boms.fields.note'),
        cell: ({ row }) => row.original.note ?? '',
      },
      {
        id: 'files',
        header: t('boms.fields.attachments'),
        cell: ({ row }) =>
          row.original.files.length === 0
            ? t('boms.fields.none')
            : row.original.files.map((file) => file.name).join('、'),
      },
    ],
    [t, locale],
  );

  const costFields = useMemo(() => {
    const cost = bom?.unitCost;
    if (cost === undefined) return [];
    const money = (value: number | null | undefined): string =>
      value === null || value === undefined ? t('boms.fields.none') : moneyText(value, locale);
    const messages = cost.messages.map((message) =>
      t(`boms.unitCost.messages.${UNIT_COST_MESSAGE_KEYS[message]}`));
    return [
      {
        label: t('boms.unitCost.material'),
        value: 'materialCost' in cost
          ? money(cost.materialCost)
          : t('boms.unitCost.hidden'),
      },
      { label: t('boms.unitCost.operation'), value: money(cost.operationCost) },
      {
        label: t('boms.unitCost.total'),
        value: 'totalCost' in cost ? money(cost.totalCost) : t('boms.unitCost.hidden'),
      },
      ...(cost.complete
        ? []
        : [
            { label: t('boms.unitCost.completeness'), value: t('boms.unitCost.incomplete') },
            {
              label: t('boms.unitCost.reasons'),
              value: (
                <span className='flex min-w-0 flex-col'>
                  {messages.length === 0
                    ? t('boms.fields.none')
                    : messages.map((message) => (
                        <span key={message} className='text-destructive'>{message}</span>
                      ))}
                </span>
              ),
            },
          ]),
    ];
  }, [bom, t, locale]);

  const headerFields = useMemo(
    () =>
      bom
        ? [
            { label: t('boms.fields.version'), value: bom.version },
            {
              label: t('boms.fields.product'),
              value: `${bom.product.code} ${bom.product.name}`,
            },
            {
              label: t('boms.fields.isDefault'),
              value: bom.isDefault ? t('boms.yes') : t('boms.no'),
            },
            { label: t('boms.fields.effectiveFrom'), value: bom.effectiveFrom },
            {
              label: t('boms.fields.effectiveTo'),
              value: bom.effectiveTo ?? t('boms.fields.longTerm'),
            },
            {
              label: t('boms.fields.dailyOutput'),
              value: bom.dailyOutput === null
                ? t('boms.fields.none')
                : qtyText(bom.dailyOutput, locale),
            },
            { label: t('boms.fields.remark'), value: bom.remark },
            { label: t('boms.fields.createdAt'), value: formatDateTime(bom.createdAt, locale) },
          ]
        : [],
    [bom, t, locale],
  );

  let content: ReactNode;
  if (error !== undefined) {
    content = (
      <DocumentStatusBar tone='destructive'>
        {errorText(error, t)}
      </DocumentStatusBar>
    );
  } else if (!bom) {
    content = (
      <DocumentStatusBar>
        <span role='status'>{t('status.loading')}</span>
      </DocumentStatusBar>
    );
  } else {
    content = (
      <>
        <DocumentStatusBar>
          {bom.status === 'active'
            ? t('boms.statusBar.active')
            : t('boms.statusBar.inactive')}
        </DocumentStatusBar>
        <DocumentSection title={t('boms.sections.header')}>
          <DocumentHeaderFields fields={headerFields} />
        </DocumentSection>
        {bom.unitCost ? (
          <DocumentSection title={t('boms.unitCost.title')}>
            <DocumentHeaderFields fields={costFields} />
          </DocumentSection>
        ) : null}
        <DocumentSection title={t('boms.sections.lines')}>
          <LinesTable
            columns={columns}
            rows={bom.lines}
            getRowId={(line) => line.id}
            emptyMessage={t('boms.linesEmpty')}
          />
        </DocumentSection>
        <DocumentSection title={t('boms.sections.operations')}>
          <LinesTable
            columns={operationColumns}
            rows={bom.operations}
            getRowId={(operation) => operation.id}
            emptyMessage={t('boms.operationsEmpty')}
          />
        </DocumentSection>
      </>
    );
  }

  return (
    <DocumentPage
      title={
        bom ? (
          <RecordLink to={{ pathname: owner, search }}>
            {bom.docNo}
          </RecordLink>
        ) : (
          t('boms.detailTitle')
        )
      }
      badge={bom ? <BomStatusBadge status={bom.status} /> : undefined}
      actions={
        <>
          {explode.can && bom ? (
            <Button
              type='button'
              variant='outline'
              onClick={() => setExplodeOpen(true)}
            >
              {t('boms.actions.explode')}
            </Button>
          ) : null}
          {create.can && bom ? (
            <PendingButton
              type='button'
              variant='outline'
              busy={copying}
              onClick={() => void runCopy()}
            >
              {t('boms.actions.copy')}
            </PendingButton>
          ) : null}
          {/* RS-ITM-023：与列表同一个导出动作（纯前端 CSV）与同一份列、同一个文件名，只导当前这一张。 */}
          {view.can ? (
            <Button
              type='button'
              variant='outline'
              disabled={!bom}
              onClick={() => {
                if (bom)
                  downloadCsv(BOMS_EXPORT_FILENAME, toCsv(bomExportColumns(t), [bom]));
              }}
            >
              {t('erp.listExport')}
            </Button>
          ) : null}
          {update.can && bom ? (
            <Button
              nativeButton={false}
              render={
                <Link
                  to={{ pathname: `${owner}/${encodeURIComponent(id)}/edit`, search }}
                />
              }
            >
              {t('boms.actions.edit')}
            </Button>
          ) : null}
          {voiding.can && bom?.status === 'active' ? (
            <Button
              type='button'
              variant='destructive'
              onClick={() => setVoidOpen(true)}
            >
              {t('boms.actions.void')}
            </Button>
          ) : null}
          {actionError ? (
            <span role='alert' className='text-sm text-destructive'>
              {actionError}
            </span>
          ) : null}
        </>
      }
    >
      {content}
      <VoidReasonDialog
        open={voidOpen}
        summary={bom?.docNo ?? ''}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => setVoidOpen(false)}
        onConfirm={(reason) => void runVoid(reason)}
      />
      {explodeOpen && bom ? (
        <ExplodeDialog
          productId={bom.product.id}
          defaultAsOf={bom.effectiveFrom}
          onClose={() => setExplodeOpen(false)}
        />
      ) : null}
      <Outlet />
    </DocumentPage>
  );
}
