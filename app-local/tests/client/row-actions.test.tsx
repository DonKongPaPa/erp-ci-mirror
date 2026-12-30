import { readFileSync } from 'node:fs';
import path from 'node:path';

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { RowActions } from '#components/row-actions';
import { RowActionCardContext } from '#components/row-action-card-context';

describe('RowActions', () => {
  it('renders nothing when the viewer has no action on the record', () => {
    const { container } = render(
      <RowActions label='Actions for Alpha' actions={[false, null]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps a single action in the menu behind the named trigger', async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    render(
      <RowActions
        label='Actions for Alpha'
        actions={[{ key: 'open', label: 'Open', onClick: open }]}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'Open' }),
    ).not.toBeInTheDocument();
    const trigger = await screen.findByRole('button', {
      name: 'Actions for Alpha',
      expanded: false,
    });
    await user.click(trigger);
    await user.click(await screen.findByRole('menuitem', { name: 'Open' }));
    expect(open).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('puts destructive actions last after a separator, in the given order otherwise', async () => {
    const user = userEvent.setup();
    render(
      <RowActions
        label='Actions for Alpha'
        actions={[
          { key: 'delete', label: 'Delete', destructive: true },
          { key: 'disable', label: 'Disable' },
          false,
          { key: 'revoke', label: 'Revoke sessions' },
        ]}
      />,
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Actions for Alpha',
        expanded: false,
      }),
    );
    const menu = await screen.findByRole('menu');
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Disable',
      'Revoke sessions',
      'Delete',
    ]);
    expect(items[2]).toHaveAttribute('data-variant', 'destructive');
    expect(menu.querySelector('[role="separator"]')).not.toBeNull();
  });

  it('shows only the exposed actions outside the menu', async () => {
    const user = userEvent.setup();
    render(
      <RowActions
        label='Actions for Alpha'
        exposed={['start']}
        actions={[
          { key: 'start', label: 'Start' },
          { key: 'manage', label: 'Manage' },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Start' })).toBeVisible();
    await user.click(
      await screen.findByRole('button', {
        name: 'Actions for Alpha',
        expanded: false,
      }),
    );
    expect(
      (await screen.findAllByRole('menuitem')).map((item) => item.textContent),
    ).toEqual(['Manage']);
  });

  it('adds the mapped action icon to menu items and exposed buttons', async () => {
    const user = userEvent.setup();
    render(
      <RowActions
        label='Actions for Alpha'
        exposed={['create']}
        actions={[
          { key: 'create', label: 'Create' },
          { key: 'void', label: 'Void' },
          { key: 'edit', label: 'Edit' },
        ]}
      />,
    );
    const exposed = screen.getByRole('button', { name: 'Create' });
    expect(exposed.querySelector('[data-icon="inline-start"]')).not.toBeNull();
    await user.click(
      await screen.findByRole('button', {
        name: 'Actions for Alpha',
        expanded: false,
      }),
    );
    const voidItem = await screen.findByRole('menuitem', { name: 'Void' });
    expect(voidItem.querySelector('svg')).not.toBeNull();
    // 没有动作键的「编辑」按兜底映射也拿到图标。
    expect(
      (await screen.findByRole('menuitem', { name: 'Edit' })).querySelector(
        'svg',
      ),
    ).not.toBeNull();
  });

  it('does not run the row click handler when its menu is used', async () => {
    const user = userEvent.setup();
    const rowClick = vi.fn();
    const edit = vi.fn();
    render(
      <table>
        <tbody>
          <tr onClick={rowClick}>
            <td>
              <RowActions
                label='Actions for Alpha'
                actions={[{ key: 'edit', label: 'Edit', onClick: edit }]}
              />
            </td>
          </tr>
        </tbody>
      </table>,
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Actions for Alpha',
        expanded: false,
      }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(rowClick).not.toHaveBeenCalled();
  });

  it('gives the row-menu trigger a 32px hit area on every viewport', async () => {
    render(
      <RowActions
        label='Actions for Alpha'
        actions={[{ key: 'edit', label: 'Edit' }]}
      />,
    );
    const trigger = await screen.findByRole('button', {
      name: 'Actions for Alpha',
      expanded: false,
    });
    expect(trigger).toHaveClass(
      'min-h-[var(--tap-target-desktop)]',
      'min-w-[var(--tap-target-desktop)]',
    );
  });

  it('gives the row-menu trigger a 40px hit area inside a phone card', async () => {
    render(
      <RowActionCardContext.Provider value>
        <RowActions
          label='Actions for Alpha'
          actions={[{ key: 'edit', label: 'Edit' }]}
        />
      </RowActionCardContext.Provider>,
    );
    const trigger = await screen.findByRole('button', {
      name: 'Actions for Alpha',
      expanded: false,
    });
    expect(trigger).toHaveClass(
      'min-h-[var(--card-action-target)]',
      'min-w-[var(--card-action-target)]',
    );
    const styles = readFileSync(
      path.resolve(import.meta.dirname, '../../client/styles.css'),
      'utf8',
    );
    expect(styles).toMatch(/--card-action-target:\s*40px/u);
    // The compact density changes --spacing to 0.225rem (so min-h-10 = 36px);
    // the card menu target must stay at 40px in both densities.
    const compact = readFileSync(
      path.resolve(import.meta.dirname, '../../client/theme/themes/compact.css'),
      'utf8',
    );
    expect(compact).toMatch(/--spacing:\s*0\.225rem/u);
    expect(compact).not.toMatch(/--card-action-target/u);
  });

  it('gives menu items a 44px hit area on a phone', async () => {
    const user = userEvent.setup();
    render(
      <RowActions
        label='Actions for Alpha'
        actions={[{ key: 'edit', label: 'Edit' }]}
      />,
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Actions for Alpha',
        expanded: false,
      }),
    );
    const item = await screen.findByRole('menuitem', { name: 'Edit' });
    expect(item).toHaveClass('max-md:min-h-[var(--tap-target)]');
  });
});
