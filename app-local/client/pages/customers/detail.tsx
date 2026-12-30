import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useApiClient } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation, useParams } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  DetailFields,
  DetailSection,
  RecordDrawer,
} from '#components/erp/detail';
import { CheckRow } from '#components/erp/form-dialog';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { OperationLogPanel } from '#components/erp/operation-log-panel';
import { RecordRoute } from '#components/erp/form-route';
import { useRecord } from '#components/erp/record';
import { errorText } from '#components/erp/messages';
import { PendingButton } from '#components/pending-button';
import { RowActions } from '#components/row-actions';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Field, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { HandCoinsIcon, PlusIcon } from 'lucide-react';

import { formatDateTime } from '../stock/format.js';
import { CONTACT_RECORDS_RESOURCE } from '../contact-records/page-id.js';
import { CustomerDetailTabs } from './customer-ledger.js';
import {
  CustomersClient,
  type Contact,
  type CustomerDetail,
  type CustomerNarrowAddress,
  type CustomerNarrowContact,
  type CustomerNarrowRow,
} from './client.js';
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
  const viewContacts = useCan({ resource: CUSTOMERS_RESOURCE, action: 'viewContacts' });
  const update = useCan({ resource: CUSTOMERS_RESOURCE, action: 'update' });
  const orderView = useCan({ resource: SALES_ORDERS_RESOURCE, action: 'view' });
  const logView = useCan({ resource: OPERATION_LOG_RESOURCE, action: 'query' });
  const incomeCreate = useCan(LEDGER_PERMISSIONS.incomeCreate);
  const contactView = useCan({ resource: CONTACT_RECORDS_RESOURCE, action: 'view' });
  const contactCreate = useCan({ resource: CONTACT_RECORDS_RESOURCE, action: 'create' });
  const pending = view.isPending || viewContacts.isPending || orderView.isPending ||
    logView.isPending || contactView.isPending;
  // R-028 售后加片：只持 viewContacts 时只渲染裁剪后的名称、编码、联系人与地址。
  const narrow = !pending && !view.can && viewContacts.can;
  const canRead = view.can || viewContacts.can;
  const record = useRecord<CustomerDetail | CustomerNarrowRow>(
    `customers/${encodeURIComponent(customerId)}`,
    !pending && canRead,
  );

  return (
    <>
      <Outlet />
      <RecordRoute title={t('customers.title')} record={record} drawer>
        {(detail) => (narrow ? (
          <CustomerNarrowDrawer detail={detail} />
        ) : (
          <CustomerDrawer
            detail={detail as CustomerDetail}
            canUpdate={update.can}
            canViewOrders={orderView.can}
            canViewLogs={logView.can}
            canCreateIncome={!incomeCreate.isPending && incomeCreate.can}
            canViewContactRecords={contactView.can}
            canCreateContactRecords={contactCreate.can}
            onChanged={record.reload}
          />
        ))}
      </RecordRoute>
    </>
  );
}

