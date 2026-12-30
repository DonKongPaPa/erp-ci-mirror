import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';
import { Link } from 'react-router';

import { errorText } from '#components/erp/messages';
import { Button } from '#components/ui/button';

import { reminderOrderId, type ReminderKind, type ReminderRow } from '../order-ledger/model.js';
import {
  MAX_IGNORED_REMINDERS,
  canAddIgnoredReminder,
  reminderKey,
} from './dashboard-config.js';
import { useHomeReminderAccess } from './reminder-links.js';

const DAYS = [7, 14, 30] as const;
/** RS-SET-026：设置端点读不到时的兜底，与服务端默认交付天数一致。 */
const FALLBACK_DAYS = 2;

export interface DeliveryRemindersProps {
  /** R-086 第三批复刻（RS-HOM-009）：被忽略的提醒键；没有账户偏好时不传。 */
  readonly ignoredReminders?: readonly string[];
  readonly onIgnoredRemindersChange?: (next: readonly string[]) => void;
}

/**
 * R-064 首页「订单交付提醒」：只读窄端点，块内可改 7/14/30。
 * RS-SET-026：默认天数读全局设置里与来源对应的一组（销售 / 采购交付），
 * 设置读不到时用旧系统默认值 2；切换来源要重新取，采购那组不能跟着销售走。
 * 只有持 salesOrders.ledgerView 的会话看得到；超期与基准日全由服务端算，这里不比日期。
 * R-086 第三批复刻：行末可忽略，忽略状态存账户偏好，换浏览器仍保持。
 */
