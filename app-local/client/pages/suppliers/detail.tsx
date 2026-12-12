import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';
import { Link, Outlet, useLocation, useParams } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  DetailFields,
  DetailSection,
  RecordDrawer,
} from '#components/erp/detail';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { OperationLogPanel } from '#components/erp/operation-log-panel';
import { RecordRoute } from '#components/erp/form-route';
import { useRecord } from '#components/erp/record';
import { RowActions } from '#components/row-actions';
import { Button } from '#components/ui/button';
import { BadgePercentIcon, HandCoinsIcon } from 'lucide-react';

import type { Contact, SupplierDetail } from './client.js';
import { useSupplierGroupName } from './dictionaries.js';
import { SUPPLIERS_RESOURCE } from './page-id.js';
import { SUPPLIER_QUOTATIONS_RESOURCE } from '../supplier-quotations/page-id.js';
import { EXPENSES_RESOURCE } from '../finance/page-id.js';
import { PURCHASE_ORDERS_RESOURCE } from '../purchase-orders/page-id.js';

const OPERATION_LOG_RESOURCE = {
  type: 'composite',
  id: 'operationLogs',
} as const;

const DASH = <span className='text-muted-foreground'>—</span>;

/**
 * 供应商详情抽屉（`/suppliers/:supplierId`）：实体、档案、自定义字段、附件、联系人、
 * 关联订单与操作记录。关联订单只在有 purchaseOrders.view 时画；操作记录只在有
 * operationLogs.query 时画；「付款」只在有 expenses.create 时画（R-015 第三批）。
 */
export default function SupplierDetailPage(): ReactElement {
  const { supplierId = '' } = useParams();
  const { t } = useTranslation();
  const view = useCan({ resource: SUPPLIERS_RESOURCE, action: 'view' });
  const update = useCan({ resource: SUPPLIERS_RESOURCE, action: 'update' });
  const orderView = useCan({ resource: PURCHASE_ORDERS_RESOURCE, action: 'view' });
  const logView = useCan({ resource: OPERATION_LOG_RESOURCE, action: 'query' });
  const payCreate = useCan({ resource: EXPENSES_RESOURCE, action: 'create' });
  // R-071 条目 10 / R-015：「新建报价」跟 supplierQuotations.create 走，不替它放宽。
  const quoteCreate = useCan({ resource: SUPPLIER_QUOTATIONS_RESOURCE, action: 'create' });
  const pending =
    view.isPending || orderView.isPending || logView.isPending ||
    payCreate.isPending || quoteCreate.isPending;
  const record = useRecord<SupplierDetail>(
    `suppliers/${encodeURIComponent(supplierId)}`,
    !pending && view.can,
  );

  return (
    <>
      <Outlet />
      <RecordRoute title={t('suppliers.title')} record={record} drawer>
        {(detail) => (
          <SupplierDrawer
            detail={detail}
            canUpdate={update.can}
            canViewOrders={orderView.can}
            canViewLogs={logView.can}
            canCreateExpense={!payCreate.isPending && payCreate.can}
            canCreateQuotation={!quoteCreate.isPending && quoteCreate.can}
          />
        )}
      </RecordRoute>
    </>
  );
}

