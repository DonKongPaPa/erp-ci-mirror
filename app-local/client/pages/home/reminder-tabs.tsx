import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  CalendarClock,
  ClipboardList,
  FileText,
  ListTodo,
  PackageCheck,
  RotateCcw,
  Truck,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';
import { Link } from 'react-router';

import { errorText } from '#components/erp/messages';
import { Button } from '#components/ui/button';
import { Card, CardContent } from '#components/ui/card';

import { DEFAULT_REMINDER_DAYS, REMINDER_TABS, type ReminderTab } from './dashboard-config.js';
import {
  reminderRowLinkable,
  reminderTabListHref,
  useHomeReminderAccess,
} from './reminder-links.js';
import type { WidgetProps } from './widgets.js';

interface ReminderRow {
  readonly id: string;
  readonly label: string;
  readonly party: string | null;
  readonly date: string;
  readonly overdueDays: number;
  readonly href: string;
}

const DAYS = [7, 14, 30] as const;

/** RS-SET：生产交付 / 工单 / 工序各有自己的设置项，不借订单交付页签的天数。 */
const SETTING_KEY: Partial<Record<ReminderTab, string>> = {
  production: 'productionDelivery',
  workOrders: 'workOrder',
  operations: 'operation',
};

/** 每个页签的空态给一个带图标的入口（R-093 第 1 节第 6 条），不用一句灰字打发。 */
const TAB_META: Readonly<
  Record<ReminderTab, { readonly icon: LucideIcon; readonly href?: string }>
> = {
  // D-217：订单交付 / 退还提醒的入口按权限算，不写死在这里。
  delivery: { icon: Truck },
  tasks: { icon: ListTodo, href: '/approvals/tasks' },
  production: { icon: PackageCheck, href: '/work-orders' },
  workOrders: { icon: ClipboardList, href: '/work-orders' },
  operations: { icon: FileText, href: '/work-reports' },
  // RS-HOM-013：临期 / 到期入口进批次查询页。批次查询页只支持出库日期区间筛选、
  // 列里也没有剩余天数，暂不拼筛选参数（另开一片扩它的契约）。
  expiring: { icon: CalendarClock, href: '/batch-query' },
  expired: { icon: CalendarClock, href: '/batch-query' },
  returns: { icon: RotateCcw },
};

/**
 * R-086 复刻补齐（RS-HOM-007）：旧系统首页的八个提醒页签。
 * 页签外壳对所有登录用户显示；每个页签的数据由服务端按各自资源的授权裁剪，
 * 没授权或没有数据来源就回空数组，这里按 R-093 画「为什么空 + 下一步 + 入口」的空态。
 */
