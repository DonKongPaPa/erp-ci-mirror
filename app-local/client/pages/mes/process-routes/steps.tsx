import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useParams } from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
import type { EntityPage } from '#components/erp/list-state';
import { errorText } from '#components/erp/messages';
import { FeedbackForm } from '#components/feedback-form';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { RouteChildPage } from '#components/route-child-page';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import { useListData } from '#hooks/use-list-data';

import { MesSettingsClient, type StepRow } from '../client.js';
import { MES_RESOURCE } from '../page-id.js';

/**
 * 工艺流程的工序行：按 stepNo 顺序一行一道工序，可增删、改步骤号与备注。
 * 服务端 W3-1 只登记了 processRouteSteps 表的权限、没有开 HTTP 路由；这里按设计契约
 * 读写 `process-routes/:id/steps`，端点缺失时给一句可读的失败提示，不伪造本地数据。
 */
export default function MesProcessRouteStepsPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const { routeId = '' } = useParams();
  const formId = useId();
  const client = useMemo(() => new MesSettingsClient(api), [api]);
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const pending = view.isPending || maintain.isPending;
  const requestPath = `process-routes/${encodeURIComponent(routeId)}/steps?pageSize=100&page=1`;
  const request = useListData<EntityPage<StepRow>>(requestPath, {
    active: !pending && view.can,
  });
  const [draft, setDraft] = useState<{
    path: string;
    rows: readonly StepRow[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  // 服务端读回来的值就是「已保存」；改动只放在带同一路径键的草稿里，不用 effect 同步。
  const saved: readonly StepRow[] = (request.data?.items ?? []).map((row) => ({
    operationId: row.operationId,
    stepNo: row.stepNo,
    note: row.note ?? '',
  }));
  const rows = draft?.path === requestPath ? draft.rows : saved;
  const write = (next: readonly StepRow[]): void =>
    setDraft({ path: requestPath, rows: next });
  const change = (index: number, patch: Partial<StepRow>): void =>
    write(
      rows.map((row, position) =>
        position === index ? { ...row, ...patch } : row,
      ),
    );
  const add = (): void =>
    write([...rows, { operationId: '', stepNo: rows.length + 1, note: '' }]);
  const remove = (index: number): void =>
    write(rows.filter((_, position) => position !== index));

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy || !maintain.can) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.saveSteps(routeId, rows);
      setDraft(null);
      request.reload();
      toaster.show({
        type: 'success',
        title: t('mesSettings.steps.toasts.saved'),
      });
    } catch (next) {
      setError(errorText(next, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <RouteChildPage>
      <PageContainer>
        <PageHeader
          title={t('mesSettings.steps.title')}
          description={t('mesSettings.steps.description')}
          actions={
            <>
              <Button
                type='button'
                variant='outline'
                disabled={busy || !maintain.can}
                onClick={add}
              >
                <ActionGlyph action='create' />
                {t('mesSettings.steps.actions.add')}
              </Button>
              <PendingButton
                type='submit'
                form={formId}
                busy={busy}
                action='save'
              >
                {t('erp.actions.save')}
              </PendingButton>
            </>
          }
        />
        <FeedbackForm
          id={formId}
          onSubmit={(event) => void onSubmit(event)}
          values={() => rows}
          savedValues={saved}
          className='w-full max-w-3xl'
        >
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {request.error !== undefined ? (
            <Alert variant='destructive'>
              <AlertDescription>
                {t('mesSettings.errors.writeFailed')}
              </AlertDescription>
            </Alert>
          ) : null}
          {!pending && !view.can ? (
            <p role='alert' className='text-sm text-destructive'>
              {t('erp.errors.denied')}
            </p>
          ) : null}
          {rows.length === 0 ? (
            <p role='status' className='text-sm text-muted-foreground'>
              {t('mesSettings.steps.empty')}
            </p>
          ) : (
            <div className='flex flex-col gap-4'>
              {rows.map((row, index) => (
                <div
                  key={`${row.stepNo}-${row.operationId}-${row.note}`}
                  className='grid gap-3 sm:grid-cols-3'
                >
                  <div className='flex flex-col gap-1'>
                    <Label
                      htmlFor={`${formId}-op-${index}`}
                      className='text-sm font-medium'
                    >
                      {t('mesSettings.fields.operationId')}
                    </Label>
                    <Input
                      id={`${formId}-op-${index}`}
                      value={row.operationId}
                      disabled={busy || !maintain.can}
                      aria-label={t('mesSettings.fields.operationIdLine', {
                        n: index + 1,
                      })}
                      onChange={(event) =>
                        change(index, { operationId: event.target.value })
                      }
                    />
                  </div>
                  <div className='flex flex-col gap-1'>
                    <Label
                      htmlFor={`${formId}-step-${index}`}
                      className='text-sm font-medium'
                    >
                      {t('mesSettings.fields.stepNo')}
                    </Label>
                    <Input
                      id={`${formId}-step-${index}`}
                      type='number'
                      value={row.stepNo}
                      disabled={busy || !maintain.can}
                      aria-label={t('mesSettings.fields.stepNoLine', {
                        n: index + 1,
                      })}
                      onChange={(event) =>
                        change(index, { stepNo: Number(event.target.value) })
                      }
                    />
                  </div>
                  <div className='flex flex-col gap-1'>
                    <Label
                      htmlFor={`${formId}-note-${index}`}
                      className='text-sm font-medium'
                    >
                      {t('erp.fields.note')}
                    </Label>
                    <div className='flex items-center gap-2'>
                      <Input
                        id={`${formId}-note-${index}`}
                        value={row.note}
                        disabled={busy || !maintain.can}
                        aria-label={t('mesSettings.fields.noteLine', {
                          n: index + 1,
                        })}
                        onChange={(event) =>
                          change(index, { note: event.target.value })
                        }
                      />
                      <Button
                        type='button'
                        variant='ghost'
                        disabled={busy || !maintain.can}
                        onClick={() => remove(index)}
                      >
                        {t('mesSettings.steps.actions.remove')}
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </FeedbackForm>
      </PageContainer>
    </RouteChildPage>
  );
}
