import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../client/components/ui/table.js';

class ResizeObserverStub {
  static instances: ResizeObserverStub[] = [];
  readonly targets = new Set<Element>();

  constructor(private readonly callback: ResizeObserverCallback) {
    ResizeObserverStub.instances.push(this);
  }

  observe(target: Element): void {
    this.targets.add(target);
  }

  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  disconnect(): void {
    this.targets.clear();
  }

  trigger(): void {
    const entries = [...this.targets].map(
      (target) =>
        ({
          target,
          contentRect: { width: (target as HTMLElement).clientWidth },
        }) as unknown as ResizeObserverEntry,
    );
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

function triggerResize(): void {
  for (const observer of [...ResizeObserverStub.instances]) observer.trigger();
}

function renderTable() {
  const result = render(
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Amount</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>Alpha</TableCell>
          <TableCell>100</TableCell>
        </TableRow>
      </TableBody>
    </Table>,
  );
  const container = result.container.querySelector(
    '[data-slot="table-container"]',
  ) as HTMLDivElement | null;
  expect(container).not.toBeNull();
  const scroller = container!;
  const table = scroller.querySelector('table') as HTMLTableElement | null;
  expect(table).not.toBeNull();

  let clientWidth = 0;
  let scrollWidth = 0;
  let scrollLeft = 0;
  Object.defineProperty(scroller, 'clientWidth', {
    configurable: true,
    get: () => clientWidth,
  });
  Object.defineProperty(scroller, 'scrollWidth', {
    configurable: true,
    get: () => scrollWidth,
  });
  Object.defineProperty(scroller, 'scrollLeft', {
    configurable: true,
    get: () => scrollLeft,
    set: (value: number) => {
      const max = Math.max(0, scrollWidth - clientWidth);
      scrollLeft = Math.min(max, Math.max(0, Number(value) || 0));
    },
  });

  return {
    container: scroller,
    table: table!,
    setSize(next: { clientWidth: number; scrollWidth: number }) {
      clientWidth = next.clientWidth;
      scrollWidth = next.scrollWidth;
    },
    getScrollLeft() {
      return scrollLeft;
    },
    setScrollLeft(value: number) {
      scroller.scrollLeft = value;
    },
  };
}

function topTrack(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[data-slot="table-scrollbar-top"]',
  );
}

function bottomTrack(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[data-slot="table-scrollbar-bottom"]',
  );
}

function thumbOf(track: HTMLElement): HTMLElement {
  const thumb = track.querySelector<HTMLElement>(
    '[data-slot="table-scrollbar-thumb"]',
  );
  expect(thumb).not.toBeNull();
  return thumb!;
}

function stubTrackRect(track: HTMLElement, width = 300, left = 0): void {
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
    x: left,
    y: 0,
    top: 0,
    left,
    right: left + width,
    bottom: 10,
    width,
    height: 10,
    toJSON: () => ({}),
  } as DOMRect);
}

function pointer(
  target: EventTarget,
  type: string,
  init: { clientX: number; pointerId?: number },
): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: 5,
    button: 0,
  });
  Object.defineProperty(event, 'pointerId', {
    configurable: true,
    value: init.pointerId ?? 1,
  });
  Object.defineProperty(event, 'pointerType', {
    configurable: true,
    value: 'mouse',
  });
  act(() => {
    target.dispatchEvent(event);
  });
}

function showWideTable() {
  const table = renderTable();
  table.setSize({ clientWidth: 300, scrollWidth: 900 });
  act(() => {
    triggerResize();
  });
  const top = topTrack();
  const bottom = bottomTrack();
  expect(top).not.toBeNull();
  expect(bottom).not.toBeNull();
  return { ...table, top: top!, bottom: bottom! };
}

