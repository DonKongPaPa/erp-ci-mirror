import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';

import { RecordLink } from '../../client/components/record-link.js';

/**
 * jsdom has no layout: these cases lock the classes that create the hit area.
 * The pseudo-element is position:absolute, so growing it does not raise the row.
 */
describe('RecordLink tap target', () => {
  it('expands the hit area to at least 32px through an absolute pseudo-element', () => {
    render(
      <MemoryRouter>
        <RecordLink to='/sales-orders/SO-001'>SO-001</RecordLink>
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'SO-001' });
    expect(link).toHaveClass('relative');
    expect(link.className).toMatch(/after:absolute/);
    expect(link.className).toMatch(/after:-inset-y-1\.5/);
    expect(link.className).toMatch(/after:content-\[''\]/);
    // Padding would grow the table row; the hit area must stay out of layout.
    expect(link.className).not.toMatch(/(?:^|\s)(?:p|py|px)-/);
  });

  it('keeps the visual text and its focus ring unchanged', () => {
    render(
      <MemoryRouter>
        <RecordLink to='/sales-orders/SO-001'>SO-001</RecordLink>
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'SO-001' });
    expect(link).toHaveClass('text-foreground', 'no-underline');
    expect(link).toHaveClass('focus-visible:outline-2');
  });
});