/** R-028 售后加片：只读联系方式时的详情抽屉；没有编辑、附加、往来页签与写入口。 */
function CustomerNarrowDrawer({
  detail,
}: {
  readonly detail: CustomerNarrowRow;
}): ReactElement {
  const { t } = useTranslation();
  const contactColumns = useMemo<ColumnDef<CustomerNarrowContact>[]>(() => [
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
  ], [t]);

  return (
    <RecordDrawer
      title={detail.name}
      description={t('customers.codeLabel', { code: detail.code })}
      wide
    >
      <DetailSection title={t('customers.contacts')}>
        <DataTable<CustomerNarrowContact>
          columns={contactColumns}
          data={detail.contacts}
          getRowId={(_contact, index) => `narrow-contact-${index}`}
          pagination={false}
          showSelectedCount={false}
          sortableColumns={[]}
          emptyMessage={t('customers.contact.empty')}
        />
      </DetailSection>
      <DetailSection title={t('customers.address.title')}>
        <DataTable<CustomerNarrowAddress>
          columns={[{
            id: 'address',
            header: t('customers.address.address'),
            cell: ({ row }) => row.original.address,
          }]}
          data={detail.addresses}
          getRowId={(_address, index) => `narrow-address-${index}`}
          pagination={false}
          showSelectedCount={false}
          sortableColumns={[]}
          emptyMessage={t('customers.address.empty')}
        />
      </DetailSection>
    </RecordDrawer>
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
  onChanged,
}: {
  readonly detail: CustomerDetail;
  readonly canUpdate: boolean;
  readonly canViewOrders: boolean;
  readonly canViewLogs: boolean;
  readonly canCreateIncome: boolean;
  readonly canViewContactRecords: boolean;
  readonly canCreateContactRecords: boolean;
  /** RS-CUS-030：添加联系人成功后回读详情。 */
  readonly onChanged: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const [addingContact, setAddingContact] = useState(false);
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
      {/* RS-CUS-022：详细信息按旧系统顺序补显示；RS-CUS-013 补绑定账号的历史记录。 */}
      <DetailSection title={t('customers.info.title')}>
        <DetailFields
          fields={[
            {
              label: t('customers.fields.website'),
              value: detail.website,
              wide: true,
            },
            {
              label: t('customers.fields.companyAddress'),
              value: detail.entity.registeredAddress,
              wide: true,
            },
            { label: t('customers.fields.legalPerson'), value: detail.legalPerson },
            { label: t('customers.fields.legacyAccount'), value: detail.legacyAccount },
            {
              label: t('customers.fields.creditCode'),
              value: detail.entity.unifiedCreditCode,
            },
            {
              label: t('customers.address.title'),
              value:
                detail.addresses.find((address) => address.isDefault)?.address ??
                detail.addresses[0]?.address ??
                null,
              wide: true,
            },
            { label: t('erp.fields.note'), value: detail.note, wide: true },
            { label: t('customers.fields.createdBy'), value: detail.createdBy?.name ?? null },
            {
              label: t('customers.fields.updatedAt'),
              value: formatDateTime(detail.updatedAt, locale),
            },
          ]}
        />
      </DetailSection>
      <DetailSection
        title={t('customers.contacts')}
        actions={
          canUpdate ? (
            <Button
              size='sm'
              variant='outline'
              onClick={() => setAddingContact(true)}
            >
              <PlusIcon aria-hidden='true' />
              {t('customers.contact.add')}
            </Button>
          ) : undefined
        }
      >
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
      {addingContact ? (
        <AddContactDialog
          customerId={detail.id}
          onClose={() => setAddingContact(false)}
          onSaved={onChanged}
        />
      ) : null}
    </RecordDrawer>
  );
}

/**
 * RS-CUS-030：详情联系人小表上方的「添加联系人」。
 *
 * 复用既有 `POST /customers/:id/contacts`，不放宽授权：按钮只在 customers.update 时出现，
 * 端点仍由服务端把关。保存成功后回读详情，联系人小表立即多一行。
 */
function AddContactDialog({
  customerId,
  onClose,
  onSaved,
}: {
  readonly customerId: string;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new CustomersClient(api), [api]);
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [isPrimary, setIsPrimary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [nameError, setNameError] = useState<string>();

  const save = async (): Promise<void> => {
    if (busy) return;
    if (!name.trim()) {
      setNameError(t('erp.form.required'));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await client.addContact(customerId, {
        name: name.trim(),
        title: title.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        isPrimary,
      });
      onSaved();
      onClose();
    } catch (next) {
      setError(errorText(next, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => {
      if (!open) onClose();
    }}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>{t('customers.contact.add')}</DialogTitle>
          <DialogDescription>{t('customers.contact.addDescription')}</DialogDescription>
        </DialogHeader>
        <div className='flex flex-col gap-3'>
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <Field data-invalid={nameError ? true : undefined}>
            <FieldLabel htmlFor='customer-contact-name'>
              {t('erp.fields.name')}
              <span aria-hidden='true' className='text-destructive'>*</span>
            </FieldLabel>
            <Input
              id='customer-contact-name'
              value={name}
              aria-invalid={nameError ? true : undefined}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value);
                setNameError(undefined);
              }}
            />
            {nameError ? <FieldError>{nameError}</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel htmlFor='customer-contact-title'>
              {t('customers.contact.title')}
            </FieldLabel>
            <Input
              id='customer-contact-title'
              value={title}
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor='customer-contact-phone'>{t('erp.fields.phone')}</FieldLabel>
            <Input
              id='customer-contact-phone'
              value={phone}
              disabled={busy}
              onChange={(event) => setPhone(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor='customer-contact-email'>{t('erp.fields.email')}</FieldLabel>
            <Input
              id='customer-contact-email'
              value={email}
              disabled={busy}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <CheckRow
            label={t('customers.contact.setPrimary')}
            checked={isPrimary}
            onCheckedChange={setIsPrimary}
          />
        </div>
        <div className='flex justify-end gap-2'>
          <Button variant='outline' disabled={busy} onClick={onClose}>
            {t('actions.cancel')}
          </Button>
          <PendingButton type='button' busy={busy} action='create' onClick={() => void save()}>
            {t('erp.actions.add')}
          </PendingButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