beforeEach(() => {
  ResizeObserverStub.instances = [];
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('table horizontal scrollbars', () => {
  it('shows one always-visible scrollbar above and below a wide table', () => {
    vi.useFakeTimers();
    const { container } = showWideTable();

    expect(container).toHaveClass('overflow-x-auto');
    const top = topTrack()!;
    const bottom = bottomTrack()!;
    expect(top).toBeVisible();
    expect(bottom).toBeVisible();
    expect(top).not.toHaveAttribute('hidden');
    expect(bottom).not.toHaveAttribute('hidden');

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(topTrack()).not.toBeNull();
    expect(bottomTrack()).not.toBeNull();
  });

  it('does not render scrollbars when the table fits its container', () => {
    const { setSize } = renderTable();
    setSize({ clientWidth: 600, scrollWidth: 600 });
    act(() => {
      triggerResize();
    });

    expect(topTrack()).toBeNull();
    expect(bottomTrack()).toBeNull();
  });

  it('shows and hides the scrollbars when observed sizes change', () => {
    const { container, table, setSize } = renderTable();
    setSize({ clientWidth: 300, scrollWidth: 900 });
    act(() => {
      triggerResize();
    });
    expect(topTrack()).not.toBeNull();
    expect(bottomTrack()).not.toBeNull();

    const observer = ResizeObserverStub.instances.find((instance) =>
      instance.targets.has(container),
    );
    expect(observer, '表容器要由 ResizeObserver 监听').toBeDefined();
    expect(observer!.targets.has(table), '表格内容宽度也要监听').toBe(true);

    setSize({ clientWidth: 900, scrollWidth: 900 });
    act(() => {
      triggerResize();
    });
    expect(topTrack()).toBeNull();
    expect(bottomTrack()).toBeNull();

    setSize({ clientWidth: 300, scrollWidth: 900 });
    act(() => {
      triggerResize();
    });
    expect(topTrack()).not.toBeNull();
    expect(bottomTrack()).not.toBeNull();
  });

  it('drags either thumb to scroll the table and keeps the two bars in sync', () => {
    const { top, bottom, getScrollLeft } = showWideTable();
    stubTrackRect(top, 300);
    stubTrackRect(bottom, 300);
    const topThumb = thumbOf(top);
    const bottomThumb = thumbOf(bottom);
    expect(getScrollLeft()).toBe(0);

    pointer(topThumb, 'pointerdown', { clientX: 40, pointerId: 1 });
    pointer(window, 'pointermove', { clientX: 140, pointerId: 1 });
    expect(getScrollLeft()).toBeCloseTo(300, 5);
    expect(parseFloat(topThumb.style.width)).toBeCloseTo(33.33, 1);
    expect(parseFloat(topThumb.style.left)).toBeCloseTo(33.33, 1);
    expect(bottomThumb.style.left).toBe(topThumb.style.left);
    pointer(window, 'pointerup', { clientX: 140, pointerId: 1 });

    pointer(thumbOf(bottom), 'pointerdown', { clientX: 150, pointerId: 2 });
    pointer(window, 'pointermove', { clientX: 200, pointerId: 2 });
    expect(getScrollLeft()).toBeCloseTo(450, 5);
    expect(parseFloat(topThumb.style.left)).toBeCloseTo(50, 1);
    expect(bottomThumb.style.left).toBe(topThumb.style.left);
    pointer(window, 'pointerup', { clientX: 200, pointerId: 2 });

    // A pointer movement after release must not keep scrolling.
    const released = getScrollLeft();
    pointer(window, 'pointermove', { clientX: 250, pointerId: 2 });
    expect(getScrollLeft()).toBeCloseTo(released, 5);
  });

  it('follows container scrolling with both thumbs', () => {
    const { top, bottom, container, setScrollLeft } = showWideTable();
    const topThumb = thumbOf(top);
    const bottomThumb = thumbOf(bottom);
    expect(parseFloat(topThumb.style.left)).toBe(0);
    expect(parseFloat(topThumb.style.width)).toBeCloseTo(33.33, 1);

    act(() => {
      setScrollLeft(300);
      container.dispatchEvent(new Event('scroll'));
    });
    expect(parseFloat(topThumb.style.left)).toBeCloseTo(33.33, 1);
    expect(bottomThumb.style.left).toBe(topThumb.style.left);

    act(() => {
      setScrollLeft(600);
      container.dispatchEvent(new Event('scroll'));
    });
    expect(parseFloat(topThumb.style.left)).toBeCloseTo(66.67, 1);
    expect(bottomThumb.style.left).toBe(topThumb.style.left);
  });

  it('pages the table when the track is pressed beside the thumb', () => {
    const { top, getScrollLeft } = showWideTable();
    stubTrackRect(top, 300);

    pointer(top, 'pointerdown', { clientX: 280, pointerId: 3 });
    expect(getScrollLeft()).toBe(300);

    pointer(top, 'pointerdown', { clientX: 20, pointerId: 4 });
    expect(getScrollLeft()).toBe(0);
  });

  it('does not take keyboard focus away from the scrolling container', () => {
    const { container, top, bottom } = showWideTable();
    container.tabIndex = 0;
    container.focus();

    expect(top).not.toHaveAttribute('tabindex');
    expect(bottom).not.toHaveAttribute('tabindex');
    expect(thumbOf(top)).not.toHaveAttribute('tabindex');
    expect(thumbOf(bottom)).not.toHaveAttribute('tabindex');
    expect(top).toHaveAttribute('aria-hidden', 'true');
    expect(bottom).toHaveAttribute('aria-hidden', 'true');
    expect(document.activeElement).toBe(container);
  });
});