export function ReminderTabsWidget({
  reminderDays,
}: WidgetProps): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const linkAccess = useHomeReminderAccess();
  const [tab, setTab] = useState<ReminderTab>('delivery');
  // 用户在本块里选的天数是覆盖；三组设置天数按页签分开记（照 delivery-reminders 的模式），
  // 都没读到才跟随账户偏好，再退回默认（不用 effect 同步状态）。
  const [overrideDays, setOverrideDays] = useState<number | undefined>();
  const [configured, setConfigured] = useState<Partial<Record<ReminderTab, number>>>({});
  const settingKey = SETTING_KEY[tab];
  const fallback = reminderDays ?? DEFAULT_REMINDER_DAYS;
  const days = overrideDays ?? configured[tab] ?? fallback;
  // 设置还没到时不发请求，避免先按兜底天数发一次再改。
  const ready = settingKey === undefined || configured[tab] !== undefined;

  const [result, setResult] = useState<{
    readonly key: string;
    readonly items: readonly ReminderRow[];
    readonly noDataSource?: boolean;
    readonly error?: unknown;
  }>({ key: '', items: [] });
  const key = `${tab}:${days}`;

  useEffect(() => {
    if (settingKey === undefined || configured[tab] !== undefined) return;
    const controller = new AbortController();
    void api
      .request<Record<string, unknown>>({
        path: 'settings/reminder-days',
        signal: controller.signal,
      })
      .then((value) => {
        if (controller.signal.aborted) return;
        const raw = value[settingKey];
        const next = typeof raw === 'number' && Number.isInteger(raw)
          ? Math.min(99, Math.max(0, raw))
          : fallback;
        setConfigured((current) => ({ ...current, [tab]: next }));
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setConfigured((current) => ({ ...current, [tab]: fallback }));
      });
    return () => controller.abort();
  }, [api, configured, fallback, settingKey, tab]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void api
      .request<{
        items: readonly ReminderRow[];
        total: number;
        noDataSource?: boolean;
      }>({
        path: `home/reminders?tab=${tab}&days=${days}`,
        signal: controller.signal,
      })
      .then((page) => {
        if (!controller.signal.aborted)
          setResult({ key, items: page.items, noDataSource: page.noDataSource === true });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setResult({ key, items: [], noDataSource: false, error: cause });
      });
    return () => controller.abort();
  }, [api, days, key, ready, tab]);

  const current = result.key === key;
  const items = current ? result.items : [];
  const noDataSource = current && result.noDataSource === true;
  const error = current ? result.error : undefined;
  const loading = !current;
  const Icon = TAB_META[tab].icon;
  const listHref = tab === 'delivery' || tab === 'returns'
    ? reminderTabListHref(tab, linkAccess)
    : TAB_META[tab].href;
  const dayOptions = [...new Set([...DAYS, days])].sort((a, b) => a - b);

  return (
    <Card>
      <CardContent className='flex flex-col gap-3'>
        <div
          className='flex shrink-0 gap-1 overflow-x-auto'
          role='tablist'
          aria-label={t('dashboard.reminderTabs.tabList')}
        >
          {REMINDER_TABS.map((id) => (
            <Button
              key={id}
              role='tab'
              type='button'
              size='sm'
              variant={tab === id ? 'default' : 'outline'}
              aria-selected={tab === id}
              className='shrink-0'
              onClick={() => setTab(id)}
            >
              {t(`dashboard.reminderTabs.tab.${id}`)}
            </Button>
          ))}
        </div>
        <div className='flex items-center gap-1' aria-label={t('homeDelivery.days')}>
          {dayOptions.map((value) => (
            <Button
              key={value}
              size='sm'
              variant={days === value ? 'default' : 'outline'}
              aria-pressed={days === value}
              onClick={() => setOverrideDays(value)}
            >
              {value}
            </Button>
          ))}
        </div>
        {error !== undefined ? (
          <p role='alert' className='text-sm text-destructive'>
            {errorText(error, t)}
          </p>
        ) : null}
        <ul
          data-testid='home-reminder-tabs-list'
          role='tabpanel'
          className='flex flex-col divide-y divide-border'
        >
          {loading ? <li role='status'>{t('status.loading')}</li> : null}
          {!loading && items.length === 0 ? (
            <li className='flex flex-col items-center gap-2 p-2 text-center'>
              <Icon className='size-4 text-muted-foreground' aria-hidden />
              <p className='text-sm text-muted-foreground'>
                {noDataSource
                  ? t('dashboard.reminderTabs.noDataSource')
                  : t(`dashboard.reminderTabs.empty.${tab}`)}
              </p>
              <p className='text-sm text-muted-foreground'>
                {noDataSource
                  ? t('dashboard.reminderTabs.noDataSourceHint')
                  : t('dashboard.reminderTabs.emptyNext')}
              </p>
              {listHref === undefined ? null : (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to={listHref} />}
                >
                  <Icon data-icon='inline-start' />
                  {t('dashboard.reminderTabs.open')}
                </Button>
              )}
            </li>
          ) : null}
          {!loading && items.length > 0
            ? items.map((row) => {
                const linkable = reminderRowLinkable(row.href, linkAccess);
                const body = (
                  <>
                    <span className='font-medium'>{row.label}</span>
                    {row.party ? (
                      <span className='text-muted-foreground'>{row.party}</span>
                    ) : null}
                    <span className='tabular-nums'>{row.date}</span>
                    <span className={row.overdueDays > 0 ? 'text-destructive' : undefined}>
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
                    key={`${tab}-${row.id}`}
                    className='flex flex-wrap items-center justify-between gap-2 py-2'
                  >
                    {linkable ? (
                      <Link
                        to={row.href}
                        aria-label={`${t('homeDelivery.open')} ${row.label}`}
                        className='flex flex-wrap items-center gap-2 text-sm hover:underline'
                      >
                        {body}
                      </Link>
                    ) : (
                      <span className='flex flex-wrap items-center gap-2 text-sm'>
                        {body}
                      </span>
                    )}
                  </li>
                );
              })
            : null}
        </ul>
      </CardContent>
    </Card>
  );
}
