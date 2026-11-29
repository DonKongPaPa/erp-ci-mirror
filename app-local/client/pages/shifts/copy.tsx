import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useParams } from 'react-router';

import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { useRecord } from '#components/erp/record';

import { ShiftsClient, type Shift } from './client.js';
import { ShiftFormFields, ShiftSourceNotice } from './form.js';
import {
  copyFormOf,
  inputOf,
  shiftFieldErrors,
  validateShiftForm,
} from './model.js';
import { SHIFTS_RESOURCE } from './page-id.js';

interface CopyResult {
  readonly created: Shift;
  /** D-050 之后原子端点保证两步都成；保留这个形状，提示口径不变。 */
  readonly deactivated: boolean;
}

/**
 * 复制新建并停用旧的（`/shifts/:shiftId/copy`）：改时间的唯一办法。
 * D-050：改走服务端的一条原子端点，建新的与停用旧的在同一事务里完成；任一步失败
 * 两条都不留下，页面按整件事失败处理，不会再出现「新班次已建好，旧班次没能停用」。
 */
export default function ShiftCopyPage(): ReactElement {
  const { shiftId = '' } = useParams();
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new ShiftsClient(api), [api]);
  const manage = useCan({ resource: SHIFTS_RESOURCE, action: 'manage' });
  const record = useRecord<Shift>(
    `shifts/${encodeURIComponent(shiftId)}`,
    manage.can,
  );
  const title = t('shifts.form.copyTitle');
  return (
    <FormRoute title={title} pending={manage.isPending} allowed={manage.can}>
      <RecordRoute title={title} record={record}>
        {(old) => (
          <FormDialog
            key={old.id}
            title={title}
            description={t('shifts.form.copyDescription', {
              title: old.title,
              code: old.id,
            })}
            submitLabel={t('shifts.form.copySubmit')}
            initialValues={copyFormOf(old)}
            validate={(values) => validateShiftForm(values, t, true)}
            fieldErrors={shiftFieldErrors}
            blockSubmitOn={['id']}
            save={async (values): Promise<CopyResult> => {
              const created = await client.copyAndDeactivate(
                old.id,
                inputOf(values),
              );
              return { created, deactivated: true };
            }}
            onSuccess={({ deactivated }) =>
              toaster.show(
                deactivated
                  ? {
                      type: 'success',
                      title: t('shifts.copiedToast', { name: old.title }),
                    }
                  : { type: 'warning', title: t('shifts.copyPartialToast') },
              )
            }
          >
            {(form) => (
              <div className='flex flex-col gap-4'>
                <ShiftSourceNotice shift={old} />
                <ShiftFormFields form={form} mode='copy' />
              </div>
            )}
          </FormDialog>
        )}
      </RecordRoute>
    </FormRoute>
  );
}
