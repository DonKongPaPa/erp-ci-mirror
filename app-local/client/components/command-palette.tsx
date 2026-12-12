import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { useNavigate } from 'react-router';

import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import { cn } from 'cn';

export interface CommandPaletteProps {
  /** The application's route table; only navigable pages become searchable entries. */
  readonly routes: readonly AppClientRegisteredRoute[];
}

interface PageEntry {
  readonly id: string;
  readonly title: string;
  readonly path: string;
}

/** Child route paths are relative to their parent; build the URL to navigate to. */
function joinPath(parent: string, child: string): string {
  if (child.startsWith('/')) return child;
  if (!parent || parent === '/') return `/${child}`;
  return `${parent.replace(/\/$/, '')}/${child}`;
}

function collectPages(
  routes: readonly AppClientRegisteredRoute[],
  parent: string,
  titleOf: (key: string) => string,
): PageEntry[] {
  return routes.flatMap((route) => {
    const path = joinPath(parent, route.path);
    const page =
      route.componentLoader && route.navigation
        ? [
            {
              id: route.id,
              title: titleOf(route.navigation.title),
              path,
            },
          ]
        : [];
    return [...page, ...collectPages(route.children ?? [], path, titleOf)];
  });
}

/**
 * Minimal command palette: Ctrl/Cmd+K opens it, typing filters page names from
 * the route table, Enter or a click navigates. It deliberately knows nothing
 * about records — document-number and item search need their own endpoint.
 */
export function CommandPalette({ routes }: CommandPaletteProps): ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);

  const pages = useMemo(
    () =>
      collectPages(routes, '', (key) =>
        t(key, { defaultValue: key }),
      ),
    [routes, t],
  );
  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return needle
      ? pages.filter((page) =>
          page.title.toLocaleLowerCase().includes(needle),
        )
      : pages;
  }, [pages, query]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const reset = (): void => {
    setQuery('');
    setSelected(0);
  };
  const go = (page: PageEntry): void => {
    setOpen(false);
    reset();
    void navigate(page.path);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogContent
        initialFocus={inputRef}
        className='flex max-w-xl flex-col gap-4'
      >
        <DialogHeader>
          <DialogTitle>{t('commandPalette.title')}</DialogTitle>
          <DialogDescription className='sr-only'>
            {t('commandPalette.description')}
          </DialogDescription>
        </DialogHeader>
        <Input
          ref={inputRef}
          value={query}
          aria-label={t('commandPalette.searchLabel')}
          placeholder={t('commandPalette.placeholder')}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setSelected((index) => Math.min(index + 1, matches.length - 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setSelected((index) => Math.max(index - 1, 0));
            } else if (event.key === 'Enter' && matches[selected]) {
              event.preventDefault();
              go(matches[selected]);
            }
          }}
        />
        {matches.length > 0 ? (
          <ul className='-mx-2 max-h-80 min-h-0 overflow-y-auto'>
            {matches.map((page, index) => (
              <li key={page.id}>
                <Button
                  type='button'
                  variant='ghost'
                  data-selected={index === selected ? '' : undefined}
                  onClick={() => go(page)}
                  className={cn(
                    'h-auto w-full justify-start px-2 py-2 text-left',
                    index === selected && 'bg-accent',
                  )}
                >
                  {page.title}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-sm text-muted-foreground'>
            {t('commandPalette.empty')}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
