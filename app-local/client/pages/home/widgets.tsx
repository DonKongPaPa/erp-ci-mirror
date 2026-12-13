import { useApiClient } from '@nocobase/app-client';
import {
  useAuthorizationClient,
  useAuthorizationRevision,
  useCan,
  type AuthorizationRequirement,
} from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { ChartColumn, ClipboardCheck, FileText, type LucideIcon } from 'lucide-react';
import {
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Link } from 'react-router';

import { errorText } from '#components/erp/messages';
import { Button } from '#components/ui/button';
import { Card, CardContent } from '#components/ui/card';

import type { ReportBrief } from '../reports/model.js';
import {
  INVENTORY_SHORTCUTS,
  INVENTORY_SHORTCUTS_CONDITION,
  QUICK_ACTIONS,
  STATS_PERIODS,
  statsPeriodRange,
  type InventoryShortcut,
  type QuickAction,
  type StatsPeriod,
  type WidgetCondition,
} from './dashboard-config.js';

export interface WidgetProps {
  readonly roleKey: string;
  /** 「库存快捷入口」并入本块的按钮网格显示（编号与调整面板仍是两行，只是显示合成一块）。 */
  readonly mergedInventory?: boolean;
  /** R-086 第三批复刻：被忽略的提醒与回写；没有账户偏好时不传。 */
  readonly ignoredReminders?: readonly string[];
  readonly onIgnoredRemindersChange?: (next: readonly string[]) => void;
  /** RS-HOM-007：全局提醒天数偏好，只定提醒页签的默认天数。 */
  readonly reminderDays?: number;
}

/** 显示条件这道门不过就不挂载部件，里面数据端点也就不会发请求。 */
export function WidgetGate({
  condition,
  children,
}: {
  readonly condition: WidgetCondition;
  readonly children: ReactNode;
}): ReactElement | null {
  const check: AuthorizationRequirement | undefined =
    condition === 'all'
      ? undefined
      : condition === 'unrestricted'
        ? 'unrestricted'
        : condition;
  const { can, isPending } = useCan(check);
  if (isPending || (check !== undefined && !can)) return null;
  return <>{children}</>;
}

/** 部件内容的卡片：标题行由工作台画，这里只包内容，不再重复一块标题。 */
function WidgetCard({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <Card>
      <CardContent className='flex flex-col gap-3'>{children}</CardContent>
    </Card>
  );
}

/**
 * 快捷入口的按钮网格（R-093 第 1、2 节）：手机档（小于 md）两列，
 * md 到 xl 三列，xl 起四列，2xl 起六列 —— 列数跟着密度三档走，不用 sm 提前变三列。
 */
const TILE_GRID =
  'grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6';

type TileEntry = QuickAction | InventoryShortcut;

/**
 * 「图标 + 名称」的整块可点磁贴：图标在上、名称在下 —— 六列时一块很窄，
 * 横排会把长名称挤成几行，竖排放得下，也更像一排入口。
 * 最小尺寸用令牌给出：min-w-26 / min-h-18 在紧凑（--spacing 0.225rem）下约 94×65、
 * 默认（0.25rem）下 104×72，两套预设都达到 88×64。焦点样式用全局给
 * `a[href]` 的一套（styles.css），悬停与按钮一致。
 */
function ActionTile({ entry }: { readonly entry: TileEntry }): ReactElement | null {
  const { t } = useTranslation();
  const { can, isPending } = useCan(entry.requirement);
  if (isPending || !can) return null;
  const Icon = entry.icon;
  return (
    <Link
      to={entry.path}
      className='flex min-h-18 min-w-26 flex-col items-center justify-center gap-1 rounded-lg border border-border p-2 text-sm hover:bg-muted hover:text-foreground'
    >
      <Icon className='size-4 text-muted-foreground' aria-hidden />
      <span className='text-center leading-tight'>{t(entry.titleKey)}</span>
    </Link>
  );
}

export function QuickActionsWidget({
  roleKey,
  mergedInventory = false,
}: WidgetProps): ReactElement | null {
  const client = useAuthorizationClient();
  const revision = useAuthorizationRevision();
  const [visible, setVisible] = useState<readonly TileEntry[]>([]);
  useEffect(() => {
    const actions = QUICK_ACTIONS[roleKey] ?? QUICK_ACTIONS.staff ?? [];
    let alive = true;
    void Promise.all([
      Promise.all(
        actions.map(async (action) => ({
          entry: action,
          allowed: await client.can(action.requirement),
        })),
      ),
      // 并入显示时，库存快捷入口仍按部件自己的显示条件核对一遍。
      mergedInventory ? client.can(INVENTORY_SHORTCUTS_CONDITION) : Promise.resolve(false),
    ]).then(([roleResults, inventoryAllowed]) => {
      if (!alive) return;
      const quick = roleResults
        .filter((result) => result.allowed)
        .map((result) => result.entry);
      if (!inventoryAllowed) {
        setVisible(quick);
        return;
      }
      void Promise.all(
        INVENTORY_SHORTCUTS.map(async (entry) => ({
          entry,
          allowed: await client.can(entry.requirement),
        })),
      ).then((inventoryResults) => {
        if (alive)
          setVisible([
            ...quick,
            ...inventoryResults
              .filter((result) => result.allowed)
              .map((result) => result.entry),
          ]);
      });
    });
    return () => {
      alive = false;
    };
  }, [client, revision, roleKey, mergedInventory]);

  // 一块都看不到时整块不渲染。
  if (visible.length === 0) return null;
  return (
    <WidgetCard>
      <div className={TILE_GRID} data-testid='quick-access-grid'>
        {visible.map((entry) => (
          <ActionTile key={entry.id} entry={entry} />
        ))}
      </div>
    </WidgetCard>
  );
}