export function DeliveryReminders({
  ignoredReminders = [],
  onIgnoredRemindersChange,
}: DeliveryRemindersProps = {}): ReactElement | null {
  const { t } = useTranslation();
  const api = useApiClient();
  // RS-HOM-008：销售与采购是两块独立的数据，各按自己的 ledgerView 授权。
  // 没点过时默认销售；只有采购有授权就落到采购，不用 effect 同步状态。
  const [kindChoice, setKindChoice] = useState<ReminderKind | undefined>();
  const salesAccess = useCan({
    resource: { type: 'composite', id: 'salesOrders' },
    action: 'ledgerView',
  });
  const purchaseAccess = useCan({
    resource: { type: 'composite', id: 'purchaseOrders' },
    action: 'ledgerView',
  });
  // D-217：没有订单查看权时提醒行只显示编号与文字，不出打不开的详情链接。
  const linkAccess = useHomeReminderAccess();
  const kind =
    kindChoice ??
    (purchaseAccess.can && !salesAccess.can ? 'purchase' : 'sales');
  const access = kind === 'purchase' ? purchaseAccess : salesAccess;
  // 天数按来源分开记：设置默认值与块内快捷钮都不跨销售/采购串。
  // null 表示这组还没读到设置：先不发提醒请求，避免用硬编码天数发一次再改。
  const [configured, setConfigured] = useState<Partial<Record<ReminderKind, number>>>({});
  const [manual, setManual] = useState<Partial<Record<ReminderKind, number>>>({});
  const configuredDays = configured[kind] ?? null;
  const days = manual[kind] ?? configuredDays;
  const [scope, setScope] = useState<'overdue' | 'upcoming'>('overdue');
  const [result, setResult] = useState<{
    readonly key: string;
    readonly items: readonly ReminderRow[];
    readonly error?: unknown;
  }>({ key: '', items: [] });

  // RS-SET-026：默认天数取自设置里与当前来源对应的一组，块内快捷钮只在这组里覆盖。
  useEffect(() => {
    if (!access.can || access.isPending) return;
    const controller = new AbortController();
    void api
      .request<Record<string, number>>({
        path: 'settings/reminder-days',
        signal: controller.signal,
      })
      .then((value) => {
        if (controller.signal.aborted) return;
        const key = kind === 'purchase' ? 'purchaseDelivery' : 'salesDelivery';
        const raw = value[key];
        const value0 = Number.isInteger(raw)
          ? Math.min(99, Math.max(0, raw))
          : FALLBACK_DAYS;
        setConfigured((current) => ({ ...current, [kind]: value0 }));
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setConfigured((current) => ({ ...current, [kind]: FALLBACK_DAYS }));
      });
    return () => controller.abort();
  }, [api, access.can, access.isPending, kind]);

  const key = `${kind}:${scope}:${days}`;
  useEffect(() => {
    if (!access.can || access.isPending || days === null) return;
    const controller = new AbortController();
    void api
      .request<{ items: readonly ReminderRow[]; total: number }>({
        path: `home/delivery-reminders?kind=${kind}&scope=${scope}&days=${days}`,
        signal: controller.signal,
      })
      .then((page) => {
        if (!controller.signal.aborted) {
          setResult({ key, items: page.items });
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setResult({ key, items: [], error: cause });
      });
    return () => controller.abort();
  }, [api, access.can, access.isPending, days, kind, scope, key]);

  const current = result.key === key;
  const items = current ? result.items : [];
  const error = current ? result.error : undefined;
  const loading = current === false;
  // R-086 第三批复刻：忽略状态来自账户偏好；没有偏好时不画忽略入口。
  const canIgnore = onIgnoredRemindersChange !== undefined;
  const [showIgnored, setShowIgnored] = useState(false);
  const [limitReached, setLimitReached] = useState(false);
  const ignored = new Set(ignoredReminders);
  const visibleItems = items.filter(
    (row) => !ignored.has(reminderKey(kind, reminderOrderId(row))),
  );
  const ignoreOne = (row: ReminderRow): void => {
    const key = reminderKey(kind, reminderOrderId(row));
    if (ignored.has(key)) return;
    // 上限与偏好值的 4096 字节对齐；到顶时不静默，给一行可见提示。
    if (!canAddIgnoredReminder(ignoredReminders, key)) {
      setLimitReached(true);
      return;
    }
    setLimitReached(false);
    onIgnoredRemindersChange?.([...ignoredReminders, key]);
  };
  const restoreOne = (ignoredKey: string): void => {
    setLimitReached(false);
    onIgnoredRemindersChange?.(
      ignoredReminders.filter((entry) => entry !== ignoredKey),
    );
  };

  // 权限还没落定或没有授权时什么都不画：不把端点返回的 403 暴露成一块空清单。
  if (
    salesAccess.isPending ||
    purchaseAccess.isPending ||
    (!salesAccess.can && !purchaseAccess.can) ||
    !access.can
  )
    return null;

  return (
    <section
      data-testid='home-delivery-reminders'
      aria-label={t('dashboard.widgets.deliveryReminders')}
      className='flex flex-col gap-3 rounded-2xl border border-border bg-card p-5'
    >
      <div className='flex flex-wrap items-end justify-between gap-3'>
        <div className='flex w-full flex-wrap items-center gap-2'>
          <div className='flex items-center gap-1' aria-label={t('homeDelivery.kind')}>
            {salesAccess.can ? (
              <Button
                size='sm'
                variant={kind === 'sales' ? 'default' : 'outline'}
                aria-pressed={kind === 'sales'}
                onClick={() => setKindChoice('sales')}
              >
                {t('homeDelivery.kindSales')}
              </Button>
            ) : null}
            {purchaseAccess.can ? (
              <Button
                size='sm'
                variant={kind === 'purchase' ? 'default' : 'outline'}
                aria-pressed={kind === 'purchase'}
                onClick={() => setKindChoice('purchase')}
              >
                {t('homeDelivery.kindPurchase')}
              </Button>
            ) : null}
          </div>
          <div className='flex items-center gap-1'>
            <Button
              size='sm'
              variant={scope === 'overdue' ? 'default' : 'outline'}
              aria-pressed={scope === 'overdue'}
              onClick={() => setScope('overdue')}
            >
              {t('homeDelivery.scopeOverdue')}
            </Button>
            <Button
              size='sm'
              variant={scope === 'upcoming' ? 'default' : 'outline'}
              aria-pressed={scope === 'upcoming'}
              onClick={() => setScope('upcoming')}
            >
              {t('homeDelivery.scopeUpcoming')}
            </Button>
          </div>
          <div className='flex items-center gap-1' aria-label={t('homeDelivery.days')}>
            {DAYS.map((value) => (
              <Button
                key={value}
                size='sm'
                variant={days === value ? 'default' : 'outline'}
                aria-pressed={days === value}
                onClick={() => setManual((current) => ({ ...current, [kind]: value }))}
              >
                {value}
              </Button>
            ))}
            {configuredDays !== null && !(DAYS as readonly number[]).includes(configuredDays) ? (
              <Button
                key={`configured-${configuredDays}`}
                size='sm'
                variant={days === configuredDays ? 'default' : 'outline'}
                aria-pressed={days === configuredDays}
                onClick={() =>
                  setManual((current) => ({ ...current, [kind]: configuredDays }))
                }
              >
                {configuredDays}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      {error !== undefined ? (
        <p role='alert' className='text-sm text-destructive'>
          {errorText(error, t)}
        </p>
      ) : null}
      {limitReached ? (
        <p role='alert' className='text-sm text-destructive'>
          {t('homeDelivery.ignoreLimit', { count: MAX_IGNORED_REMINDERS })}
        </p>
      ) : null}
      <ul data-testid='home-delivery-reminders-list' className='flex flex-col divide-y divide-border'>
        {loading ? <li role='status'>{t('status.loading')}</li> : null}
        {!loading && items.length === 0 ? (
          <li className='text-sm text-muted-foreground'>
            {t('homeDelivery.empty')}
          </li>
        ) : null}
        {!loading && items.length > 0 && visibleItems.length === 0 ? (
          <li className='text-sm text-muted-foreground'>
            {t('homeDelivery.allIgnored')}
          </li>
        ) : null}
        {visibleItems.map((row) => {
          const linkable = kind === 'purchase'
            ? linkAccess.purchaseOrders
            : linkAccess.salesOrders;
          const body = (
            <>
              <span className='font-medium'>{row.orderNo}</span>
              <span className='text-muted-foreground'>
                {kind === 'purchase' ? (row.supplier ?? '') : (row.customer?.name ?? '')}
              </span>
              <span className='tabular-nums'>{row.baselineDate}</span>
              <span className={row.overdueDays > 0 ? 'text-destructive' : undefined}>
                {/* 服务端 days = 今天 - 基准日：负数是还有几天，0 是今天，正数才是超期。 */}
                {row.overdueDays < 0
                  ? t('homeDelivery.dueInDays', { days: -row.overdueDays })
                  : row.overdueDays === 0
                    ? t('homeDelivery.dueToday')
                    : t('homeDelivery.overdueDays', { days: row.overdueDays })}
              </span>
            </>
          );
          return (
            <li
              key={`${kind}-${reminderOrderId(row)}-${row.scope}`}
              className='flex flex-wrap items-center justify-between gap-2 py-2'
            >
              {linkable ? (
                <Link
                  to={`/${kind === 'purchase' ? 'purchase-orders' : 'sales-orders'}/${encodeURIComponent(reminderOrderId(row))}`}
                  aria-label={`${t('homeDelivery.open')} ${row.orderNo}`}
                  className='flex flex-wrap items-center gap-2 text-sm hover:underline'
                >
                  {body}
                </Link>
              ) : (
                <span className='flex flex-wrap items-center gap-2 text-sm'>
                  {body}
                </span>
              )}
              {canIgnore ? (
                <Button
                  size='sm'
                  variant='ghost'
                  onClick={() => ignoreOne(row)}
                >
                  {t('homeDelivery.ignore')}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {canIgnore && ignoredReminders.length > 0 ? (
        <div className='flex flex-col gap-1 border-t border-border pt-2'>
          <Button
            size='sm'
            variant='ghost'
            className='self-start'
            aria-expanded={showIgnored}
            onClick={() => setShowIgnored(!showIgnored)}
          >
            {t('homeDelivery.ignoredCount', { count: ignoredReminders.length })}
          </Button>
          {showIgnored ? (
            <ul className='flex flex-col divide-y divide-border'>
              {ignoredReminders.map((ignoredKey) => {
                const row = items.find(
                  (entry) =>
                    reminderKey(kind, reminderOrderId(entry)) === ignoredKey,
                );
                return (
                  <li
                    key={ignoredKey}
                    className='flex flex-wrap items-center justify-between gap-2 py-2 text-sm'
                  >
                    <span className='text-muted-foreground'>
                      {row?.orderNo ?? ignoredKey}
                    </span>
                    <Button
                      size='sm'
                      variant='outline'
                      onClick={() => restoreOne(ignoredKey)}
                    >
                      {t('homeDelivery.restore')}
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
