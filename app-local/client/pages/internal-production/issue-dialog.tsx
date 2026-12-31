import { useTranslation } from '@nocobase/i18n/client';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';

import { useOptionPage } from '#components/erp/options';
import { PendingButton } from '#components/pending-button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#components/ui/alert-dialog';
import { Alert, AlertDescription } from '#components/ui/alert';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import type {
  IssueInternalOrderInput,
  IssueItemRouteInput,
  InternalOrderDetail,
} from './client.js';

interface RouteRow {
  readonly id: string;
  readonly docNo: string;
  readonly name: string;
  readonly productId: string;
  readonly active?: boolean;
}

interface StepRow {
  readonly id?: string;
  readonly operationId: string;
  readonly stepNo: number;
}

/** 下拉里的「不指定工艺流程」占位值；对外回传空串。 */
const NONE_ROUTE = '__none__';

/** 拉一条所选工艺流程的步骤，按步骤顺序生成工序行；只在选中流程后发请求。 */
function RouteStepsLoader({
  routeId,
  onSteps,
}: {
  readonly routeId: string;
  readonly onSteps: (routeId: string, steps: readonly StepRow[]) => void;
}): null {
  const page = useOptionPage<StepRow>(
    routeId === ''
      ? 'process-routes/__none__/steps'
      : `process-routes/${encodeURIComponent(routeId)}/steps`,
    routeId !== '',
  );
  useEffect(() => {
    if (routeId === '' || page.loading) return;
    onSteps(routeId, page.items ?? []);
  }, [onSteps, page.items, page.loading, routeId]);
  return null;
}

/**
 * R-155 S5：下达弹窗。每条成品行选一条启用且成品匹配的工艺流程，提交
 * routesByItemId；允许留空，但留空或没有匹配流程时明确警告 0 工序不能上线。
 */
export function IssueOrderDialog({
  open,
  order,
  itemName,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly open: boolean;
  readonly order: InternalOrderDetail;
  readonly itemName: (itemId: string) => string;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (body: IssueInternalOrderInput | undefined) => void;
}): ReactElement {
  const { t } = useTranslation();
  const routes = useOptionPage<RouteRow>(
    'process-routes?active=active',
    open,
  );
  const [choices, setChoices] = useState<Readonly<Record<string, string>>>({});
  const [stepsByRoute, setStepsByRoute] = useState<
    Readonly<Record<string, readonly StepRow[]>>
  >({});
  const productLines = useMemo(
    () => order.lines.filter((line) => line.section === 'product'),
    [order.lines],
  );
  // 同一成品出现多行时 routesByItemId 只能有一条，按 itemId 去重后用第一行的计划数。
  const itemIds = useMemo(
    () => [...new Set(productLines.map((line) => line.itemId))],
    [productLines],
  );
  const onSteps = useCallback(
    (routeId: string, steps: readonly StepRow[]) => {
      setStepsByRoute((old) =>
        Object.hasOwn(old, routeId) ? old : { ...old, [routeId]: steps },
      );
    },
    [],
  );
  const setChoice = (itemId: string, routeId: string): void => {
    setChoices((old) => ({ ...old, [itemId]: routeId }));
  };
  const selectedRouteIds = [
    ...new Set(Object.values(choices).filter((routeId) => routeId !== '')),
  ];
  const matchedRoutesOf = (itemId: string): readonly RouteRow[] =>
    (routes.items ?? []).filter(
      (route) => route.active !== false && route.productId === itemId,
    );
  const warningOf = (itemId: string): boolean => {
    const routeId = choices[itemId] ?? '';
    if (routeId === '') return true;
    const matched = matchedRoutesOf(itemId);
    if (routes.items !== undefined && !routes.loading && matched.length === 0) {
      return true;
    }
    const steps = stepsByRoute[routeId];
    return steps !== undefined && steps.length === 0;
  };
  const hasUnreadySteps = itemIds.some((itemId) => {
    const routeId = choices[itemId] ?? '';
    return routeId !== '' && stepsByRoute[routeId] === undefined;
  });

  const routeByItem = (): Readonly<Record<string, IssueItemRouteInput>> => {
    const routesByItemId: Record<string, IssueItemRouteInput> = {};
    for (const itemId of itemIds) {
      const routeId = choices[itemId] ?? '';
      if (routeId === '') continue;
      const steps = stepsByRoute[routeId] ?? [];
      const line = productLines.find((one) => one.itemId === itemId);
      if (line === undefined) continue;
      routesByItemId[itemId] = {
        processRouteId: routeId,
        ...(steps.length === 0
          ? {}
          : {
              operations: steps.map((step) => ({
                operationId: step.operationId,
                planQty: line.plannedQty,
              })),
            }),
      };
    }
    return routesByItemId;
  };

  const submit = (): void => {
    const routesByItemId = routeByItem();
    onConfirm(
      Object.keys(routesByItemId).length === 0 ? undefined : { routesByItemId },
    );
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(value) => {
        if (!value && !busy) onCancel();
      }}
    >
      <AlertDialogContent className='sm:max-w-2xl'>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t('internalProduction.issueDialog.title', { docNo: order.docNo })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t('internalProduction.issueDialog.description')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {selectedRouteIds.map((routeId) => (
          <RouteStepsLoader key={routeId} routeId={routeId} onSteps={onSteps} />
        ))}
        <div className='flex flex-col gap-4'>
          {productLines.map((line) => {
            const routeId = choices[line.itemId] ?? '';
            const matchedRoutes = matchedRoutesOf(line.itemId);
            const selectId = `issue-route-${line.id}`;
            return (
              <div
                key={line.id}
                className='flex flex-col gap-2 rounded-lg border p-3'
              >
                <div className='flex flex-wrap items-baseline justify-between gap-2 text-sm'>
                  <span className='font-medium'>{itemName(line.itemId)}</span>
                  <span className='tabular-nums text-muted-foreground'>
                    {t('internalProduction.fields.plannedQty')} {line.plannedQty}
                  </span>
                </div>
                <label
                  htmlFor={selectId}
                  className='text-xs text-muted-foreground'
                >
                  {t('internalProduction.issueDialog.processRoute')}
                </label>
                <Select
                  value={routeId === '' ? NONE_ROUTE : routeId}
                  onValueChange={(next) =>
                    setChoice(line.itemId, String(next) === NONE_ROUTE ? '' : String(next))
                  }
                >
                  <SelectTrigger
                    id={selectId}
                    aria-label={t('internalProduction.issueDialog.processRoute')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
                    <SelectItem value={NONE_ROUTE}>
                      {t('internalProduction.issueDialog.noRouteOption')}
                    </SelectItem>
                    {matchedRoutes.map((route) => (
                      <SelectItem key={route.id} value={route.id}>
                        {route.docNo} {route.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {warningOf(line.itemId) ? (
                  <Alert variant='destructive'>
                    <AlertDescription>
                      {t('internalProduction.issueDialog.noRouteWarning')}
                    </AlertDescription>
                  </Alert>
                ) : null}
              </div>
            );
          })}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>
            {t('settings.cancel')}
          </AlertDialogCancel>
          <PendingButton
            busy={busy}
            disabled={busy || hasUnreadySteps}
            pendingLabel={t('settings.saving')}
            onClick={submit}
          >
            {busy ? t('settings.saving') : t('internalProduction.actions.issue')}
          </PendingButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
