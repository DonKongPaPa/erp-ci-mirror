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
import { HandCoinsIcon } from 'lucide-react';

import { CONTACT_RECORDS_RESOURCE } from '../contact-records/page-id.js';
import { CustomerDetailTabs } from './customer-ledger.js';
import type { Contact, CustomerDetail } from './client.js';
import { useCustomerGroupName } from './dictionaries.js';
import { LEDGER_PERMISSIONS } from './ledger-model.js';
import { CUSTOMERS_RESOURCE } from './page-id.js';
import { SALES_ORDERS_RESOURCE } from '../sales-orders/page-id.js';

const OPERATION_LOG_RESOURCE = {
  type: 'composite',
  id: 'operationLogs',
} as const;

const DASH = <span className='text-muted-foreground'>—</span>;

/**
 * 客户详情抽屉（`/customers/:customerId`）：一行页签——详细信息（实体信息、档案字段、两张小表、
 * 关联订单与操作记录）、报价记录、出库记录、开票记录、收款记录（R-096 第二批）。
 * 关联订单只在有 salesOrders.view 时画；操作记录只在有 operationLogs.query 时画；
 * 「收款」只在有 incomeRecords.create 时画。
 */
export default function CustomerDetailPage(): ReactElement {
  const { customerId = '' } = useParams();
  const { t } = useTranslation();
  const view = useCan({ resource: CUSTOMERS_RESOURCE, action: 'view' });
  const update = useCan({ resource: CUSTOMERS_RESOURCE, action: 'update' });
  const orderView = useCan({ resource: SALES_ORDERS_RESOURCE, action: 'view' });
  const logView = useCan({ resource: OPERATION_LOG_RESOURCE, action: 'query' });
  const incomeCreate = useCan(LEDGER_PERMISSIONS.incomeCreate);
  const contactView = useCan({ resource: CONTACT_RECORDS_RESOURCE, action: 'view' });
  const contactCreate = useCan({ resource: CONTACT_RECORDS_RESOURCE, action: 'create' });
  const pending = view.isPending || orderView.isPending || logView.isPending ||
    contactView.isPending;
  const record = useRecord<CustomerDetail>(
    `customers/${encodeURIComponent(customerId)}`,
    !pending && view.can,
  );

  return (
    <>
      <Outlet />
      <RecordRoute title={t('customers.title')} record={record} drawer>
        {(detail) => (
          <CustomerDrawer
            detail={detail}
            canUpdate={update.can}
            canViewOrders={orderView.can}
            canViewLogs={logView.can}
            canCreateIncome={!incomeCreate.isPending && incomeCreate.can}
            canViewContactRecords={contactView.can}
            canCreateContactRecords={contactCreate.can}
          />
        )}
      </RecordRoute>
    </>
  );
}

function CustomerDrawer({
  detail,
  canUpdate,
  canViewOrders,
  canViewLogs,
  canCreateIncome,
  canViewContactRecords,
  canCreateContactRecords,
}: {
  readonly detail: CustomerDetail;
  readonly canUpdate: boolean;
  readonly canViewOrders: boolean;
  readonly canViewLogs: boolean;
  readonly canCreateIncome: boolean;
  readonly canViewContactRecords: boolean;
  readonly canCreateContactRecords: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const location = useLocation();
  const base = `/customers/${encodeURIComponent(detail.id)}`;
  const receiveTo = `/income-records/new?customerId=${encodeURIComponent(detail.id)}`;
  const groupName = useCustomerGroupName(detail.group, detail.group !== null);

  const contactColumns = useMemo<ColumnDef<Contact>[]>(() => {
    const columns: ColumnDef<Contact>[] = [
      {
        id: 'name',
        header: t('erp.fields.name'),
        cell: ({ row }) => <span className='font-medium'>{row.original.name}</span>,
      },
      {
        id: 'title',
        header: t('customers.contact.title'),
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
        header: t('customers.contact.isPrimary'),
        cell: ({ row }) => (row.original.isPrimary ? t('customers.contact.primary') : DASH),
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
      description={t('customers.codeLabel', { code: detail.code })}
      wide
      footer={
        canUpdate || canCreateIncome ? (
          <>
            {/* 收款跟 incomeRecords.create 走：收入记录是财务的单据，客户页不替它放宽。 */}
            {canCreateIncome ? (
              <Button
                variant={canUpdate ? 'outline' : 'default'}
                nativeButton={false}
                render={<Link to={receiveTo} />}
                data-testid='customer-receive-button'
              >
                <HandCoinsIcon data-icon='inline-start' aria-hidden='true' />
                {t('customers.ledger.receive')}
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
      <CustomerDetailTabs customerId={detail.id} canViewContactRecords={canViewContactRecords} canCreateContactRecords={canCreateContactRecords}>
      <DetailSection title={t('customers.entity.title')}>
        <DetailFields
          fields={[
            { label: t('erp.fields.name'), value: detail.entity.name },
            {
              label: t('customers.fields.entityType'),
              value:
                detail.entity.entityType === 'person'
                  ? t('customers.entityType.person')
                  : t('customers.entityType.company'),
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
      <DetailSection title={t('customers.profile.title')}>
        <DetailFields
          fields={[
            { label: t('customers.fields.group'), value: groupName },
            {
              label: t('customers.fields.salesperson'),
              value: detail.salesperson?.name ?? null,
            },
            { label: t('erp.fields.note'), value: detail.note, wide: true },
          ]}
        />
      </DetailSection>
      <DetailSection title={t('customers.contacts')}>
        <DataTable<Contact>
          columns={contactColumns}
          data={detail.contacts}
          getRowId={(contact) => contact.id}
          pagination={false}
          showSelectedCount={false}
          sortableColumns={[]}
          emptyMessage={t('customers.contact.empty')}
        />
      </DetailSection>
      <DetailSection title={t('customers.address.title')}>
        <DataTable
          columns={[
            {
              id: 'address',
              header: t('customers.address.address'),
              cell: ({ row }) => row.original.address,
            },
            {
              id: 'isDefault',
              header: t('customers.address.isDefault'),
              cell: ({ row }) =>
                row.original.isDefault ? t('customers.address.default') : DASH,
            },
          ]}
          data={detail.addresses}
          getRowId={(address) => address.id}
          pagination={false}
          showSelectedCount={false}
          sortableColumns={[]}
          emptyMessage={t('customers.address.empty')}
        />
      </DetailSection>
      <DetailSection title={t('customers.attachments')}>
        <DocFilesPanel
          files={detail.files ?? []}
          ids={(detail.files ?? []).map((file) => file.id)}
          disabled
          onChange={() => undefined}
        />
      </DetailSection>
      {canViewOrders ? (
        <DetailSection title={t('customers.relatedOrders')}>
          <Button
            nativeButton={false}
            render={
              <Link
                to={`/sales-orders?customerId=${encodeURIComponent(detail.id)}`}
              />
            }
          >
            {t('customers.relatedOrders')}
          </Button>
        </DetailSection>
      ) : null}
      {canViewLogs ? (
        <DetailSection title={t('operationLog.tab')}>
          <OperationLogPanel docType='customers' docId={detail.id} />
        </DetailSection>
      ) : null}
      </CustomerDetailTabs>
    </RecordDrawer>
  );
}
