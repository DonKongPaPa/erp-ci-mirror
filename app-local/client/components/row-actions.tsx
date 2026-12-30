import {
  createElement,
  useContext,
  type ComponentProps,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { RowActionCardContext } from './row-action-card-context.js';
import { EllipsisVerticalIcon } from 'lucide-react';
import { Button } from '#components/ui/button';
import { iconForAction, type ActionIconKey } from '#lib/action-icons';
import { iconForRowAction } from '#lib/row-action-icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/ui/dropdown-menu';

/** One action on a table row or phone card. */
export interface RowAction {
  /** Stable identifier; `exposed` names actions by it and it selects the action icon. */
  readonly key: string;
  /** 覆盖动作键推出的图标；用于键与动作名不一致的菜单项。 */
  readonly icon?: ActionIconKey;
  /** A verb only, such as "Edit": the row names the record (C3). */
  readonly label: ReactNode;
  readonly onClick?: () => void;
  /** The element the action renders as, such as `<Link to={…} />` for a child route. */
  readonly render?: ReactElement;
  /** Delete and other destructive actions: placed last, after a separator, in the destructive style. */
  readonly destructive?: boolean;
  /** Unavailable for now, such as while the action runs; hide what the viewer may never do instead. */
  readonly disabled?: boolean;
}

export interface RowActionsProps {
  /** Accessible name of the menu trigger, naming the record: "Actions for Apollo". */
  readonly label: string;
  /**
   * The row's actions in their stable order. Leave out what the viewer may not do; `false`, `null` and `undefined`
   * entries are skipped, so `canDelete && { … }` works.
   */
  readonly actions: readonly (RowAction | false | null | undefined)[];
  /**
   * Keys of actions shown as buttons before the menu. Only for an action the user or a confirmed page design asked
   * to show outside the menu; every other action stays in it. Never chosen by how often an action is used.
   */
  readonly exposed?: readonly string[];
}
// Menu items render in a portal, but React events still bubble to the row: a click on the trigger or an item must
// not also run the row's own click handler.
function stop(event: MouseEvent): void {
  event.stopPropagation();
}

/**
 * The actions of one table row (T1.5): one icon-only ghost "⋮" button at the end of the row opening a menu, the same
 * on every row and every page, and nothing at all when the viewer has no action on the record. `DataTable` hands the
 * same cell to the row's phone card.
 */
export function RowActions({
  label,
  actions,
  exposed = [],
}: RowActionsProps): ReactElement | null {
  const available = actions.filter((action): action is RowAction =>
    Boolean(action),
  );
  const outside = available.filter((action) => exposed.includes(action.key));
  const inside = available.filter((action) => !exposed.includes(action.key));
  const regular = inside.filter((action) => !action.destructive);
  const destructive = inside.filter((action) => action.destructive);
  const inCard = useContext(RowActionCardContext);
  if (available.length === 0) return null;
  return (
    // ui-component-exception: 容器只把行点击停下来（stop）以免打开行详情，自身不响应鼠标或键盘
    <div
      data-slot='row-actions'
      // 容器只把行点击停下来，自身不是控件。
      role='presentation'
      className='flex items-center justify-end gap-1 whitespace-nowrap'
      onClick={stop}
    >
      {outside.map((action) => {
        const glyph = action.icon
          ? iconForAction(action.icon)
          : iconForRowAction(action.key, action.label);
        return (
          <Button
            key={action.key}
            variant={action.destructive ? 'destructive' : 'ghost'}
            size='sm'
            disabled={action.disabled}
            onClick={action.onClick}
            {...(action.render
              ? { render: action.render, nativeButton: false }
              : {})}
          >
            {glyph
              ? createElement(glyph, {
                  'data-icon': 'inline-start',
                  'aria-hidden': true,
                } as ComponentProps<typeof glyph>)
              : null}
            {action.label}
          </Button>
        );
      })}
      {inside.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant='ghost'
                size='icon-sm'
                aria-label={label}
                className={
                  inCard
                    ? 'min-h-[var(--card-action-target)] min-w-[var(--card-action-target)]'
                    : 'min-h-[var(--tap-target-desktop)] min-w-[var(--tap-target-desktop)]'
                }
              />
            }
          >
            <EllipsisVerticalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='w-auto min-w-40'>
            {regular.length > 0 ? (
              <DropdownMenuGroup>
                {regular.map((action) => (
                  <RowActionItem key={action.key} action={action} />
                ))}
              </DropdownMenuGroup>
            ) : null}
            {regular.length > 0 && destructive.length > 0 ? (
              <DropdownMenuSeparator />
            ) : null}
            {destructive.length > 0 ? (
              <DropdownMenuGroup>
                {destructive.map((action) => (
                  <RowActionItem key={action.key} action={action} />
                ))}
              </DropdownMenuGroup>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        // Keeps exposed buttons aligned with rows that also have a menu.
        <span
          aria-hidden='true'
          className='size-[var(--tap-target-desktop)] shrink-0'
        />
      )}
    </div>
  );
}

function RowActionItem({
  action,
}: {
  readonly action: RowAction;
}): ReactElement {
  // 行内操作仍在 ⋮ 菜单里（T1.5）：先按动作键、再按键名与文案兜底，每类菜单项都有图标。
  const glyph = action.icon
    ? iconForAction(action.icon)
    : iconForRowAction(action.key, action.label);
  return (
    <DropdownMenuItem
      variant={action.destructive ? 'destructive' : 'default'}
      disabled={action.disabled}
      onClick={action.onClick}
      render={action.render}
    >
      {glyph ? createElement(glyph, { 'aria-hidden': true }) : null}
      {action.label}
    </DropdownMenuItem>
  );
}
