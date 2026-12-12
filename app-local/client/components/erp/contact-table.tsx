import { useTranslation } from '@nocobase/i18n/client';
import { Trash2Icon } from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';

import { DictSelect } from '#components/erp/dict-select';
import { CheckRow, type FieldErrors } from '#components/erp/form-dialog';
import { type FormOption } from '#components/erp/form-select';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Input } from '#components/ui/input';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table';

/**
 * 客户表单与供应商表单共用的联系人小表（P0）。旧系统是一张带列头的小表：
 * 主联系人 | 姓名* | 联系电话 | 电子邮箱 | 社媒类型 | 社媒账号 | 部门 | 职务 | 决策角色 | 操作。
 * 窄屏（< sm）退化为卡片，每个字段前带可见标签；两种形态的控件都有同样的无障碍名称。
 */
export interface ContactRowValue {
  readonly key: string;
  /** 服务端已有这一行时有值；新行没有。 */
  readonly id?: string;
  readonly name: string;
  readonly title: string;
  readonly phone: string;
  readonly email: string;
  readonly isPrimary: boolean;
  readonly socialMediaType: string;
  readonly socialAccount: string;
  readonly department: string;
  readonly decisionRole: string;
}

export type ContactField = Exclude<keyof ContactRowValue, 'key'>;

/** jsdom 里没有布局：测试按 matchMedia 的查询串 stub 断点。 */
const NARROW_QUERY = '(max-width: 639px)';

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(NARROW_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(NARROW_QUERY);
    const update = (): void => setNarrow(media.matches);
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  return narrow;
}

