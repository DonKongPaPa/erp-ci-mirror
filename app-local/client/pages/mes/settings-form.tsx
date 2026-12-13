import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useLocation, useParams } from 'react-router';

import { ItemSearchSelect } from '#components/erp/item-search-select';
import type { EntityPage } from '#components/erp/list-state';
import { FormDialog, FormField, FormGrid } from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { PersonSelect } from '#components/erp/person-select';
import { archiveSelectLabels as selectLabels, personSelectLabels } from '#components/erp/select-labels';
import { WorkCenterSelect } from '#components/erp/work-center-select';
import { useListData } from '#hooks/use-list-data';
import { Input } from '#components/ui/input';
import { Switch } from '#components/ui/switch';

import { MesSettingsClient, type SettingsRow } from './client.js';
import {
  EMPTY_MES_FORM,
  mesCreateInput,
  mesFormOf,
  mesUpdateInput,
  mesWriteError,
  validateMesForm,
  type MesFormValues,
} from './model.js';
import {
  MES_ENDPOINTS,
  MES_OPERATION_LIMITS,
  MES_OPERATION_SWITCHES,
  MES_RESOURCE,
  type MesCrudKind,
} from './page-id.js';

/**
 * 四个设置的新建与编辑对话框。新建只送各端点的建列；编辑只送名称、排序、开关与停用，
 * code / docNo 不出现。停用被引用的工序会把 422 翻成本地化的一句话。
 */
