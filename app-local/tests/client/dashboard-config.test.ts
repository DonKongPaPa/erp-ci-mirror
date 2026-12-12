import { PackagePlus } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { ACTION_ICONS } from '../../client/lib/action-icons.js';
import {
  DEFAULT_ROLE,
  INVENTORY_SHORTCUTS,
  QUICK_ACTIONS,
  ROLE_DEFAULTS,
  ROLE_WIDGETS,
  WIDGETS,
  MAX_REMINDER_DAYS,
  REMINDER_TABS,
  WIDGET_PREFERENCES_VERSION,
  type DashboardPreference,
  type WidgetId,
  parseDashboardPreference,
  parseReminderDays,
  resolveWidgets,
} from '../../client/pages/home/dashboard-config.js';
import {
  ROLE_MARKERS,
  resolveRoleKey,
} from '../../client/pages/home/use-dashboard-role.js';

const ids = WIDGETS.map((widget) => widget.id);

describe('dashboard registry and role defaults (R-086)', () => {
  it('registers every first-batch widget with a display condition', () => {
    // 2026-12-02：`financeStats`（R-086 销售收入与采购支出统计卡，提交 3fca5bac）加进注册表时
    // 没同步这条钉值，主线红了半日才被 #740 的全仓回归抓到。widget 是有意加的：组件在
    // `widgets.tsx` 的 FinanceStatsWidget、注册在 `widget-registry.tsx`、六个角色的默认
    // 列表里都有它 —— 所以这里补的是钉值，不是删掉那个 widget。
    expect(ids).toEqual([
      'quickActions',
      'financeStats',
      'myTasks',
      'deliveryReminders',
      'favoriteReports',
      'inventoryShortcuts',
      'reminderTabs',
      // RS-HOM-006 日程月历：有意新增的部件，组件、注册表与九个角色的默认清单都在。
      'calendar',
    ]);
    expect(new Set(ids).size).toBe(WIDGETS.length);
    for (const widget of WIDGETS) {
      expect(widget.titleKey).toMatch(/^dashboard\.widgets\./u);
      expect(widget.condition).toBeDefined();
    }
  });

  it('keeps every role default and role allowance within the registry, without duplicates', () => {
    for (const [role, widgets] of Object.entries(ROLE_DEFAULTS)) {
      expect(widgets.length).toBeGreaterThan(0);
      expect(new Set(widgets).size).toBe(widgets.length);
      for (const id of widgets) expect(ids).toContain(id);
      expect(widgets).toContain('deliveryReminders');
      expect(ROLE_WIDGETS[role]).toBeDefined();
      for (const id of ROLE_WIDGETS[role]) expect(ids).toContain(id);
      for (const id of widgets) expect(ROLE_WIDGETS[role]).toContain(id);
    }
    expect(ROLE_DEFAULTS[DEFAULT_ROLE]).toBeDefined();
    expect(Object.keys(ROLE_MARKERS).length).toBeGreaterThan(0);
  });
});

describe('eight reminder tabs and global days (RS-HOM-007)', () => {
  it('pins the eight tab ids in the old system order', () => {
    expect(REMINDER_TABS).toEqual([
      'delivery', 'tasks', 'production', 'workOrders',
      'operations', 'expiring', 'expired', 'returns',
    ]);
  });

  it('accepts only integer days from 0 to 99', () => {
    expect(parseReminderDays(0)).toBe(0);
    expect(parseReminderDays(30)).toBe(30);
    expect(parseReminderDays(MAX_REMINDER_DAYS)).toBe(MAX_REMINDER_DAYS);
    for (const bad of [-1, MAX_REMINDER_DAYS + 1, 1.5, '7', null, undefined, 7n]) {
      expect(parseReminderDays(bad)).toBeUndefined();
    }
  });
});