export function ContactTable({
  rows,
  errors,
  onChange,
  onRemove,
  socialMediaOptions,
  decisionRoleOptions,
}: {
  readonly rows: readonly ContactRowValue[];
  readonly errors: FieldErrors;
  readonly onChange: (next: readonly ContactRowValue[]) => void;
  readonly onRemove: (row: ContactRowValue, index: number) => void;
  readonly socialMediaOptions: readonly FormOption[];
  readonly decisionRoleOptions: readonly FormOption[];
}): ReactElement {
  const { t } = useTranslation();
  const narrow = useNarrow();
  const update = (
    index: number,
    field: ContactField,
    value: string | boolean,
  ): void => {
    onChange(
      rows.map((row, position) =>
        position === index ? { ...row, [field]: value } : row,
      ),
    );
  };
  const nameError = (row: ContactRowValue): string | undefined =>
    errors[`contacts.${row.key}.name`];
  const removeLabel = (index: number): string =>
    `${t('erp.contactColumns.remove')} ${index + 1}`;
  const primaryLabel = (index: number): string =>
    `${t('erp.contactColumns.setPrimary')} ${index + 1}`;

  if (narrow) {
    return (
      <div className='flex flex-col gap-3'>
        {rows.map((row, index) => (
          <div
            key={row.key}
            role='group'
            aria-label={`${t('erp.contactColumns.card')} ${index + 1}`}
            className='flex flex-col gap-3 rounded-lg border p-3'
          >
            <div className='flex items-center justify-between gap-2'>
              <CheckRow
                label={t('erp.contactColumns.primary')}
                checked={row.isPrimary}
                onCheckedChange={(checked) => update(index, 'isPrimary', checked)}
              />
              <Button
                type='button'
                variant='ghost'
                size='sm'
                aria-label={removeLabel(index)}
                onClick={() => onRemove(row, index)}
              >
                <Trash2Icon aria-hidden='true' />
              </Button>
            </div>
            <div className='flex flex-col gap-1'>
              <span className='inline-flex items-center gap-1 text-sm font-medium'>
                <span>{t('erp.contactColumns.name')}</span>
                <span aria-hidden='true' className='text-destructive'>*</span>
              </span>
              <Input
                aria-label={`${t('erp.contactColumns.name')} ${index + 1}`}
                aria-invalid={nameError(row) !== undefined}
                value={row.name}
                onChange={(event) => update(index, 'name', event.target.value)}
              />
              {nameError(row) ? (
                <p className='text-xs text-destructive'>{nameError(row)}</p>
              ) : null}
            </div>
            <div className='grid grid-cols-2 gap-2'>
              <div className='flex min-w-0 flex-col gap-1'>
                <span className='text-sm font-medium'>
                  {t('erp.contactColumns.phone')}
                </span>
                <Input
                  aria-label={`${t('erp.contactColumns.phone')} ${index + 1}`}
                  value={row.phone}
                  onChange={(event) => update(index, 'phone', event.target.value)}
                />
              </div>
              <div className='flex min-w-0 flex-col gap-1'>
                <span className='text-sm font-medium'>
                  {t('erp.contactColumns.email')}
                </span>
                <Input
                  aria-label={`${t('erp.contactColumns.email')} ${index + 1}`}
                  value={row.email}
                  onChange={(event) => update(index, 'email', event.target.value)}
                />
              </div>
              <div className='flex min-w-0 flex-col gap-1'>
                <span className='text-sm font-medium'>
                  {t('erp.contactColumns.socialMediaType')}
                </span>
                <DictSelect
                  id={`contact-social-${row.key}`}
                  invalid={false}
                  ariaLabel={`${t('erp.contactColumns.socialMediaType')} ${index + 1}`}
                  value={row.socialMediaType}
                  options={socialMediaOptions}
                  dictType='social_media_type'
                  onChange={(next) => update(index, 'socialMediaType', next)}
                />
              </div>
              <div className='flex min-w-0 flex-col gap-1'>
                <span className='text-sm font-medium'>
                  {t('erp.contactColumns.socialAccount')}
                </span>
                <Input
                  aria-label={`${t('erp.contactColumns.socialAccount')} ${index + 1}`}
                  value={row.socialAccount}
                  onChange={(event) => update(index, 'socialAccount', event.target.value)}
                />
              </div>
              <div className='flex min-w-0 flex-col gap-1'>
                <span className='text-sm font-medium'>
                  {t('erp.contactColumns.department')}
                </span>
                <Input
                  aria-label={`${t('erp.contactColumns.department')} ${index + 1}`}
                  value={row.department}
                  onChange={(event) => update(index, 'department', event.target.value)}
                />
              </div>
              <div className='flex min-w-0 flex-col gap-1'>
                <span className='text-sm font-medium'>
                  {t('erp.contactColumns.title')}
                </span>
                <Input
                  aria-label={`${t('erp.contactColumns.title')} ${index + 1}`}
                  value={row.title}
                  onChange={(event) => update(index, 'title', event.target.value)}
                />
              </div>
              <div className='flex min-w-0 flex-col gap-1'>
                <span className='text-sm font-medium'>
                  {t('erp.contactColumns.decisionRole')}
                </span>
                <DictSelect
                  id={`contact-role-${row.key}`}
                  invalid={false}
                  ariaLabel={`${t('erp.contactColumns.decisionRole')} ${index + 1}`}
                  value={row.decisionRole}
                  options={decisionRoleOptions}
                  dictType='decision_role'
                  onChange={(next) => update(index, 'decisionRole', next)}
                />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <Table>
      <TableCaption className='sr-only'>{t('erp.contactColumns.card')}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope='col' className='w-20'>
            {t('erp.contactColumns.primary')}
          </TableHead>
          <TableHead scope='col'>
            <span className='inline-flex items-center gap-1'>
              <span>{t('erp.contactColumns.name')}</span>
              <span aria-hidden='true' className='text-destructive'>*</span>
            </span>
          </TableHead>
          <TableHead scope='col'>{t('erp.contactColumns.phone')}</TableHead>
          <TableHead scope='col'>{t('erp.contactColumns.email')}</TableHead>
          <TableHead scope='col'>{t('erp.contactColumns.socialMediaType')}</TableHead>
          <TableHead scope='col'>{t('erp.contactColumns.socialAccount')}</TableHead>
          <TableHead scope='col'>{t('erp.contactColumns.department')}</TableHead>
          <TableHead scope='col'>{t('erp.contactColumns.title')}</TableHead>
          <TableHead scope='col'>{t('erp.contactColumns.decisionRole')}</TableHead>
          <TableHead scope='col' className='w-12'>
            {t('erp.contactColumns.actions')}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, index) => (
          <TableRow key={row.key}>
            <TableCell>
              <Checkbox
                aria-label={primaryLabel(index)}
                checked={row.isPrimary}
                onCheckedChange={(checked) => update(index, 'isPrimary', checked === true)}
              />
            </TableCell>
            <TableCell className='align-top'>
              <Input
                className='min-w-28'
                aria-label={`${t('erp.contactColumns.name')} ${index + 1}`}
                aria-invalid={nameError(row) !== undefined}
                value={row.name}
                onChange={(event) => update(index, 'name', event.target.value)}
              />
              {nameError(row) ? (
                <p className='mt-1 text-xs text-destructive'>{nameError(row)}</p>
              ) : null}
            </TableCell>
            <TableCell className='align-top'>
              <Input
                className='min-w-24'
                aria-label={`${t('erp.contactColumns.phone')} ${index + 1}`}
                value={row.phone}
                onChange={(event) => update(index, 'phone', event.target.value)}
              />
            </TableCell>
            <TableCell className='align-top'>
              <Input
                className='min-w-32'
                aria-label={`${t('erp.contactColumns.email')} ${index + 1}`}
                value={row.email}
                onChange={(event) => update(index, 'email', event.target.value)}
              />
            </TableCell>
            <TableCell className='align-top'>
              <DictSelect
                id={`contact-social-${row.key}`}
                invalid={false}
                ariaLabel={`${t('erp.contactColumns.socialMediaType')} ${index + 1}`}
                value={row.socialMediaType}
                options={socialMediaOptions}
                dictType='social_media_type'
                className='min-w-28'
                onChange={(next) => update(index, 'socialMediaType', next)}
              />
            </TableCell>
            <TableCell className='align-top'>
              <Input
                className='min-w-28'
                aria-label={`${t('erp.contactColumns.socialAccount')} ${index + 1}`}
                value={row.socialAccount}
                onChange={(event) => update(index, 'socialAccount', event.target.value)}
              />
            </TableCell>
            <TableCell className='align-top'>
              <Input
                className='min-w-24'
                aria-label={`${t('erp.contactColumns.department')} ${index + 1}`}
                value={row.department}
                onChange={(event) => update(index, 'department', event.target.value)}
              />
            </TableCell>
            <TableCell className='align-top'>
              <Input
                className='min-w-20'
                aria-label={`${t('erp.contactColumns.title')} ${index + 1}`}
                value={row.title}
                onChange={(event) => update(index, 'title', event.target.value)}
              />
            </TableCell>
            <TableCell className='align-top'>
              <DictSelect
                id={`contact-role-${row.key}`}
                invalid={false}
                ariaLabel={`${t('erp.contactColumns.decisionRole')} ${index + 1}`}
                value={row.decisionRole}
                options={decisionRoleOptions}
                dictType='decision_role'
                className='min-w-28'
                onChange={(next) => update(index, 'decisionRole', next)}
              />
            </TableCell>
            <TableCell className='align-top'>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                aria-label={removeLabel(index)}
                onClick={() => onRemove(row, index)}
              >
                <Trash2Icon aria-hidden='true' />
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
