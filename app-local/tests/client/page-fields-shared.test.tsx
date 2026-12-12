import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Input } from '../../client/components/ui/input.js';
import {
  CellField,
  Dash,
  PageField,
  SelectField,
} from '../../client/components/erp/page-fields.js';

const pagesDir = fileURLToPath(new URL('../../client/pages/', import.meta.url));

describe('shared page field components', () => {
  it('passes id, invalid and describedBy to a render-function child', () => {
    const child = vi.fn(
      (id: string, invalid: boolean, describedBy: string | undefined) => (
        <Input
          id={id}
          aria-label='订单号'
          aria-invalid={invalid}
          aria-describedby={describedBy}
        />
      ),
    );
    render(
      <PageField id='order-no' label='订单号' error='必填'>
        {child}
      </PageField>,
    );
    expect(child).toHaveBeenCalledWith('order-no', true, 'order-no-error');
    expect(screen.getByRole('textbox', { name: '订单号' })).toHaveAttribute(
      'aria-describedby',
      'order-no-error',
    );
    expect(screen.getByRole('alert')).toHaveAttribute('id', 'order-no-error');
  });

  it('associates a select trigger and a table-cell input with their errors', () => {
    render(
      <>
        <SelectField
          id='order-kind'
          label='类型'
          error='请选择'
          value=''
          onChange={() => undefined}
          options={[{ value: 'sale', label: '销售' }]}
          placeholder='请选择'
        />
        <CellField invalid error='必填'>
          <Input id='line-qty' aria-label='数量' />
        </CellField>
        <Dash />
      </>,
    );
    expect(screen.getByRole('combobox', { name: '类型' })).toHaveAttribute(
      'aria-describedby',
      'order-kind-error',
    );
    expect(screen.getByRole('textbox', { name: '数量' })).toHaveAttribute(
      'aria-describedby',
      'line-qty-error',
    );
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });

  it('keeps one definition of each field building block', () => {
    const definitions = readdirSync(pagesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        const file = path.join(pagesDir, entry.name, 'fields.tsx');
        try {
          return [readFileSync(file, 'utf8')];
        } catch {
          return [];
        }
      })
      .join('\n');
    expect(definitions).not.toMatch(/function\s+Dash\s*\(/u);
    expect(definitions).not.toMatch(/function\s+(PageField|SelectField|CellField)\s*\(/u);
    expect(Dash).toBeTypeOf('function');
    expect(PageField).toBeTypeOf('function');
  });
});
