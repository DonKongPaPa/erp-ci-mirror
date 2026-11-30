import { readFileSync } from 'node:fs';
import path from 'node:path';

import { render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';

import { Button } from '../../client/components/ui/button.js';

/**
 * jsdom has no layout and cannot apply the stylesheet: one half of this test locks the DOM
 * contract the shared CSS targets, the other locks the rule itself. Together they keep every
 * link-style Button — including the quality page's "New feedback" outside the header actions
 * slot — at a 44px hit area on a phone.
 */
describe('link-style buttons on a phone', () => {
  it('renders a Button with render={<Link />} as an anchor carrying the button slot', () => {
    render(
      <MemoryRouter>
        <Button nativeButton={false} render={<Link to='/feedbacks/new' />} size='sm'>
          New feedback
        </Button>
      </MemoryRouter>,
    );
    const anchor = screen.getByRole('button', { name: 'New feedback' });
    expect(anchor.tagName).toBe('A');
    expect(anchor).toHaveAttribute('data-slot', 'button');
  });

  it('gives every such anchor a 44px minimum height', () => {
    const css = readFileSync(path.join(process.cwd(), 'client/styles.css'), 'utf8');
    expect(css).toMatch(/a\[data-slot='button'\]/u);
    const rule = css.match(/a\[data-slot='button'\]\s*\{([^}]*)\}/u)?.[1] ?? '';
    expect(rule).toContain('min-height: var(--tap-target)');
  });
});
