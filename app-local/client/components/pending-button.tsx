import { usePendingFeedback } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { cn } from 'cn';
import { Button } from '#components/ui/button';
import { ACTION_ICONS, type ActionIconKey } from '#lib/action-icons';
import { BrandLoadingMark } from './brand-loading-mark.js';

interface GroupMember {
  readonly isBusy: () => boolean;
  /** 不等 React 重渲染：同一个 JS 任务里下一次读 DOM 已是置忙。 */
  readonly markBusyNow: () => void;
  readonly restoreNow: () => void;
}

interface GroupFormBinding {
  count: number;
  readonly listener: (event: Event) => void;
}

/**
 * 一个「提交动作」的锁（R-146）：同一表单里共用一个处理函数的提交按钮、
 * 以及回车触发的 form submit，都挂在同一个 lock group 上，不是每个按钮各锁各的。
 */
interface ActionLockGroup {
  active: boolean;
  pendingPromises: number;
  allowSubmit: number;
  checkScheduled: boolean;
  formCleanupTimer?: () => void;
  readonly members: Set<GroupMember>;
  readonly forms: Map<HTMLFormElement, GroupFormBinding>;
  readonly listeners: Set<() => void>;
}

const namedGroups = new Map<string, { group: ActionLockGroup; refs: number }>();

function createGroup(): ActionLockGroup {
  return {
    active: false,
    pendingPromises: 0,
    allowSubmit: 0,
    checkScheduled: false,
    members: new Set(),
    forms: new Map(),
    listeners: new Set(),
  };
}

function acquireGroup(key: string): ActionLockGroup {
  const existing = namedGroups.get(key);
  if (existing) {
    existing.refs += 1;
    return existing.group;
  }
  const group = createGroup();
  namedGroups.set(key, { group, refs: 1 });
  return group;
}

function dropKeyedGroup(key: string): void {
  const entry = namedGroups.get(key);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  for (const [form, binding] of entry.group.forms) {
    form.removeEventListener('submit', binding.listener);
  }
  entry.group.forms.clear();
  entry.group.members.clear();
  entry.group.listeners.clear();
  namedGroups.delete(key);
}

function notifyGroup(group: ActionLockGroup): void {
  for (const listener of group.listeners) listener();
}

function anyMemberBusy(group: ActionLockGroup): boolean {
  for (const member of group.members) {
    if (member.isBusy()) return true;
  }
  return false;
}

function releaseGroup(group: ActionLockGroup): void {
  if (!group.active) return;
  group.active = false;
  group.pendingPromises = 0;
  group.allowSubmit = 0;
  group.checkScheduled = false;
  group.formCleanupTimer?.();
  group.formCleanupTimer = undefined;
  for (const member of group.members) member.restoreNow();
  notifyGroup(group);
}

function engageGroup(group: ActionLockGroup): boolean {
  if (group.active) return false;
  group.active = true;
  group.pendingPromises = 0;
  group.allowSubmit = 0;
  group.checkScheduled = false;
  group.formCleanupTimer?.();
  group.formCleanupTimer = undefined;
  for (const member of group.members) member.markBusyNow();
  notifyGroup(group);
  return true;
}

/** 等这一轮渲染与所有成员的 layout effect 收完，再决定是否解锁。 */
function scheduleGroupCheck(group: ActionLockGroup): void {
  if (!group.active || group.checkScheduled) return;
  group.checkScheduled = true;
  queueMicrotask(() => {
    group.checkScheduled = false;
    if (!group.active) return;
    if (group.pendingPromises > 0) return;
    if (anyMemberBusy(group)) return;
    releaseGroup(group);
  });
}

function attachGroupToForm(
  group: ActionLockGroup,
  form: HTMLFormElement,
): () => void {
  const existing = group.forms.get(form);
  if (existing) {
    existing.count += 1;
    return () => {
      const current = group.forms.get(form);
      if (!current) return;
      current.count -= 1;
      if (current.count <= 0) {
        form.removeEventListener('submit', current.listener);
        group.forms.delete(form);
      }
    };
  }
  const listener = (event: Event): void => {
    if (!group.active) {
      // 回车触发的第一次提交：和点击共用同一把锁，放行给 React 的 onSubmit。
      engageGroup(group);
      return;
    }
    if (group.allowSubmit > 0) {
      // 本次 submit 是刚点击的 submit 按钮引起的，已在 click 上锁，不重复计数。
      group.allowSubmit -= 1;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  };
  form.addEventListener('submit', listener);
  const binding: GroupFormBinding = { count: 1, listener };
  group.forms.set(form, binding);
  return () => {
    const current = group.forms.get(form);
    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) {
      form.removeEventListener('submit', current.listener);
      group.forms.delete(form);
    }
  };
}

