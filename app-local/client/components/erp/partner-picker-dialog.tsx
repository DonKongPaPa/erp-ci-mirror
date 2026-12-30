/**
 * 往来单位的模态选择器（R-120 ①）：数据源 customers/options 或 suppliers/options，
 * 列编码/名称/状态；右栏按 GET /customers|suppliers/:id 看联系人、电话、地址与（客户的）交货地址。
 */
import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';

import {
  DataSelectDialog,
  type DataSelectColumn,
  type DataSelectPage,
  type DataSelectQuery,
} from './data-select-dialog.js';
import { partyDetailPath, partyOptionsPath } from './party-detail.js';

export interface PartnerOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  /** options 只回在用供应商；注入的当前旧单位才可能带 inactive。 */
  readonly status?: 'active' | 'inactive';
}

interface PartyDetail {
  readonly code?: string;
  readonly name?: string;
  readonly status?: string;
  readonly entity?: {
    readonly name?: string;
    readonly phone?: string | null;
    readonly registeredAddress?: string | null;
  };
  readonly contacts?: readonly {
    readonly name?: string;
    readonly phone?: string | null;
    readonly isPrimary?: boolean;
  }[];
  readonly addresses?: readonly {
    readonly address?: string;
    readonly isDefault?: boolean;
    readonly status?: string;
  }[];
}

function PartnerDetailPanel({
  kind,
  row,
}: {
  readonly kind: 'customer' | 'supplier';
  readonly row: PartnerOption;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly party?: PartyDetail;
    readonly failed?: boolean;
  }>();

  useEffect(() => {
    const key = `${kind}:${row.id}`;
    const controller = new AbortController();
    void api
      .request<PartyDetail>({
        path: partyDetailPath(kind, row.id),
        signal: controller.signal,
      })
      .then((party) => {
        if (!controller.signal.aborted) setLoaded({ key, party });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ key, failed: true });
      });
    return () => controller.abort();
  }, [api, kind, row.id]);

  const current = loaded?.key === `${kind}:${row.id}` ? loaded : undefined;
  const party = current?.party;
  const loading = current === undefined;
  const failed = current?.failed === true;
  const contacts = party?.contacts ?? [];
  const primary = contacts.find((contact) => contact.isPrimary) ?? contacts[0];
  const text = (value: string | null | undefined): string =>
    value === null || value === undefined || value === '' ? '—' : value;
  const addresses = (party?.addresses ?? [])
    .filter((address) => address.status !== 'inactive')
    .sort((left, right) => Number(Boolean(right.isDefault)) - Number(Boolean(left.isDefault)));

  const rows: readonly { readonly key: string; readonly label: string; readonly value: string }[] = [
    {
      key: 'contact',
      label: t('erp.fields.contact'),
      value: text(primary?.name),
    },
    {
      key: 'phone',
      label: t('erp.fields.phone'),
      value: text(primary?.phone ?? party?.entity?.phone),
    },
    {
      key: 'address',
      label: t('erp.fields.address'),
      value: text(party?.entity?.registeredAddress),
    },
  ];

  return (
    <div className='flex flex-col gap-2'>
      <p className='text-sm font-medium'>{`${row.code} ${row.name}`}</p>
      {loading ? (
        <p className='text-xs text-muted-foreground'>{t('erp.pick.detailLoading')}</p>
      ) : null}
      {failed ? (
        <p className='text-xs text-muted-foreground'>{t('erp.pick.detailFailed')}</p>
      ) : null}
      <dl className='flex flex-col gap-2 text-sm'>
        {rows.map((entry) => (
          <div key={entry.key} className='flex flex-col gap-0.5'>
            <dt className='text-xs text-muted-foreground'>{entry.label}</dt>
            <dd className='break-words'>{entry.value}</dd>
          </div>
        ))}
        {kind === 'customer' ? (
          <div className='flex flex-col gap-0.5'>
            <dt className='text-xs text-muted-foreground'>
              {t('erp.pick.deliveryAddress')}
            </dt>
            <dd className='flex flex-col gap-0.5 break-words'>
              {addresses.length === 0 ? (
                '—'
              ) : (
                addresses.map((address) => (
                  <span
                    key={`${address.address ?? ''}\u0000${address.isDefault ? '1' : '0'}\u0000${address.status ?? ''}`}
                  >
                    {address.address}
                    {address.isDefault ? ` (${t('customers.address.default')})` : ''}
                  </span>
                ))
              )}
            </dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}

export function PartnerPickerDialog({
  open,
  onOpenChange,
  kind,
  known,
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kind: 'customer' | 'supplier';
  readonly known?: PartnerOption | null;
  readonly onPick: (partner: PartnerOption) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const fetchPage = useCallback(
    async (
      query: DataSelectQuery,
      signal: AbortSignal,
    ): Promise<DataSelectPage<PartnerOption>> => {
      const search = new URLSearchParams({
        page: String(query.page),
        pageSize: String(query.pageSize),
      });
      if (query.q.trim() !== '') search.set('q', query.q.trim());
      const page = await api.request<{
        readonly items?: readonly PartnerOption[];
        readonly total?: number;
      }>({
        path: `${partyOptionsPath(kind)}?${search.toString()}`,
        signal,
      });
      const items = page.items ?? [];
      const pinned = known ?? null;
      const pinnedMissing =
        query.page === 1 &&
        pinned !== null &&
        !items.some((row) => row.id === pinned.id);
      return {
        items: pinnedMissing ? [pinned, ...items] : items,
        total: page.total ?? items.length,
      };
    },
    [api, kind, known],
  );

  const columns = useMemo<readonly DataSelectColumn<PartnerOption>[]>(
    () => [
      { id: 'code', header: t('erp.fields.code'), cell: (row) => row.code },
      { id: 'name', header: t('erp.fields.name'), cell: (row) => row.name },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: (row) =>
          t(row.status === 'inactive' ? 'erp.status.inactive' : 'erp.status.active'),
      },
    ],
    [t],
  );

  return (
    <DataSelectDialog<PartnerOption>
      open={open}
      onOpenChange={onOpenChange}
      title={t(
        kind === 'supplier'
          ? 'erp.partyPick.titleSupplier'
          : 'erp.partyPick.titleCustomer',
      )}
      columns={columns}
      getRowId={(row) => row.id}
      detail={(row) => <PartnerDetailPanel kind={kind} row={row} />}
      fetchPage={fetchPage}
      searchLabel={t('erp.partyPick.search')}
      emptyMessage={t('erp.archiveSelect.empty')}
      isRowPickable={(row) => row.status !== 'inactive'}
      onPick={onPick}
    />
  );
}