/** 待我处理的数字磁贴：名称在上（T5.1），大数字在下，整块可点。 */
function TaskTile({
  to,
  label,
  count,
  icon: Icon,
}: {
  readonly to: string;
  readonly label: string;
  readonly count: number;
  readonly icon: LucideIcon;
}): ReactElement {
  return (
    <Link
      to={to}
      className='flex min-h-16 flex-col items-center justify-center gap-1 rounded-lg border border-border p-3 hover:bg-muted hover:text-foreground'
    >
      <span className='flex items-center gap-1 text-sm text-muted-foreground'>
        <Icon className='size-4' aria-hidden />
        {label}
      </span>
      <span className='text-2xl font-semibold tabular-nums'>{count}</span>
    </Link>
  );
}

export function MyTasksWidget(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const [counts, setCounts] = useState({ mine: 0, tasks: 0 });
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const controller = new AbortController();
    // 两个列表端点默认只回一页（20 行），待办超过一页时按行数显示会少算。卡片带
    // `countOnly=true` 只要计数：`meta.total` 是服务端按权限裁剪、可见性过滤之后的真实
    // 总数，`data` 为空。回包没有 `meta.total` 时回落到按可见行数显示。
    const countOf = (body: { data?: unknown[]; meta?: { total?: unknown } }): number =>
      typeof body.meta?.total === 'number'
        ? body.meta.total
        : (body.data?.length ?? 0);
    void Promise.all([
      api.request<{ data?: unknown[]; meta?: { total?: unknown } }>({
        path: 'approvals/mine?countOnly=true',
        signal: controller.signal,
      }),
      api.request<{ data?: unknown[]; meta?: { total?: unknown } }>({
        path: 'approvals/tasks?countOnly=true',
        signal: controller.signal,
      }),
    ])
      .then(([mine, tasks]) => {
        if (!controller.signal.aborted)
          setCounts({ mine: countOf(mine), tasks: countOf(tasks) });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause);
      });
    return () => controller.abort();
  }, [api]);

  return (
    <WidgetCard>
      {error !== undefined ? (
        <p role='alert' className='text-sm text-destructive'>
          {errorText(error, t)}
        </p>
      ) : null}
      <div className='grid grid-cols-2 gap-3' data-testid='my-tasks-tiles'>
        <TaskTile
          to='/approvals/tasks'
          label={t('dashboard.tasks.approvals')}
          count={counts.tasks}
          icon={ClipboardCheck}
        />
        <TaskTile
          to='/approvals/mine'
          label={t('dashboard.tasks.mine')}
          count={counts.mine}
          icon={FileText}
        />
      </div>
    </WidgetCard>
  );
}

interface FinanceStatsBody {
  readonly salesRevenue: number;
  readonly purchaseExpense: number;
  readonly currency: string;
}

/**
 * R-086 复刻补齐（RS-HOM-001）：销售收入与采购支出两张统计卡，可切时间档。
 * 每张卡的显示条件是各自的财务单据读动作（incomeRecords.view / expenses.view）；
 * 金额是已确认财务单据的合计（2026-12-02 裁决①：不叠订单价格动作）。
 * 两张卡都没有时整块不渲染，数据请求也就不发。
 */
