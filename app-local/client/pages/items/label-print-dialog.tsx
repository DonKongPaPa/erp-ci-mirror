import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { Link, useNavigate } from 'react-router';

import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import {
  labelLines,
  type LabelItem,
  type LabelTemplate,
} from '#lib/label-templates';

import { LabelSheet } from '../label-print/label.js';
import { validCopies } from '../label-print/model.js';

interface UnitRow { readonly code: string; readonly name: string }
interface CategoryRow { readonly code: string; readonly name: string }

type ListState =
  | { readonly kind: 'loading' }
  | {
    readonly kind: 'ready';
    readonly templates: readonly LabelTemplate[];
    readonly units: readonly UnitRow[];
    readonly categories: readonly CategoryRow[];
  }
  | { readonly kind: 'failed' };

export interface LabelPrintDialogProps {
  readonly item: LabelItem & { readonly id: string };
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * R019-07 打印标签弹窗：选模板、填份数（1–200）与可选数量，预览后进打印视图。
 *
 * 一张模板都没有时给出「去系统设置建模板」的引导；没有页面权限的人只看到
 * 「请联系管理员」。打印本身不写库，弹窗只读模板与两份字典。
 * 关闭即卸载内部组件，下次打开从干净的份数 / 数量开始。
 */
export function LabelPrintDialog(props: LabelPrintDialogProps): ReactElement | null {
  if (!props.open) return null;
  return <OpenLabelPrintDialog {...props} />;
}

function OpenLabelPrintDialog({
  item,
  onOpenChange,
}: LabelPrintDialogProps): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const navigate = useNavigate();
  const copiesId = useId();
  const quantityId = useId();
  const selectId = useId();
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [templateId, setTemplateId] = useState('');
  const [copies, setCopies] = useState('1');
  const [quantity, setQuantity] = useState('');
  const [error, setError] = useState<string | undefined>();
  const canOpenTemplates = useCan({
    resource: { type: 'page', id: 'labelTemplates' },
    action: 'access',
  });

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request<{ items: readonly LabelTemplate[] }>({
        path: 'label-templates',
        signal: controller.signal,
      })
      .then((templates) => {
        if (controller.signal.aborted) return;
        const chosen =
          templates.items.find((template) => template.isDefault) ??
          templates.items[0];
        setTemplateId(chosen?.id ?? '');
        setState({
          kind: 'ready',
          templates: templates.items,
          units: [],
          categories: [],
        });
        // 字典只用于把单位 / 类目编码显示成名称；取不到就回落成编码。
        void Promise.all([
          api.request<{ items: readonly UnitRow[] }>({
            path: 'units',
            signal: controller.signal,
          }),
          api.request<{ items: readonly CategoryRow[] }>({
            path: 'item-categories',
            signal: controller.signal,
          }),
        ])
          .then(([units, categories]) => {
            if (controller.signal.aborted) return;
            setState((current) =>
              current.kind === 'ready'
                ? { ...current, units: units.items, categories: categories.items }
                : current,
            );
          })
          .catch(() => {
            // 字典失败不影响打印：保留模板与编码。
          });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ kind: 'failed' });
      });
    return () => controller.abort();
  }, [api]);

  const template =
    state.kind === 'ready'
      ? state.templates.find((row) => row.id === templateId)
      : undefined;
  const names = {
    unit:
      state.kind === 'ready'
        ? state.units.find((row) => row.code === item.unitCode)?.name
        : undefined,
    category:
      state.kind === 'ready' && item.categoryCode !== null
        ? state.categories.find((row) => row.code === item.categoryCode)?.name
        : undefined,
  };

  const submit = (): void => {
    const parsedCopies = validCopies(copies);
    if (parsedCopies === undefined) {
      setError(t('labelPrint.copiesInvalid'));
      return;
    }
    if (template === undefined) {
      setError(t('labelPrint.templateMissing'));
      return;
    }
    const search = new URLSearchParams({
      templateId: template.id,
      copies: String(parsedCopies),
    });
    if (template.fields.includes('quantity') && quantity.trim().length > 0) {
      search.set('quantity', quantity.trim());
    }
    onOpenChange(false);
    void navigate(`/label-print/${encodeURIComponent(item.id)}?${search.toString()}`);
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className='flex flex-col overflow-hidden sm:max-w-2xl'>
        <DialogHeader className='shrink-0'>
          <DialogTitle>{t('labelPrint.title')}</DialogTitle>
          <DialogDescription>{t('items.printLabel.intro')}</DialogDescription>
        </DialogHeader>

        <div className='-mx-6 min-h-0 flex-1 overflow-y-auto px-6'>
          {state.kind === 'loading' ? (
            <p className='text-sm text-muted-foreground'>{t('status.loading')}</p>
          ) : state.kind === 'failed' ? (
            <p role='alert' className='text-sm text-destructive'>
              {t('labelPrint.loadFailed')}
            </p>
          ) : state.templates.length === 0 ? (
            <div className='flex flex-col gap-2'>
              <p className='font-medium'>{t('labelPrint.empty')}</p>
              <p className='text-sm text-muted-foreground'>{t('labelPrint.emptyHint')}</p>
              {canOpenTemplates.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to='/settings/label-templates' />}
                  className='self-start'
                >
                  {t('labelPrint.goToTemplates')}
                </Button>
              ) : (
                <p className='text-sm text-muted-foreground'>{t('labelPrint.askAdmin')}</p>
              )}
            </div>
          ) : (
            <div className='flex flex-col gap-4'>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor={selectId}>{t('labelPrint.selectTemplate')}</Label>
                <Select
                  items={state.templates.map((row) => ({
                    value: row.id,
                    label: row.name,
                  }))}
                  value={templateId}
                  onValueChange={(value) => setTemplateId(value ?? '')}
                >
                  <SelectTrigger id={selectId} className='w-full' aria-label={t('labelPrint.selectTemplate')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
                    {state.templates.map((row) => (
                      <SelectItem key={row.id} value={row.id}>
                        {row.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className='grid gap-4 sm:grid-cols-2'>
                <div className='flex flex-col gap-1.5'>
                  <Label htmlFor={copiesId}>{t('labelPrint.copies')}</Label>
                  <Input
                    id={copiesId}
                    type='number'
                    min={1}
                    max={200}
                    step={1}
                    value={copies}
                    onChange={(event) => setCopies(event.target.value)}
                  />
                </div>
                {template?.fields.includes('quantity') ? (
                  <div className='flex flex-col gap-1.5'>
                    <Label htmlFor={quantityId}>{t('labelPrint.quantity')}</Label>
                    <Input
                      id={quantityId}
                      inputMode='numeric'
                      value={quantity}
                      onChange={(event) => setQuantity(event.target.value)}
                    />
                    <span className='text-xs text-muted-foreground'>
                      {t('labelPrint.quantityHint')}
                    </span>
                  </div>
                ) : null}
              </div>

              {template === undefined ? null : (
                <div className='flex flex-col gap-2'>
                  <span className='text-sm font-medium'>{t('labelPrint.preview')}</span>
                  <div className='max-h-64 overflow-auto rounded-lg border p-2'>
                    <LabelSheet
                      template={template}
                      lines={labelLines(template, item, quantity, names, t)}
                    />
                  </div>
                </div>
              )}
              {error === undefined ? null : (
                <p role='alert' className='text-sm text-destructive'>
                  {error}
                </p>
              )}
              <p className='text-sm text-muted-foreground'>{t('labelPrint.note')}</p>
            </div>
          )}
        </div>

        <DialogFooter className='shrink-0'>
          <Button variant='outline' onClick={() => onOpenChange(false)}>
            {t('actions.close')}
          </Button>
          {state.kind === 'ready' && state.templates.length > 0 ? (
            <Button onClick={submit}>{t('labelPrint.previewAndPrint')}</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
