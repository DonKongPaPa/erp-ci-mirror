import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { Button } from '#components/ui/button';
import {
  labelLines,
  type LabelItem,
  type LabelTemplate,
} from '#lib/label-templates';

import { LabelSheet } from './label.js';
import {
  LABEL_PAPER,
  labelLayout,
  labelPages,
  previewScale,
  validCopies,
} from './model.js';

interface UnitRow { readonly code: string; readonly name: string }
interface CategoryRow { readonly code: string; readonly name: string }
interface ItemRow extends LabelItem { readonly id: string }

type State =
  | { readonly kind: 'loading' }
  | {
    readonly kind: 'ready';
    readonly template: LabelTemplate;
    readonly item: ItemRow;
    readonly units: readonly UnitRow[];
    readonly categories: readonly CategoryRow[];
  }
  | { readonly kind: 'failed' };

/**
 * R019-07 浏览器打印视图：`/label-print/:itemId?templateId=&copies=&quantity=`。
 *
 * 进入时按 `items.view` 与 `labelTemplates.view` 自检；没有就显示 403，且不发任何取数请求。
 * 只读模板与物料，不写库。标签按模板毫米宽高排版，每页按 A4 能放下的列 × 行切分，
 * 数据就绪后自动调起浏览器打印；屏幕上的「打印」按钮可再打一次。
 */
export default function LabelPrintViewPage(): ReactElement {
  const { itemId = '' } = useParams();
  const [params] = useSearchParams();
  const { t } = useTranslation();
  const api = useApiClient();
  const itemsView = useCan({ resource: { type: 'composite', id: 'items' }, action: 'view' });
  const templatesView = useCan({
    resource: { type: 'composite', id: 'labelTemplates' },
    action: 'view',
  });
  const templateId = params.get('templateId') ?? '';
  const copies = validCopies(params.get('copies') ?? '1');
  const quantity = params.get('quantity') ?? '';
  const key = `${itemId}|${templateId}|${copies ?? 'invalid'}`;
  const [state, setState] = useState<{ readonly key: string; readonly value: State }>({
    key: '',
    value: { kind: 'loading' },
  });
  const printedKeyRef = useRef('');
  const previewRef = useRef<HTMLDivElement>(null);
  // 窄视口把整张纸缩到容器宽度；ResizeObserver 的首次回调也是异步的，
  // 不在 effect 里同步改 state。打印由 print.css 恢复 1。
  const [scale, setScale] = useState(1);
  // 纸面只在 ready 时挂载：effect 跟着挂载发生，才能量到容器宽度。
  const previewReady = state.key === key && state.value.kind === 'ready';
  useEffect(() => {
    if (!previewReady) return;
    const element = previewRef.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setScale(previewScale(element.clientWidth, LABEL_PAPER.widthMm));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [previewReady]);

  useEffect(() => {
    if (itemsView.isPending || templatesView.isPending) return;
    if (!itemsView.can || !templatesView.can) return;
    if (itemId.length === 0 || templateId.length === 0 || copies === undefined) return;
    let active = true;
    const controller = new AbortController();
    void Promise.all([
      api.request<LabelTemplate>({
        path: `label-templates/${encodeURIComponent(templateId)}`,
        signal: controller.signal,
      }),
      api.request<ItemRow>({
        path: `items/${encodeURIComponent(itemId)}`,
        signal: controller.signal,
      }),
      api.request<{ items: readonly UnitRow[] }>({
        path: 'units',
        signal: controller.signal,
      }),
      api.request<{ items: readonly CategoryRow[] }>({
        path: 'item-categories',
        signal: controller.signal,
      }),
    ])
      .then(([template, item, units, categories]) => {
        if (active) {
          setState({
            key,
            value: {
              kind: 'ready',
              template,
              item,
              units: units.items,
              categories: categories.items,
            },
          });
        }
      })
      .catch(() => {
        if (active) setState({ key, value: { kind: 'failed' } });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [api, itemsView.isPending, itemsView.can, templatesView.isPending, templatesView.can, itemId, templateId, copies, key]);

  const viewState = useMemo<State>(
    () => (state.key === key ? state.value : { kind: 'loading' }),
    [state, key],
  );

  useEffect(() => {
    if (viewState.kind !== 'ready' || printedKeyRef.current === key) return;
    printedKeyRef.current = key;
    window.print?.();
  }, [key, viewState]);

  if (!itemsView.isPending && !templatesView.isPending && (!itemsView.can || !templatesView.can)) {
    return (
      <section className='p-6' role='alert' data-testid='label-print-denied'>
        <h1 className='text-lg font-semibold'>{t('labelPrint.deniedTitle')}</h1>
        <p className='text-sm text-muted-foreground'>{t('labelPrint.deniedDescription')}</p>
      </section>
    );
  }
  if (itemsView.isPending || templatesView.isPending) {
    return <section className='p-6 text-sm'>{t('status.loading')}</section>;
  }
  if (itemId.length === 0 || templateId.length === 0) {
    return (
      <section className='p-6 text-sm' role='alert'>
        {t('labelPrint.templateMissing')}
      </section>
    );
  }
  if (copies === undefined) {
    return (
      <section className='p-6 text-sm' role='alert'>
        {t('labelPrint.copiesInvalid')}
      </section>
    );
  }
  if (viewState.kind === 'loading') {
    return <section className='p-6 text-sm'>{t('status.loading')}</section>;
  }
  if (viewState.kind === 'failed') {
    return (
      <section className='p-6 text-sm' role='alert'>
        {t('labelPrint.loadFailed')}
      </section>
    );
  }

  const { template, item, units, categories } = viewState;
  const layout = labelLayout(template.widthMm, template.heightMm);
  const pages = labelPages(copies, layout.perPage);
  const names = {
    unit: units.find((row) => row.code === item.unitCode)?.name,
    category:
      item.categoryCode === null
        ? undefined
        : categories.find((row) => row.code === item.categoryCode)?.name,
  };
  const lines = labelLines(template, item, quantity, names, t);

  return (
    <div className='label-print-view bg-background p-4 print:p-0'>
      <div
        data-print-hide
        className='mb-4 flex flex-wrap items-center gap-3 text-sm'
      >
        <Button onClick={() => window.print?.()}>{t('labelPrint.print')}</Button>
        <span className='text-muted-foreground'>
          {t('labelPrint.page', { page: 1, pages: pages.length })}
        </span>
        <span className='text-muted-foreground'>{t('labelPrint.note')}</span>
      </div>
      {/*
        屏幕上的纸面是 194mm（约 733px），375 与侧栏占位后的 150% 视口放不下。
        放在自己的横向滚动容器里：页面本身不横滚，标签可以滚到而不是被外层裁掉；
        打印时容器不滚动，纸面原样交给 @page。
      */}
      <div
        ref={previewRef}
        data-testid='label-print-scroll'
        className='max-w-full overflow-x-auto print:overflow-visible'
      >
        <div
          className='label-print-scale'
          data-testid='label-print-scale'
          style={{ zoom: scale }}
        >
          {pages.map((indices) => (
            <section
              key={indices[0]}
              className='label-print-page'
              data-testid='label-print-page'
            >
              <div
                className='label-print-grid'
                style={{
                  gridTemplateColumns: `repeat(${layout.columns}, ${template.widthMm}mm)`,
                  gridAutoRows: `${template.heightMm}mm`,
                  gap: `${LABEL_PAPER.gapMm}mm`,
                }}
              >
                {indices.map((copy) => (
                  <LabelSheet key={copy} template={template} lines={lines} />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