export function MesSettingsForm({
  kind,
  editing,
}: {
  readonly kind: MesCrudKind;
  readonly editing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const { entryId = '' } = useParams();
  const client = useMemo(() => new MesSettingsClient(api), [api]);
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const pending = view.isPending || maintain.isPending;
  const state = location.state as { entry?: SettingsRow } | null | undefined;
  const listed = state?.entry?.id === entryId ? state.entry : undefined;
  const needFetch = editing && listed === undefined && !pending && view.can;
  const listPath = `${MES_ENDPOINTS[kind]}?active=all&pageSize=100&page=1`;
  const fetched = useListData<EntityPage<SettingsRow>>(listPath, {
    active: needFetch,
  });
  const row =
    listed ??
    (needFetch
      ? [...(fetched.data?.items ?? [])].find((item) => item.id === entryId)
      : undefined);
  const title = t(
    `mesSettings.${kind}.form.${editing ? 'editTitle' : 'newTitle'}`,
  );

  return (
    <FormRoute title={title} pending={pending} allowed={maintain.can}>
      <RecordRoute
        title={title}
        record={{
          data: editing ? row : ({} as SettingsRow),
          loading: editing && row === undefined,
          error: needFetch ? fetched.error : undefined,
        }}
      >
        {(record) => (
          <FormDialog<MesFormValues, SettingsRow>
            key={editing ? `${record.id}-${record.updatedAt ?? ''}` : 'new'}
            title={title}
            description={t(`mesSettings.${kind}.form.description`)}
            submitLabel={t(editing ? 'erp.actions.save' : 'erp.actions.create')}
            action={editing ? 'save' : 'create'}
            initialValues={editing ? mesFormOf(record) : EMPTY_MES_FORM}
            validate={(values) => validateMesForm(kind, values, editing, t)}
            save={async (values) => {
              try {
                return editing
                  ? await client.update(
                      kind,
                      record.id,
                      mesUpdateInput(kind, values),
                    )
                  : await client.create(kind, mesCreateInput(kind, values));
              } catch (error) {
                throw mesWriteError(error, t);
              }
            }}
            onSuccess={(saved) =>
              toaster.show({
                type: 'success',
                title: t(
                  editing
                    ? 'mesSettings.toasts.saved'
                    : 'mesSettings.toasts.created',
                  { name: saved.name },
                ),
              })
            }
          >
            {(form) => {
              const set = form.set;
              return (
                <FormGrid>
                  {!editing &&
                  (kind === 'workCenters' || kind === 'operations') ? (
                    <FormField
                      name='code'
                      label={t('erp.fields.code')}
                      required
                    >
                      {(id, invalid) => (
                        <Input
                          id={id}
                          value={form.values.code}
                          aria-invalid={invalid || undefined}
                          onChange={(event) => set('code', event.target.value)}
                        />
                      )}
                    </FormField>
                  ) : null}
                  <FormField name='name' label={t('erp.fields.name')} required>
                    {(id, invalid) => (
                      <Input
                        id={id}
                        value={form.values.name}
                        aria-invalid={invalid || undefined}
                        onChange={(event) => set('name', event.target.value)}
                      />
                    )}
                  </FormField>
                  {kind === 'workCenters' ? (
                    <>
                      <FormField
                        name='managerUserId'
                        label={t('mesSettings.fields.manager')}
                      >
                        {(id) => (
                          <PersonSelect
                            id={id}
                            value={form.values.managerUserId}
                            onChange={(value) => set('managerUserId', value)}
                            // D-148：负责人姓名来自读端点的 managerName，不为此发选人请求。
                            selected={
                              editing &&
                              record.managerUserId &&
                              record.managerName
                                ? {
                                    userId: record.managerUserId,
                                    name: record.managerName,
                                  }
                                : null
                            }
                            labels={personSelectLabels(t, t('mesSettings.fields.manager'))}
                          />
                        )}
                      </FormField>
                      <FormField
                        name='workerCount'
                        label={t('mesSettings.fields.workerCount')}
                      >
                        {(id) => (
                          <Input
                            id={id}
                            type='number'
                            value={form.values.workerCount}
                            onChange={(event) =>
                              set('workerCount', event.target.value)
                            }
                          />
                        )}
                      </FormField>
                    </>
                  ) : null}
                  {kind === 'operations' ? (
                    <>
                      <FormField
                        name='defaultWorkCenterId'
                        label={t('mesSettings.fields.defaultWorkCenter')}
                      >
                        {(id) => (
                          <WorkCenterSelect
                            id={id}
                            value={form.values.defaultWorkCenterId}
                            onChange={(value) => set('defaultWorkCenterId', value)}
                            labels={selectLabels(t, t('mesSettings.fields.defaultWorkCenter'))}
                          />
                        )}
                      </FormField>
                      <FormField
                        name='sortOrder'
                        label={t('erp.fields.sortOrder')}
                      >
                        {(id) => (
                          <Input
                            id={id}
                            type='number'
                            value={form.values.sortOrder}
                            onChange={(event) =>
                              set('sortOrder', event.target.value)
                            }
                          />
                        )}
                      </FormField>
                      <FormField
                        name='unitHourlyCapacity'
                        label={t('mesSettings.fields.unitHourlyCapacity')}
                      >
                        {(id) => (
                          <Input
                            id={id}
                            type='number'
                            value={form.values.unitHourlyCapacity}
                            onChange={(event) =>
                              set('unitHourlyCapacity', event.target.value)
                            }
                          />
                        )}
                      </FormField>
                      <FormField
                        name='displayStatus'
                        label={t('mesSettings.fields.displayStatus')}
                      >
                        {(id) => {
                          const visible = form.values.displayStatus === 'active';
                          return (
                            <div className='flex items-center gap-2'>
                              <Switch
                                id={id}
                                checked={visible}
                                onCheckedChange={(checked) =>
                                  set(
                                    'displayStatus',
                                    checked === true ? 'active' : 'inactive',
                                  )
                                }
                              />
                              <span className='text-sm text-muted-foreground'>
                                {t(
                                  visible
                                    ? 'mesSettings.fields.displayStatusOn'
                                    : 'mesSettings.fields.displayStatusOff',
                                )}
                              </span>
                            </div>
                          );
                        }}
                      </FormField>
                      {MES_OPERATION_SWITCHES.map((key) => (
                        <FormField
                          key={key}
                          name={key}
                          label={t(`mesSettings.fields.${key}`)}
                        >
                          {(id) => (
                            <Switch
                              id={id}
                              checked={form.values[key]}
                              onCheckedChange={(checked) =>
                                set(key, checked === true)
                              }
                            />
                          )}
                        </FormField>
                      ))}
                      {MES_OPERATION_LIMITS.map((key) => (
                        <FormField
                          key={key}
                          name={key}
                          label={t(`mesSettings.fields.${key}`)}
                        >
                          {(id) => (
                            <Input
                              id={id}
                              value={form.values[key]}
                              onChange={(event) => set(key, event.target.value)}
                            />
                          )}
                        </FormField>
                      ))}
                    </>
                  ) : null}
                  {kind === 'processRoutes' ? (
                    <FormField
                      name='productId'
                      label={t('mesSettings.fields.productId')}
                      required
                    >
                      {(id) => (
                        <ItemSearchSelect
                          id={id}
                          value={form.values.productId}
                          onChange={(value) => set('productId', value)}
                          labels={selectLabels(t, t('mesSettings.fields.productId'))}
                        />
                      )}
                    </FormField>
                  ) : null}
                  {editing ? (
                    <FormField name='active' label={t('erp.fields.status')}>
                      {(id) => (
                        <Switch
                          id={id}
                          checked={form.values.active}
                          onCheckedChange={(checked) =>
                            set('active', checked === true)
                          }
                        />
                      )}
                    </FormField>
                  ) : null}
                </FormGrid>
              );
            }}
          </FormDialog>
        )}
      </RecordRoute>
    </FormRoute>
  );
}