export interface PendingButtonProps extends Omit<
  ComponentProps<typeof Button>,
  'children' | 'className' | 'render' | 'nativeButton'
> {
  readonly busy: boolean;
  readonly identity?: unknown;
  readonly pendingLabel?: string;
  readonly longWaitLabel?: string;
  /** 主操作键：从 action-icons 取图标放文字左边；没有对应图标的动作不传。 */
  readonly action?: ActionIconKey;
  /**
   * 提交按钮默认在点击当下同步上锁并同步置忙（R-146）：同一个 JS 任务里的第二击
   * 不调用处理函数，读到的 DOM 已经是 `aria-busy="true"`，重渲染完成前就挡得住。
   * 必须每次点击都生效的用法（展开、切换、连续加减）显式传 `false`，不改语义。
   */
  readonly syncLock?: boolean;
  /**
   * 同一提交动作共用一把锁的键（R-146）：同一表单里的多个提交按钮与回车提交传同一个
   * 键（通常用表单的 `formId`），由一个按钮锁住后其余按钮同样同步置忙。
   */
  readonly lockGroup?: string;
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * 提交按钮。`busy` 由页面 / useSubmission 的提交控制器提供；除了它之外，本组件还负责
 * 点击当下到提交结束这一段的同步锁与同步置忙（R-146）：
 * - 点击后立刻写 `aria-busy="true"` 并上锁，不等 React 重渲染；
 * - 锁属于「提交动作」（`lockGroup` 同一键或同一表单的 submit 共享），不是只属于按钮；
 * - 关联表单的回车 submit 走同一把锁；
 * - 页面把 `busy` 置真之后由 `busy` 接管置忙，`busy` 回落时一起解锁；
 * - 处理函数同步返回且没有置忙（例如校验没过、打开确认框）时，在当前任务后解锁。
 */
export function PendingButton({
  busy,
  identity,
  pendingLabel,
  longWaitLabel,
  action,
  syncLock = true,
  lockGroup,
  children,
  ref,
  disabled,
  className,
  onClick,
  form,
  'aria-label': ariaLabel,
  ...props
}: PendingButtonProps): ReactElement {
  const { t } = useTranslation();
  const Icon = action ? ACTION_ICONS[action] : undefined;
  const anchorRef = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => anchorRef.current!, []);

  const busyRef = useRef(busy);
  const disabledRef = useRef(Boolean(disabled));
  const groupRef = useRef<ActionLockGroup | null>(null);
  const [groupActive, setGroupActive] = useState(false);

  const ensureGroup = useCallback((): ActionLockGroup => {
    if (groupRef.current === null) {
      groupRef.current =
        lockGroup === undefined ? createGroup() : acquireGroup(lockGroup);
    }
    return groupRef.current;
  }, [lockGroup]);

  const [member] = useState<GroupMember>(() => ({
    isBusy: () => busyRef.current,
    markBusyNow: () => {
      const element = anchorRef.current;
      if (element) element.setAttribute('aria-busy', 'true');
    },
    restoreNow: () => {
      const element = anchorRef.current;
      if (!element) return;
      const stillBusy = busyRef.current;
      element.setAttribute('aria-busy', String(stillBusy));
      element.disabled = Boolean(disabledRef.current || stillBusy);
    },
  }));

  useLayoutEffect(() => {
    if (lockGroup === undefined) return;
    ensureGroup();
    return () => dropKeyedGroup(lockGroup);
  }, [ensureGroup, lockGroup]);

  useLayoutEffect(() => {
    if (!syncLock) return;
    const group = ensureGroup();
    const update = (): void => setGroupActive(group.active);
    group.listeners.add(update);
    return () => {
      group.listeners.delete(update);
    };
  }, [ensureGroup, syncLock]);

  useLayoutEffect(() => {
    if (!syncLock) return;
    const group = ensureGroup();
    group.members.add(member);
    return () => {
      group.members.delete(member);
    };
  }, [ensureGroup, member, syncLock]);

  useLayoutEffect(() => {
    if (!syncLock) return;
    const formElement = anchorRef.current?.form ?? null;
    if (!formElement) return;
    // 同一 lock group 对同一表单只挂一条；落在表单里的提交按钮与回车提交共用这把锁。
    return attachGroupToForm(ensureGroup(), formElement);
  }, [ensureGroup, form, syncLock]);

  useLayoutEffect(() => {
    busyRef.current = busy;
    disabledRef.current = Boolean(disabled);
    if (!syncLock) return;
    const group = ensureGroup();
    if (group.active) scheduleGroupCheck(group);
  });

  const effectiveBusy = busy || (syncLock && groupActive);
  const feedback = usePendingFeedback(effectiveBusy, identity);
  const label =
    pendingLabel ?? t('pendingFeedback.working', { defaultValue: 'Working…' });
  const message = feedback.longWaiting
    ? (longWaitLabel ??
      t('pendingFeedback.longWait', {
        defaultValue: 'This is taking longer than usual. You can keep waiting.',
      }))
    : label;

  const handleClick: ComponentProps<typeof Button>['onClick'] = syncLock
    ? (event) => {
        const group = ensureGroup();
        if (group.active || busyRef.current || event.currentTarget.disabled) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (!engageGroup(group)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        let result: unknown;
        try {
          result = onClick?.(event);
        } catch (error) {
          releaseGroup(group);
          throw error;
        }
        if (event.currentTarget.type === 'submit' && !event.defaultPrevented) {
          // 这次点击随后引发的原生 submit 事件属于同一次动作，由表单监听放行。
          group.allowSubmit += 1;
          const allowed = group.allowSubmit;
          group.formCleanupTimer?.();
          const timer = globalThis.setTimeout(() => {
            if (group.allowSubmit >= allowed) group.allowSubmit -= 1;
          }, 0);
          group.formCleanupTimer = () => globalThis.clearTimeout(timer);
        }
        if (
          result !== null &&
          typeof result === 'object' &&
          typeof (result as PromiseLike<unknown>).then === 'function'
        ) {
          group.pendingPromises += 1;
          const settle = (): void => {
            group.pendingPromises = Math.max(0, group.pendingPromises - 1);
            if (group.pendingPromises > 0) return;
            scheduleGroupCheck(group);
          };
          void Promise.resolve(result).then(settle, settle);
        }
      }
    : onClick;

  return (
    <>
      <Button
        {...props}
        form={form}
        ref={anchorRef}
        disabled={disabled || effectiveBusy}
        aria-busy={effectiveBusy}
        aria-label={feedback.visible ? label : ariaLabel}
        className={cn('motion-reduce:transition-none', className)}
        onClick={handleClick}
      >
        <span className='grid'>
          <span
            className={cn(
              'col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5',
              feedback.visible && 'invisible',
            )}
            aria-hidden={feedback.visible || undefined}
          >
            {Icon ? (
              <Icon data-icon='inline-start' aria-hidden='true' />
            ) : null}
            {children}
          </span>
          <span
            className={cn(
              'col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5',
              !feedback.visible && 'invisible',
            )}
            aria-hidden='true'
          >
            <BrandLoadingMark className='size-4 text-current' />
            {label}
          </span>
        </span>
      </Button>
      <Tooltip.Root open={feedback.longWaiting}>
        <Tooltip.Portal>
          <Tooltip.Positioner
            anchor={anchorRef}
            side='top'
            sideOffset={8}
            collisionPadding={12}
            // The hint only explains the wait; it must not block the controls it covers.
            className='pointer-events-none z-50'
          >
            <Tooltip.Popup
              data-slot='pending-hint'
              aria-hidden='true'
              className='max-w-64 rounded-md bg-foreground px-3 py-2 text-xs text-background shadow-md'
            >
              {message}
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
      {feedback.visible && (
        <span className='sr-only' role='status' aria-live='polite'>
          {message}
        </span>
      )}
    </>
  );
}
