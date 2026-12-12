import { useApiClient } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { cn } from 'cn';
import { CalendarDays } from 'lucide-react';
import {
  useEffect,
  useState,
  type ComponentProps,
  type ReactElement,
} from 'react';
import type { DayButton, Locale } from 'react-day-picker';
import { enUS, zhCN } from 'react-day-picker/locale';
import { Link } from 'react-router';

import { Calendar, CalendarDayButton } from '#components/ui/calendar';
import { Card, CardContent } from '#components/ui/card';

import type { WidgetProps } from './widgets.js';

/**
 * RS-HOM-006 日程提醒月历。数据源是已有的 GET /home/reminders（销售 / 采购订单交期 +
 * 待办到期），不新建日程表、不新增端点：两份都按 99 天窗口读，才盖得住当前月。
 * 只显示编号、基准日与详情链接，不碰单价、金额与联系方式。
 */
interface ReminderRow {
  readonly id: string;
  readonly label: string;
  readonly date: string;
  readonly href: string;
}

interface CalendarEvent extends ReminderRow {
  readonly kind: 'delivery' | 'tasks';
}

const SOURCE_TABS = ['delivery', 'tasks'] as const;
const pad = (value: number): string => String(value).padStart(2, '0');
const dayKey = (date: Date): string =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

interface DayButtonMeta {
  readonly countFor: (date: Date) => number;
  readonly labelFor: (count: number) => string;
  readonly locale: Partial<Locale>;
}

/**
 * 格子里的小数字既是「当天几件事」，也是测试与读屏能认的事件标记。
 * 组件定义留在模块顶层（eslint 不许在组件里嵌套定义组件），变化的数据由工厂闭包带入。
 */
function createEventDayButton(meta: DayButtonMeta) {
  return function EventDayButton(
    props: ComponentProps<typeof DayButton>,
  ): ReactElement {
    const count = meta.countFor(props.day.date);
    return (
      <CalendarDayButton
        {...props}
        locale={meta.locale}
        data-testid='home-calendar-day'
        className={cn(
          props.className,
          props.modifiers.outside && 'text-muted-foreground',
        )}
      >
        {props.children}
        {count > 0 ? (
          <span
            data-testid='home-calendar-day-count'
            className='text-xs font-medium text-primary'
            aria-label={meta.labelFor(count)}
          >
            {count}
          </span>
        ) : null}
      </CalendarDayButton>
    );
  };
}

/** 组件复用检查：这里用的都是项目内已有的 ui 件，不自建日历、不引新依赖。 */
export function HomeCalendarWidget(_props: WidgetProps): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const dayPickerLocale = locale.startsWith('zh') ? zhCN : enUS;

  const [events, setEvents] = useState<readonly CalendarEvent[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [month, setMonth] = useState(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  );
  const [selected, setSelected] = useState<Date | undefined>();

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all(
      SOURCE_TABS.map(async (kind) => {
        const page = await api.request<{ readonly items: readonly ReminderRow[] }>({
          path: `home/reminders?tab=${kind}&days=99`,
          signal: controller.signal,
        });
        return page.items.map(
          (row): CalendarEvent => ({
            id: row.id,
            label: row.label,
            date: row.date,
            href: row.href,
            kind,
          }),
        );
      }),
    )
      .then((groups) => {
        if (!controller.signal.aborted) {
          setEvents(groups.flat());
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setEvents([]);
          setLoaded(true);
        }
      });
    return () => controller.abort();
  }, [api]);

  const byDay = new Map<string, readonly CalendarEvent[]>();
  for (const event of events) {
    const key = event.date;
    byDay.set(key, [...(byDay.get(key) ?? []), event]);
  }
  const monthPrefix = `${month.getFullYear()}-${pad(month.getMonth() + 1)}-`;
  const monthEvents = events.filter((event) => event.date.startsWith(monthPrefix));
  const selectedEvents = selected ? (byDay.get(dayKey(selected)) ?? []) : [];

  const EventDayButton = createEventDayButton({
    countFor: (date) => byDay.get(dayKey(date))?.length ?? 0,
    labelFor: (count) => t('dashboard.calendar.count', { count }),
    locale: dayPickerLocale,
  });

  return (
    <Card data-testid='home-calendar'>
      <CardContent className='flex flex-col gap-3'>
        <div className='flex justify-center'>
          <Calendar
            mode='single'
            month={month}
            onMonthChange={setMonth}
            selected={selected}
            onSelect={setSelected}
            showOutsideDays={false}
            components={{ DayButton: EventDayButton }}
          />
        </div>
        {loaded && monthEvents.length === 0 ? (
          <div
            data-testid='home-calendar-empty'
            className='flex flex-row items-center gap-2 rounded-lg border border-border p-4'
          >
            <CalendarDays className='size-4 text-muted-foreground' aria-hidden />
            <span className='text-sm text-muted-foreground'>
              {t('dashboard.calendar.emptyMonth')}
            </span>
          </div>
        ) : null}
        {selected ? (
          <div
            data-testid='home-calendar-day-detail'
            className='flex min-w-0 flex-col gap-2'
          >
            <p className='text-sm font-medium'>
              {t('dashboard.calendar.eventsOn', {
                date: selected.toLocaleDateString(locale),
              })}
            </p>
            {selectedEvents.length === 0 ? (
              <p className='text-sm text-muted-foreground'>
                {t('dashboard.calendar.emptyDay')}
              </p>
            ) : (
              <ul className='flex min-w-0 flex-col gap-1'>
                {selectedEvents.map((event) => (
                  <li
                    key={`${event.kind}:${event.id}`}
                    className='flex min-w-0 items-center gap-2 text-sm'
                  >
                    <Link
                      to={event.href}
                      className='min-w-0 break-words underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                    >
                      {event.label}
                    </Link>
                    <span className='shrink-0 text-xs text-muted-foreground'>
                      {t(`dashboard.calendar.kind.${event.kind}`)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
