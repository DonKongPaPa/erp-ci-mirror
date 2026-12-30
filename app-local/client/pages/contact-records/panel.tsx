import { useApiClient, useSubmission, useToaster } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { DatePicker } from '#components/date-picker';
import { useListData } from '#hooks/use-list-data';
import type { EntityPage } from '#components/erp/list-state';
import { useEntityList } from '#components/erp/list-state';
import { FormSelect } from '../items/form-parts.js';
import { PendingButton } from '#components/pending-button';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';

import type { ContactRecordRow } from './client.js';
import { ContactRecordsClient } from './client.js';
import { formatDateTime } from '../stock/format.js';

const DASH = <span className='text-muted-foreground'>—</span>;

const localInputValue = (date: Date): string =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);

const isoOf = (value: string): string | null => {
  if (value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** 联系时间 = 应用级 DatePicker 选日期 + 原生 time 输入选时刻，在组件边界合成一个本地日期时间串。 */
function DateTimeField({
  label,
  date,
  time,
  onDate,
  onTime,
}: {
  readonly label: string;
  readonly date: string;
  readonly time: string;
  readonly onDate: (value: string) => void;
  readonly onTime: (value: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <div className='flex flex-col gap-1 text-sm'>
      <span className='font-medium'>{label}</span>
      <div className='flex items-stretch gap-2'>
        <DatePicker
          ariaLabel={`${label} ${t('contactRecords.fields.date')}`}
          value={date}
          onChange={onDate}
          className='min-w-0 flex-1'
        />
        <Input
          type='time'
          aria-label={`${label} ${t('contactRecords.fields.time')}`}
          value={time}
          onChange={(event) => onTime(event.target.value)}
          className='w-32'
        />
      </div>
    </div>
  );
}

interface DictEntry {
  readonly code: string;
  readonly name: string;
  readonly status: 'active' | 'inactive';
}

/**
 * 客户详情的「联系记录」页签：分页倒序列表 + 有 create 动作时显示的新增表单。
 * 列表走地址栏分页，新增成功后就地重取第一页。
 */
export function ContactRecordsPanel({
  customerId,
  canCreate,
  onCreated,
}: {
  readonly customerId: string;
  readonly canCreate: boolean;
  /** 弹层等复用方在保存成功后回读外层列表（如客户列表的最近联系时间列）。 */
  readonly onCreated?: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new ContactRecordsClient(api), [api]);
  const list = useEntityList<ContactRecordRow>({
    path: `customers/${encodeURIComponent(customerId)}/contact-records`,
    searchable: false,
  });
  const methods = useListData<EntityPage<DictEntry>>(
    'biz-dict/entries?dictType=contact_method&pageSize=100',
    { active: canCreate },
  );
  const [contactDate, setContactDate] = useState(
    () => localInputValue(new Date()).slice(0, 10),
  );
  const [contactTime, setContactTime] = useState(
    () => localInputValue(new Date()).slice(11, 16),
  );
  const [nextDate, setNextDate] = useState('');
  const [nextTime, setNextTime] = useState('');
  // 日期 + 时刻在组件边界合成一个本地日期时间串；没选日期就是空。
  const localOf = (date: string, time: string): string =>
    date === '' ? '' : `${date}T${time === '' ? '00:00' : time}`;
  const [methodCode, setMethodCode] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  // 幂等键由 useSubmission 生成并保管：重试沿用同一把键，服务端按它去重。
  const submission = useSubmission();

  const methodOptions = [
    { value: '', label: t('contactRecords.form.noMethod') },
    ...(methods.data?.items ?? [])
      .filter((entry) => entry.status === 'active')
      .map((entry) => ({ value: entry.code, label: entry.name })),
  ];

  const columns = useMemo<ColumnDef<ContactRecordRow>[]>(() => [
    {
      id: 'contactAt',
      header: t('contactRecords.fields.contactAt'),
      cell: ({ row }) => formatDateTime(row.original.contactAt, locale),
    },
    {
      id: 'nextContactAt',
      header: t('contactRecords.fields.nextContactAt'),
      cell: ({ row }) => row.original.nextContactAt === null
        ? DASH
        : formatDateTime(row.original.nextContactAt, locale),
    },
    {
      id: 'methodCode',
      header: t('contactRecords.fields.methodCode'),
      cell: ({ row }) => row.original.methodCode ?? DASH,
    },
    {
      id: 'contactPerson',
      header: t('contactRecords.fields.contactPerson'),
      cell: ({ row }) => row.original.contactPerson ?? DASH,
    },
    {
      id: 'content',
      header: t('contactRecords.fields.content'),
      cell: ({ row }) => row.original.content,
    },
    {
      id: 'addUser',
      header: t('contactRecords.fields.addUser'),
      cell: ({ row }) => row.original.addUserName ?? DASH,
    },
  ], [t, locale]);

  const submit = async (): Promise<void> => {
    const instant = isoOf(localOf(contactDate, contactTime));
    if (instant === null) {
      setError(t('contactRecords.form.contactAtRequired'));
      return;
    }
    if (content.trim() === '') {
      setError(t('contactRecords.form.contentRequired'));
      return;
    }
    setError('');
    // 整个表单作为幂等输入：首次已落库但响应丢失后，用户改内容重试也不会被当成同一笔。
    const input = {
      contactAt: instant,
      nextContactAt: localOf(nextDate, nextTime) === '' ? null : isoOf(localOf(nextDate, nextTime)),
      methodCode: methodCode === '' ? null : methodCode,
      contactPerson: contactPerson.trim() === '' ? null : contactPerson.trim(),
      content: content.trim(),
    };
    try {
      const outcome = await submission.run(
        input,
        (key, _signal, snapshot) => client.create(customerId, snapshot, key),
      );
      if (outcome === undefined) return;
      setContent('');
      setContactPerson('');
      setNextDate('');
      setNextTime('');
      list.reload();
      onCreated?.();
      toaster.show({ type: 'success', title: t('contactRecords.form.createdToast') });
    } catch {
      setError(t('contactRecords.form.failed'));
    }
  };

  const skeleton = list.skeleton;
  return (
    <div className='flex flex-col gap-4'>
      {canCreate ? (
        <div className='flex flex-col gap-2 rounded-lg border p-3'>
          <div className='grid gap-2 sm:grid-cols-2'>
            <DateTimeField
              label={t('contactRecords.fields.contactAt')}
              date={contactDate}
              time={contactTime}
              onDate={setContactDate}
              onTime={setContactTime}
            />
            <DateTimeField
              label={t('contactRecords.fields.nextContactAt')}
              date={nextDate}
              time={nextTime}
              onDate={setNextDate}
              onTime={setNextTime}
            />
            <FormSelect
              id='contact-record-method'
              invalid={false}
              ariaLabel={t('contactRecords.fields.methodCode')}
              value={methodCode}
              options={methodOptions}
              onChange={setMethodCode}
            />
            <Input
              aria-label={t('contactRecords.fields.contactPerson')}
              placeholder={t('contactRecords.fields.contactPerson')}
              value={contactPerson}
              onChange={(event) => setContactPerson(event.target.value)}
            />
          </div>
          <Textarea
            aria-label={t('contactRecords.fields.content')}
            placeholder={t('contactRecords.fields.content')}
            value={content}
            onChange={(event) => setContent(event.target.value)}
          />
          {error === '' ? null : <p role='alert' className='text-sm text-destructive'>{error}</p>}
          <div>
            <PendingButton
              type='button'
              busy={submission.submitting}
              onClick={() => void submit()}
            >
              {t('contactRecords.form.add')}
            </PendingButton>
          </div>
        </div>
      ) : null}
      <DataTable<ContactRecordRow>
        columns={
          skeleton
            ? columns
            : columns
        }
        data={skeleton ? [] : list.rows}
        getRowId={(row) => row.id}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        pageSize={20}
        sortableColumns={list.sortableColumns}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={skeleton ? undefined : list.listState}
        onRetry={list.reload}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('contactRecords.empty')}
      />
    </div>
  );
}
