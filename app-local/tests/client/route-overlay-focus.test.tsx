import { render, screen, waitFor } from '@testing-library/react';
import {
  TestI18nProvider,
  createTestI18nRuntime,
} from '@nocobase/i18n/testing';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';

import { RouteDialog } from '../../client/components/route-dialog.js';
import enUS from '../../client/locales/en-US.js';

const runtime = await createTestI18nRuntime({
  application: { namespace: '@nocobase/app-template-default', resources: enUS },
});

describe('route overlay focus', () => {
  it('moves focus into the form container when a new-page overlay opens', async () => {
    render(
      <TestI18nProvider runtime={runtime}>
        <MemoryRouter initialEntries={['/orders/new']}>
          <Routes>
            <Route
              path='/orders'
              element={
                <>
                  <button type='button'>Outside</button>
                  <Outlet />
                </>
              }
            >
              <Route
                path='new'
                element={
                  <RouteDialog title='New order'>
                    <form aria-label='Order form'>
                      <input aria-label='Order no' />
                    </form>
                  </RouteDialog>
                }
              />
            </Route>
          </Routes>
        </MemoryRouter>
      </TestI18nProvider>,
    );

    const body = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-slot="route-overlay-body"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(body).toHaveAttribute('tabindex', '-1');
    expect(body).toContainElement(screen.getByRole('form', { name: 'Order form' }));
    await waitFor(() => expect(document.activeElement).toBe(body));
    expect(screen.getByRole('textbox', { name: 'Order no' })).toBeVisible();
  });
});