function SupplierDrawer({
  detail,
  canUpdate,
  canViewOrders,
  canViewLogs,
  canCreateExpense,
  canCreateQuotation,
}: {
  readonly detail: SupplierDetail;
  readonly canUpdate: boolean;
  readonly canViewOrders: boolean;
  readonly canViewLogs: boolean;
  readonly canCreateExpense: boolean;
  readonly canCreateQuotation: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const location = useLocation();
  const base = `/suppliers/${encodeURIComponent(detail.id)}`;
  const payTo = `/expenses/new?supplierId=${encodeURIComponent(detail.id)}`;
  const newQuotationTo = `/supplier-quotations/new?supplierId=${encodeURIComponent(detail.id)}`;
  const groupName = useSupplierGroupName(detail.group, detail.group !== null);

  const contactColumns = useMemo<ColumnDef<Contact>[]>(() => {
    const columns: ColumnDef<Contact>[] = [
      {
        id: 'name',
        header: t('erp.fields.name'),
        cell: ({ row }) => <span className='font-medium'>{row.original.name}</span>,
      },
      {
        id: 'title',
        header: t('suppliers.contact.title'),
        cell: ({ row }) => row.original.title ?? DASH,
      },
      {
        id: 'phone',
        header: t('erp.fields.phone'),
        cell: ({ row }) => row.original.phone ?? DASH,
      },
      {
        id: 'email',
        header: t('erp.fields.email'),
        cell: ({ row }) => row.original.email ?? DASH,
      },
      {
        id: 'primary',
        header: t('suppliers.contact.isPrimary'),
        cell: ({ row }) => (row.original.isPrimary ? t('suppliers.contact.primary') : DASH),
      },
    ];
    if (canUpdate)
      columns.push({
        id: 'actions',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }: CellContext<Contact, unknown>) => (
          <RowActions
            label={t('erp.fields.actionsFor', { name: row.original.name })}
            actions={[
              {
                key: 'edit',
                label: t('erp.actions.edit'),
                render: <Link to={`${base}/edit${location.search}`} />,
              },
            ]}
          />
        ),
      });
    return columns;
  }, [t, canUpdate, base, location.search]);

  return (
    <RecordDrawer
      title={detail.name}
      description={t('suppliers.codeLabel', { code: detail.code })}
      wide
      footer={
        canUpdate || canCreateExpense || canCreateQuotation ? (
          <>
            {/* 新建报价跟 supplierQuotations.create 走：报价是采购的单据，供应商页不替它放宽。 */}
            {canCreateQuotation ? (
              <Button
                variant='outline'
                nativeButton={false}
                render={<Link to={newQuotationTo} />}
                data-testid='supplier-new-quotation-button'
              >
                <BadgePercentIcon data-icon='inline-start' aria-hidden='true' />
                {t('supplierQuotations.newFromSupplier')}
              </Button>
            ) : null}
            {/* 付款跟 expenses.create 走：支出记录是财务的单据，供应商页不替它放宽。 */}
            {canCreateExpense ? (
              <Button
                variant={canUpdate ? 'outline' : 'default'}
                nativeButton={false}
                render={<Link to={payTo} />}
                data-testid='supplier-pay-button'
              >
                <HandCoinsIcon data-icon='inline-start' aria-hidden='true' />
                {t('suppliers.pay')}
              </Button>
            ) : null}
            {canUpdate ? (
              <Button
                nativeButton={false}
                render={<Link to={`${base}/edit${location.search}`} />}
              >
                {t('erp.actions.edit')}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    >
      <DetailSection title={t('suppliers.entity.title')}>
        <DetailFields
          fields={[
            { label: t('erp.fields.name'), value: detail.entity.name },
            {
              label: t('suppliers.fields.entityType'),
              value:
                detail.entity.entityType === 'person'
                  ? t('suppliers.entityType.person')
                  : t('suppliers.entityType.company'),
            },
            { label: t('erp.fields.code'), value: detail.code },
            {
              label: t('erp.fields.taxId'),
              value: detail.entity.unifiedCreditCode,
            },
            {
              label: t('erp.fields.address'),
              value: detail.entity.registeredAddress,
              wide: true,
            },
            { label: t('erp.fields.phone'), value: detail.entity.phone },
            { label: t('erp.fields.email'), value: detail.entity.email },
          ]}
        />
      </DetailSection>
      <DetailSection title={t('suppliers.profile.title')}>
        <DetailFields
          fields={[
            { label: t('suppliers.fields.group'), value: groupName },
            {
              label: t('suppliers.fields.buyer'),
              value: detail.buyer?.name ?? null,
            },
            {
              label: t('suppliers.fields.payeeAccountNo'),
              value: detail.payeeAccountNo,
            },
            {
              label: t('suppliers.fields.payeeBankName'),
              value: detail.payeeBankName,
            },
            {
              label: t('suppliers.fields.payeeBankCode'),
              value: detail.payeeBankCode,
            },
            { label: t('suppliers.fields.legalPerson'), value: detail.legalPerson },
            { label: t('suppliers.fields.legacyAccount'), value: detail.legacyAccount },
            {
              label: t('erp.fields.status'),
              value:
                detail.status === 'active'
                  ? t('erp.status.active')
                  : t('erp.status.inactive'),
            },
            { label: t('erp.fields.note'), value: detail.note, wide: true },
          ]}
        />
      </DetailSection>
      {(detail.customFields?.length ?? 0) > 0 ? (
        <DetailSection title={t('suppliers.custom.title')}>
          <DetailFields
            fields={(detail.customFields ?? []).map((field) => ({
              label: field.name,
              value: field.value,
            }))}
          />
        </DetailSection>
      ) : null}
      <DetailSection title={t('suppliers.attachments')}>
        <DocFilesPanel
          files={detail.files ?? []}
          ids={(detail.files ?? []).map((file) => file.id)}
          disabled
          onChange={() => undefined}
        />
      </DetailSection>
      <DetailSection title={t('suppliers.contacts')}>
        <DataTable<Contact>
          columns={contactColumns}
          data={detail.contacts}
          getRowId={(contact) => contact.id}
          pagination={false}
          showSelectedCount={false}
          sortableColumns={[]}
          emptyMessage={t('suppliers.contact.empty')}
        />
      </DetailSection>
      {canViewOrders ? (
        <DetailSection title={t('suppliers.relatedOrders')}>
          <Button
            nativeButton={false}
            render={
              <Link
                to={`/purchase-orders?supplierId=${encodeURIComponent(detail.id)}`}
              />
            }
          >
            {t('suppliers.relatedOrders')}
          </Button>
        </DetailSection>
      ) : null}
      {canViewLogs ? (
        <DetailSection title={t('operationLog.tab')}>
          <OperationLogPanel docType='suppliers' docId={detail.id} />
        </DetailSection>
      ) : null}
    </RecordDrawer>
  );
}
