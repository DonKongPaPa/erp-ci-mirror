import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { Input } from '../../client/components/ui/input.js';
import { fieldErrorId } from '../../client/components/erp/field-error-id.js';
import { LinkedFieldError } from '../../client/components/erp/page-fields.js';

function field(error: ReactElement | null): ReactElement {
  return (
    <>
      <Input id='form-1-name' aria-describedby='form-1-name-hint' />
      {error}
    </>
  );
}

describe('field error association (WCAG 1.3.1 / 3.3.1)', () => {
  it('gives the error an id and points the control at it', () => {
    const view = render(
      field(
        <LinkedFieldError controlId='form-1-name'>必填</LinkedFieldError>,
      ),
    );
    const control = screen.getByRole('textbox');
    const error = screen.getByRole('alert');

    expect(error).toHaveAttribute('id', fieldErrorId('form-1-name'));
    expect(control).toHaveAttribute(
      'aria-describedby',
      'form-1-name-hint form-1-name-error',
    );

    // 错误消失后只剩调用方自己的描述，不留下指向不存在节点的引用。
    view.rerender(field(null));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveAttribute(
      'aria-describedby',
      'form-1-name-hint',
    );
  });

  it('links only the control whose id was named', () => {
    render(
      <>
        <Input id='form-1-other' aria-describedby='form-1-name-hint' />
        {field(
          <LinkedFieldError controlId='form-1-name'>必填</LinkedFieldError>,
        )}
      </>,
    );
    expect(document.getElementById('form-1-name')).toHaveAttribute(
      'aria-describedby',
      'form-1-name-hint form-1-name-error',
    );
    expect(document.getElementById('form-1-other')).toHaveAttribute(
      'aria-describedby',
      'form-1-name-hint',
    );
  });
});