describe('per-account overrides', () => {
  const preference = (
    widgets: readonly { id: WidgetId; collapsed: boolean }[],
  ): DashboardPreference => ({ widgets });
  const versioned = (
    version: number,
    widgets: readonly { id: WidgetId; collapsed: boolean }[],
  ): DashboardPreference => ({ version, widgets });

  it('uses the role default when no override is stored', () => {
    expect(resolveWidgets('warehouse', undefined, ROLE_WIDGETS.warehouse)).toEqual(
      ROLE_DEFAULTS.warehouse.map((id) => ({ id, collapsed: false })),
    );
  });

  it('fills in widgets added after the stored preference version', () => {
    // 点验抓到的老账号：偏好里存着第一批五个部件，没有统计卡与八个提醒页签。
    const stored = preference([
      { id: 'quickActions', collapsed: false },
      { id: 'myTasks', collapsed: false },
      { id: 'deliveryReminders', collapsed: false },
      { id: 'favoriteReports', collapsed: false },
      { id: 'inventoryShortcuts', collapsed: false },
    ]);
    expect(
      resolveWidgets('root', stored, ROLE_WIDGETS.root).map((entry) => entry.id),
    ).toEqual([
      // 用户排的五个在前，新增的统计卡、提醒页签与日程月历按角色默认的相对顺序追加。
      'quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports',
      'inventoryShortcuts', 'financeStats', 'reminderTabs', 'calendar',
    ]);
  });

  it('keeps user order and collapse flags, inserting new widgets by role-default order', () => {
    const stored = preference([
      { id: 'myTasks', collapsed: true },
      { id: 'quickActions', collapsed: false },
    ]);
    expect(resolveWidgets('root', stored, ROLE_WIDGETS.root)).toEqual([
      { id: 'myTasks', collapsed: true },
      { id: 'quickActions', collapsed: false },
      { id: 'financeStats', collapsed: false },
      { id: 'reminderTabs', collapsed: false },
      { id: 'calendar', collapsed: false },
    ]);
  });

  it('keeps the stored order and collapse flags after merging', () => {
    const stored = preference([
      { id: 'deliveryReminders', collapsed: true },
      { id: 'quickActions', collapsed: false },
    ]);
    expect(resolveWidgets('warehouse', stored, ROLE_WIDGETS.warehouse)).toEqual([
      { id: 'deliveryReminders', collapsed: true },
      { id: 'quickActions', collapsed: false },
      { id: 'reminderTabs', collapsed: false },
      { id: 'calendar', collapsed: false },
    ]);
  });

  it('does not re-add a widget hidden after the version was stamped', () => {
    // 「调整」面板的取消勾选就是 R-086 验收第 2 条的隐藏：取消后写回带当前版本，
    // 下一刷不能把用户主动藏掉的提醒页签又补回来。
    const stored = versioned(WIDGET_PREFERENCES_VERSION, [
      { id: 'quickActions', collapsed: false },
      { id: 'myTasks', collapsed: false },
    ]);
    expect(
      resolveWidgets('staff', stored, ROLE_WIDGETS.staff).map((entry) => entry.id),
    ).toEqual(['quickActions', 'myTasks']);
  });

  it('does not add a new widget the role is not allowed to see', () => {
    const stored = preference([{ id: 'quickActions', collapsed: false }]);
    expect(
      resolveWidgets('root', stored, ['quickActions']).map((entry) => entry.id),
    ).toEqual(['quickActions']);
  });

  it('drops identifiers the role is not allowed to see (intersection)', () => {
    const stored = preference([
      { id: 'inventoryShortcuts', collapsed: false },
      { id: 'quickActions', collapsed: false },
      { id: 'deliveryReminders', collapsed: false },
    ]);
    // purchasing never gets the warehouse-only widget, even when it is in the preference;
    // 允许范围内的新增部件照常补进来。
    expect(
      resolveWidgets('purchase', stored, ROLE_WIDGETS.purchase).map(
        (entry) => entry.id,
      ),
    ).toEqual(['quickActions', 'deliveryReminders', 'reminderTabs', 'calendar']);
  });

  it('drops unknown identifiers and duplicates', () => {
    const stored = {
      widgets: [
        { id: 'quickActions', collapsed: false },
        { id: 'not-a-widget', collapsed: false },
        { id: 'quickActions', collapsed: true },
      ],
    };
    // 未知编号与重复编号仍被丢掉；版本之后才有的提醒页签照常补进来。
    expect(
      resolveWidgets('staff', stored as unknown as DashboardPreference, ROLE_WIDGETS.staff),
    ).toEqual([
      { id: 'quickActions', collapsed: false },
      { id: 'reminderTabs', collapsed: false },
      { id: 'calendar', collapsed: false },
    ]);
  });

  it('accepts a valid stored value and rejects malformed or oversized ones', () => {
    const valid = {
      widgets: [{ id: 'quickActions', collapsed: false }],
    };
    // 老偏好没有版本字段，按 v1 读；带当前版本的原样收下。
    expect(parseDashboardPreference(valid)).toEqual({
      version: 1,
      widgets: valid.widgets,
    });
    expect(
      parseDashboardPreference({
        version: WIDGET_PREFERENCES_VERSION,
        widgets: valid.widgets,
      }),
    ).toEqual({ version: WIDGET_PREFERENCES_VERSION, widgets: valid.widgets });
    for (const bad of [0, WIDGET_PREFERENCES_VERSION + 1, 1.5, '2', null]) {
      expect(parseDashboardPreference({ ...valid, version: bad })).toBeUndefined();
    }
    expect(parseDashboardPreference({ widgets: 'quickActions' })).toBeUndefined();
    expect(
      parseDashboardPreference({
        widgets: [{ id: 'unknown', collapsed: false }],
      }),
    ).toBeUndefined();
    expect(
      parseDashboardPreference({
        widgets: [
          { id: 'quickActions', collapsed: false, note: 'x'.repeat(5000) },
        ],
      }),
    ).toBeUndefined();
  });
});

describe('dashboard entry icons (R-093)', () => {
  it('gives the new-inbound action the create glyph but keeps the page glyph on inboundOrders', () => {
    const inbounds = Object.values(QUICK_ACTIONS)
      .flat()
      .filter((entry) => entry.id === 'inventoryInbound');
    expect(inbounds.length).toBeGreaterThan(0);
    for (const entry of inbounds)
      expect(
        entry.icon,
        `${entry.titleKey} 应取映射表的 create 图标`,
      ).toBe(ACTION_ICONS.create);
    expect(
      INVENTORY_SHORTCUTS.find((entry) => entry.id === 'inboundOrders')?.icon,
    ).toBe(PackagePlus);
  });
});

describe('role markers', () => {
  it('recognizes root first and falls back to the ordinary employee', () => {
    const all = () => true;
    expect(resolveRoleKey(all)).toBe('root');
    expect(resolveRoleKey(() => false)).toBe(DEFAULT_ROLE);
  });

  it('picks a business role from its defining page grant', () => {
    const can = (check: { resource?: { id?: string } }): boolean =>
      check.resource?.id === 'stock';
    expect(resolveRoleKey(can as Parameters<typeof resolveRoleKey>[0])).toBe(
      'warehouse',
    );
  });
});