export function FinanceStatsWidget(): ReactElement | null {
  const { t, i18n } = useTranslation();
  const api = useApiClient();
  const income = useCan({
    resource: { type: 'composite', id: 'incomeRecords' },
    action: 'view',
  });
  const expense = useCan({
    resource: { type: 'composite', id: 'expenses' },
    action: 'view',
  });
  const [period, setPeriod] = useState<StatsPeriod>('month');
  const [stats, setStats] = useState<FinanceStatsBody>();
  const [error, setError] = useState<unknown>();
  const pending = income.isPending || expense.isPending;

  useEffect(() => {
    if (pending || (!income.can && !expense.can)) return;
    const controller = new AbortController();
    const range = statsPeriodRange(period, new Date());
    void api
      .request<FinanceStatsBody>({
        path: `home/finance-stats?from=${range.from}&to=${range.to}`,
        signal: controller.signal,
      })
      .then((body) => {
        if (!controller.signal.aborted) {
          setStats(body);
          setError(undefined);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause);
      });
    return () => controller.abort();
  }, [api, period, pending, income.can, expense.can]);

  if (pending || (!income.can && !expense.can)) return null;
  const cards = [
    {
      key: 'salesRevenue' as const,
      visible: income.can,
      label: t('dashboard.stats.salesRevenue'),
      amount: stats?.salesRevenue,
    },
    {
      key: 'purchaseExpense' as const,
      visible: expense.can,
      label: t('dashboard.stats.purchaseExpense'),
      amount: stats?.purchaseExpense,
    },
  ].filter((card) => card.visible);
  if (cards.length === 0) return null;
  const format = (amount: number | undefined): string =>
    amount === undefined
      ? '—'
      : new Intl.NumberFormat(i18n.language, {
          style: 'currency',
          currency: stats?.currency ?? 'CNY',
        }).format(amount);

  return (
    <WidgetCard>
      {error !== undefined ? (
        <p role='alert' className='text-sm text-destructive'>
          {errorText(error, t)}
        </p>
      ) : null}
      <div
        className='grid grid-cols-1 gap-3 sm:grid-cols-2'
        data-testid='home-finance-stats'
      >
        {cards.map((card) => (
          <div
            key={card.key}
            data-testid={`finance-stats-${card.key}`}
            className='flex flex-col gap-2 rounded-lg border border-border p-4'
          >
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span className='text-sm text-muted-foreground'>{card.label}</span>
              <div
                className='flex flex-wrap gap-1'
                role='group'
                aria-label={t('dashboard.stats.periodGroup', { label: card.label })}
              >
                {STATS_PERIODS.map((option) => (
                  <Button
                    key={option}
                    size='sm'
                    variant={period === option ? 'secondary' : 'ghost'}
                    aria-pressed={period === option}
                    onClick={() => setPeriod(option)}
                  >
                    {t(`dashboard.stats.period.${option}`)}
                  </Button>
                ))}
              </div>
            </div>
            <p className='text-2xl font-semibold tabular-nums'>
              {format(card.amount)}
            </p>
          </div>
        ))}
      </div>
    </WidgetCard>
  );
}

/**
 * 「设为常用」与报表名称都归 R-078：部件只读 GET /reports/favorites，
 * 返回的 brief 自带 titleKey，点开走报表中心的 `?key=` 选中同一张报表。
 * 没有入口动作就不发请求；没设过常用（或读失败）仍保留原来的引导空态。
 */
export function FavoriteReportsWidget(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const view = useCan({
    resource: { type: 'composite', id: 'reports' },
    action: 'view',
  });
  // null = 还没读到；空数组才是有意为空，二者都落回原来的空态。
  const [favorites, setFavorites] = useState<readonly ReportBrief[] | null>(null);
  useEffect(() => {
    if (view.isPending || !view.can) return;
    const controller = new AbortController();
    void api.request<{ items: readonly ReportBrief[] }>({
      path: 'reports/favorites', signal: controller.signal,
    })
      .then((body) => {
        if (!controller.signal.aborted) setFavorites(body.items);
      })
      .catch(() => {
        // 读不到常用时退回引导空态，不把后端原文抛给用户。
        if (!controller.signal.aborted) setFavorites([]);
      });
    return () => controller.abort();
  }, [api, view.isPending, view.can]);

  return (
    <WidgetCard>
      {favorites !== null && favorites.length > 0 ? (
        <>
          <div className='flex flex-col gap-1' data-testid='favorite-reports-list'>
            {favorites.map((item) => (
              <Link
                key={item.key}
                to={`/reports?key=${encodeURIComponent(item.key)}`}
                className='flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted hover:text-foreground'
              >
                <ChartColumn className='size-4 shrink-0 text-muted-foreground' aria-hidden />
                <span className='min-w-0 truncate'>{t(item.titleKey)}</span>
              </Link>
            ))}
          </div>
          {/* RS-HOM-010 口径③：入口是原生链接，Ctrl（⌘）点选由浏览器开新标签。 */}
          <p
            data-testid='favorite-reports-ctrl-hint'
            className='px-3 text-xs text-muted-foreground'
          >
            {t('dashboard.reports.ctrlHint')}
          </p>
        </>
      ) : (
        /* 空态有内容（R-093 第 1 节第 6 条）：图标、一句「为什么空、下一步做什么」，
           加一个带图标的入口进报表中心（/reports，R-078）。 */
        <div
          data-testid='favorite-reports-empty'
          className='flex flex-col items-center gap-2 p-2 text-center'
        >
          <ChartColumn className='size-4 text-muted-foreground' aria-hidden />
          <p className='text-sm text-muted-foreground'>{t('dashboard.reports.empty')}</p>
          {!view.isPending && view.can ? (
            <Button variant='outline' nativeButton={false} render={<Link to='/reports' />}>
              <ChartColumn data-icon='inline-start' />
              {t('dashboard.reports.open')}
            </Button>
          ) : null}
        </div>
      )}
    </WidgetCard>
  );
}

export function InventoryShortcutsWidget(): ReactElement {
  return (
    <WidgetCard>
      <div className={TILE_GRID} data-testid='inventory-shortcuts-grid'>
        {INVENTORY_SHORTCUTS.map((entry) => (
          <ActionTile key={entry.id} entry={entry} />
        ))}
      </div>
    </WidgetCard>
  );
}
