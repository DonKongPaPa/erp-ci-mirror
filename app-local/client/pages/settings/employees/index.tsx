import { ApiClientError, resolveAssetUrl, useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { Link } from 'react-router';
import {
  useId,
  useMemo,
  useState,
  type ReactElement,
} from 'react';

import { DataTable } from '#components/data-table';
import { ListPage } from '#components/erp/list-page';
import { RowActions } from '#components/row-actions';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import { RadioGroup, RadioGroupItem } from '#components/ui/radio-group';

import { useSettingsData } from '../hooks.js';
import {
  EmployeesClient,
  type EmployeeRow,
} from './client.js';
import { employeeColumns } from './columns.js';
import {
  DetailDialog,
  HireDialog,
  LeaveDialog,
  LinkDialog,
  RehireDialog,
  TransferDialog,
} from './dialogs.js';
import { employeeMessage, rejectionReasons } from './messages.js';
import {
  EMPLOYEE_CELL_CLASS,
  employeeLabel,
} from './model.js';
import { EMPLOYEES_RESOURCE } from './page-id.js';

type Dialog = 'detail' | 'hire' | 'link' | 'transfer' | 'leave' | 'rehire' | null;

interface EmployeeListResult {
  readonly data: readonly EmployeeRow[];
  readonly meta?: { readonly total: number; readonly page: number; readonly pageSize: number };
}

/**
 * R-011 员工管理页：列表独占全宽，岗位与职级字典搬到独立子页。邮箱不进页面。
 * 宽表用标准 DataTable——它的 Table 自带 overflow-x-auto，列在自己的容器里横向滚动，
 * 不再把九列挤进窄容器里逐列省略号（前端规范第 12、16、17、35 条）。
 */
export default function EmployeesPage(): ReactElement {
  const activeScopeId = useId();
  const allScopeId = useId();
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new EmployeesClient(api), [api]);
  const view = useCan({ resource: EMPLOYEES_RESOURCE, action: 'view' });
  const manage = useCan({ resource: EMPLOYEES_RESOURCE, action: 'manage' });
  // RS-SET-002：导入工具仍是 root 专用（页面授权 imports 不写进业务角色）；
  // 与它同一口径地显示员工页的「批量导入」「下载模板」，避免给没有导入权限的人无效入口。
  const importer = useCan({
    resource: { type: 'page', id: 'imports' },
    action: 'access',
  });
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<'active' | 'all'>('active');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [active, setActive] = useState<EmployeeRow | undefined>();

  const query = new URLSearchParams({ page: '1', pageSize: '20' });
  if (scope === 'active') query.set('status', 'active');
  if (q.trim()) query.set('q', q.trim());
  const identity = query.toString();
  const list = useSettingsData<EmployeeListResult>(`employees?${identity}`, {
    keepPreviousData: true,
    active: view.can,
  });
  const rows = list.data?.data ?? [];

  const done = (message: string) => {
    setDialog(null);
    setActive(undefined);
    toaster.show({ type: 'success', title: message });
    list.reload();
  };

  // 列定义照 columns.ts 的模块级顺序；状态列的两个值是文案键，显示时翻成当前语言。
  const columns = useMemo<ColumnDef<EmployeeRow>[]>(() => {
    const data = employeeColumns().map((column) => ({
      id: column.id,
      header: t(column.headerKey),
      cell: ({ row }: { row: { original: EmployeeRow } }) => {
        const raw = column.value(row.original);
        const value =
          raw === 'employees.active'
            ? t('employees.active')
            : raw === 'employees.left'
              ? t('employees.left')
              : raw === 'employees.loginEnabled'
                ? t('employees.loginEnabled')
                : raw === 'employees.loginDisabled'
                  ? t('employees.loginDisabled')
                  : (raw ?? '—');
        return <span className={EMPLOYEE_CELL_CLASS} title={value}>{value}</span>;
      },
    }));
    const actions: ColumnDef<EmployeeRow> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('employees.actions')}</span>,
      cell: ({ row }) => (
        <span data-testid='employee-actions' className='flex justify-end'>
          <RowActions
            label={t('settings.actionsFor', { name: employeeLabel(row.original) })}
            actions={[
              {
                key: 'details',
                label: t('employees.details'),
                onClick: () => {
                  setActive(row.original);
                  setDialog('detail');
                },
              },
              manage.can && {
                key: 'transfer',
                label: t('employees.transfer'),
                onClick: () => {
                  setActive(row.original);
                  setDialog('transfer');
                },
              },
              manage.can &&
                (row.original.status === 'active'
                  ? {
                      key: 'leave',
                      label: t('employees.leave'),
                      onClick: () => {
                        setActive(row.original);
                        setDialog('leave');
                      },
                    }
                  : {
                      key: 'rehire',
                      label: t('employees.rehire'),
                      onClick: () => {
                        setActive(row.original);
                        setDialog('rehire');
                      },
                    }),
            ]}
          />
        </span>
      ),
    };
    return [...data, actions];
  }, [t, manage.can]);

  let body: ReactElement;
  if (view.isPending) {
    body = (
      <div role='status' aria-busy='true' className='grid gap-2'>
        <span className='sr-only'>{t('employees.search')}</span>
      </div>
    );
  } else if (!view.can) {
    body = (
      <Alert variant='destructive'>
        <AlertDescription>{t('employees.noView')}</AlertDescription>
      </Alert>
    );
  } else {
    body = (
      <div className='flex flex-col gap-4'>
        {list.error ? (
          <Alert variant='destructive'>
            <AlertDescription>
              {t(employeeMessage(list.error).key, employeeMessage(list.error).values)}
              {rejectionReasons(list.error).map((reason) => (
                <span key={reason} className='block'>{reason}</span>
              ))}
              <Button variant='outline' size='sm' onClick={list.reload}>
                {t('employees.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        <div data-testid='employee-list'>
          <DataTable<EmployeeRow>
            columns={columns}
            data={rows}
            getRowId={(row) => row.userId}
            pagination={false}
            loading={list.loading}
            loadingIdentity={identity}
            listState={
              list.error
                ? list.error instanceof ApiClientError && list.error.status === 403
                  ? 'forbidden'
                  : 'failed'
                : undefined
            }
            onRetry={list.reload}
            emptyMessage={t('employees.empty')}
            search={
              <Input
                id='employees-search'
                type='search'
                aria-label={t('employees.search')}
                value={q}
                onChange={(event) => setQ(event.target.value)}
                placeholder={t('employees.searchPlaceholder')}
              />
            }
            toolbar={() => (
              <>
                <RadioGroup
                  value={scope}
                  onValueChange={(value) => setScope(value === 'all' ? 'all' : 'active')}
                  className='flex gap-4'
                >
                  <span className='flex items-center gap-2 text-sm'>
                    <RadioGroupItem id={activeScopeId} value='active' aria-label={t('employees.activeOnly')} />
                    <Label htmlFor={activeScopeId}>{t('employees.activeOnly')}</Label>
                  </span>
                  <span className='flex items-center gap-2 text-sm'>
                    <RadioGroupItem id={allScopeId} value='all' aria-label={t('employees.includeLeft')} />
                    <Label htmlFor={allScopeId}>{t('employees.includeLeft')}</Label>
                  </span>
                </RadioGroup>
                {manage.can ? (
                  <div className='ml-auto flex flex-wrap gap-2'>
                    <Button size='sm' onClick={() => setDialog('hire')}>
                      {t('employees.hire')}
                    </Button>
                    <Button size='sm' variant='outline' onClick={() => setDialog('link')}>
                      {t('employees.link')}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          />
        </div>
      </div>
    );
  }

  return (
    <ListPage
      title={t('settings.employees')}
      description={t('settings.employeesDescription')}
      actions={
        <>
          {importer.can ? (
            <>
              <Button
                size='sm'
                variant='outline'
                nativeButton={false}
                render={<Link to='/settings/imports?kind=staff' />}
              >
                {t('employees.batchImport')}
              </Button>
              <Button
                size='sm'
                variant='outline'
                nativeButton={false}
                render={
                  <a
                    href={resolveAssetUrl('/import-samples/staff.csv')}
                    download='staff.csv'
                    aria-label={t('employees.downloadTemplate')}
                  />
                }
              >
                {t('employees.downloadTemplate')}
              </Button>
            </>
          ) : null}
          <Button
            size='sm'
            variant='outline'
            nativeButton={false}
            render={<Link to='dictionaries' />}
          >
            {t('employees.dictionaries')}
          </Button>
        </>
      }
    >
      {body}
      {dialog === 'detail' && active ? (
        <DetailDialog client={client} row={active} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'hire' ? (
        <HireDialog
          client={client}
          onClose={() => setDialog(null)}
          onDone={() => done(t('employees.hired'))}
        />
      ) : null}
      {dialog === 'link' ? (
        <LinkDialog
          client={client}
          onClose={() => setDialog(null)}
          onDone={() => done(t('employees.linked'))}
        />
      ) : null}
      {dialog === 'transfer' && active ? (
        <TransferDialog
          client={client}
          row={active}
          onClose={() => setDialog(null)}
          onDone={() => done(t('employees.transferred'))}
        />
      ) : null}
      {dialog === 'leave' && active ? (
        <LeaveDialog
          client={client}
          row={active}
          onClose={() => setDialog(null)}
          onDone={() => done(t('employees.leftToast'))}
        />
      ) : null}
      {dialog === 'rehire' && active ? (
        <RehireDialog
          client={client}
          row={active}
          onClose={() => setDialog(null)}
          onDone={() => done(t('employees.rehired'))}
        />
      ) : null}
    </ListPage>
  );
}
