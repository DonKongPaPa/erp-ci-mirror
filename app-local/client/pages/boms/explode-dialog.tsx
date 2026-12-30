import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type CSSProperties, type ReactElement } from 'react';

import { DateField } from '#components/erp/date-field';
import { errorText } from '#components/erp/messages';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { useListData } from '#hooks/use-list-data';

import type { ExplodeResult, ExplodeTotal } from './client.js';
import { moneyText, qtyText } from './format.js';

/**
 * 「展开结构」弹窗：按选定日期出树，层级 1 / 2 / 3 / 4 / 全部可切。
 * 服务端是唯一的递归实现，成环时整次 422、不返回半棵树 —— 这里清空树、只给提示。
 * 金额键由服务端按 `items.viewPurchasePrice` 裁掉：totals 行没有键就不画那一列。
 */
const LEVELS = ['1', '2', '3', '4', 'all'] as const;
export function ExplodeDialog({
  productId,
  defaultAsOf,
  onClose,
}: {
  readonly productId: string;
  readonly defaultAsOf: string;
  readonly onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const levelsId = useId();
  const dictionaries = useItemDictionaries(true);
  const purchasePrice = useCan({
    resource: { type: 'composite', id: 'items' },
    action: 'viewPurchasePrice',
  });
  const [asOf, setAsOf] = useState(defaultAsOf);
  const [levels, setLevels] = useState<(typeof LEVELS)[number]>('1');
  // 服务端是唯一的递归实现：日期或层级一变就换一条查询重新取，不用自己存半棵树。
  // R-133：等采购价查看权的判定落定再发，按结果决定带不带 includeCost，只发一次请求。
  const query = new URLSearchParams({ productId, asOf, levels });
  if (purchasePrice.can) query.set('includeCost', '1');
  const ready = Boolean(asOf) && !purchasePrice.isPending;
  const path = ready
    ? `boms/explode?${query.toString()}`
    : '';
  const request = useListData<ExplodeResult>(path, { active: ready });
  const error = request.error === undefined ? undefined : errorText(request.error, t);
  // 成环整次失败：即便上次有结果，也不保留半棵树，只给提示。
  const result = error === undefined ? request.data : undefined;
  const loading = request.loading;

  const totals = result?.totals ?? [];
  const showCost = totals.some(
    (row) => 'estimatedCost' in row || 'basePurchasePrice' in row,
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className='sm:max-w-3xl'>
        <DialogHeader>
          <DialogTitle>{t('boms.explode.title')}</DialogTitle>
          <DialogDescription>{t('boms.explode.description')}</DialogDescription>
        </DialogHeader>

        <div className='flex flex-wrap items-end gap-3'>
          <div className='flex w-48 flex-col gap-1.5'>
            <Label htmlFor='bom-explode-as-of'>{t('boms.explode.asOf')}</Label>
            <DateField
              id='bom-explode-as-of'
              ariaLabel={t('boms.explode.asOf')}
              value={asOf}
              onChange={setAsOf}
            />
          </div>
          <div className='flex w-48 flex-col gap-1.5'>
            <Label htmlFor={levelsId}>{t('boms.explode.levels')}</Label>
            <Select
              value={levels}
              onValueChange={(value) => {
                const next = LEVELS.find((level) => level === value);
                if (next !== undefined) setLevels(next);
              }}
            >
              <SelectTrigger id={levelsId} aria-label={t('boms.explode.levels')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LEVELS.map((level) => (
                  <SelectItem key={level} value={level}>
                    {level === 'all'
                      ? t('boms.explode.allLevels')
                      : t('boms.explode.levelCount', { count: level })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {error ? (
          <p role='alert' className='text-sm text-destructive'>
            {error}
          </p>
        ) : null}
        {loading ? (
          <p role='status' className='text-sm text-muted-foreground'>
            {t('status.loading')}
          </p>
        ) : null}

        {result ? (
          <>
            <p className='text-sm text-muted-foreground'>
              {t('boms.explode.root', {
                docNo: result.root.docNo,
                version: result.root.version,
                depth: String(result.levels),
              })}
            </p>
            <div data-testid='bom-explode-tree'>
              {result.nodes.map((node) => (
                <div
                  key={node.nodeId}
                  data-testid='bom-node'
                  data-depth={node.depth}
                  className='flex items-center gap-2 border-b border-border py-1.5 text-sm ps-[calc(var(--depth)*--spacing(4))]'
                  style={{ '--depth': node.depth - 1 } as CSSProperties}
                >
                  <span className='tabular-nums text-muted-foreground'>
                    {node.depth}
                  </span>
                  <span>{node.item.code} {node.item.name}</span>
                  <span className='ml-auto tabular-nums'>
                    {qtyText(node.effectiveQty, locale)} {unitName(dictionaries.data, node.item.unitCode)}
                  </span>
                </div>
              ))}
            </div>
            <h3 className='text-sm font-semibold'>{t('boms.explode.totals')}</h3>
            <div className='w-full overflow-x-auto'>
              <table className='w-full text-sm'>
                <thead>
                  <tr className='border-b border-border text-left'>
                    <th scope='col'>{t('boms.explode.item')}</th>
                    <th scope='col'>{t('boms.explode.unit')}</th>
                    <th className='text-right' scope='col'>{t('boms.explode.qty')}</th>
                    {showCost ? (
                      <th className='text-right' scope='col'>
                        {t('boms.explode.basePurchasePrice')}
                      </th>
                    ) : null}
                    {showCost ? (
                      <th className='text-right' scope='col'>
                        {t('boms.explode.estimatedCost')}
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {totals.map((row: ExplodeTotal) => (
                    <tr key={row.itemId} className='border-b border-border'>
                      <td>{row.code} {row.name}</td>
                      <td>{unitName(dictionaries.data, row.unitCode)}</td>
                      <td className='text-right tabular-nums'>
                        {qtyText(row.qty, locale)}
                      </td>
                      {showCost ? (
                        <td className='text-right tabular-nums'>
                          {row.basePurchasePrice === undefined || row.basePurchasePrice === null
                            ? ''
                            : moneyText(row.basePurchasePrice, locale)}
                        </td>
                      ) : null}
                      {showCost ? (
                        <td className='text-right tabular-nums'>
                          {row.estimatedCost === undefined || row.estimatedCost === null
                            ? ''
                            : moneyText(row.estimatedCost, locale)}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}

        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose}>
            {t('actions.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
