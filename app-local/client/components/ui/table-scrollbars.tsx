import * as React from 'react';

type TableScrollbarSide = 'top' | 'bottom';

interface TableScrollMetrics {
  readonly clientWidth: number;
  readonly scrollWidth: number;
  readonly scrollLeft: number;
}

const EMPTY_METRICS: TableScrollMetrics = {
  clientWidth: 0,
  scrollWidth: 0,
  scrollLeft: 0,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readMetrics(container: HTMLElement): TableScrollMetrics {
  const clientWidth = container.clientWidth;
  const scrollWidth = container.scrollWidth;
  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  return {
    clientWidth,
    scrollWidth,
    scrollLeft: clamp(container.scrollLeft, 0, maxScroll),
  };
}

function sameMetrics(a: TableScrollMetrics, b: TableScrollMetrics): boolean {
  return (
    a.clientWidth === b.clientWidth &&
    a.scrollWidth === b.scrollWidth &&
    a.scrollLeft === b.scrollLeft
  );
}

interface ScrollbarTrackProps {
  readonly side: TableScrollbarSide;
  readonly metrics: TableScrollMetrics;
  readonly active: boolean;
  readonly onScrollTo: (next: number) => void;
}

function ScrollbarTrack({
  side,
  metrics,
  active,
  onScrollTo,
}: ScrollbarTrackProps) {
  const trackRef = React.useRef<HTMLDivElement>(null);
  const cleanupRef = React.useRef<() => void>(() => {});

  React.useEffect(
    () => () => {
      cleanupRef.current();
      cleanupRef.current = () => {};
    },
    [],
  );

  const { clientWidth, scrollWidth, scrollLeft } = metrics;
  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  const widthPercent =
    scrollWidth > 0 ? Math.min(100, (clientWidth / scrollWidth) * 100) : 100;
  const leftPercent =
    maxScroll > 0 ? (scrollLeft / maxScroll) * (100 - widthPercent) : 0;

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const track = trackRef.current;
    if (track === null || maxScroll <= 0 || scrollWidth <= 0) return;
    event.preventDefault();
    event.stopPropagation();

    const target = event.target as Node | null;
    const thumb = track.querySelector<HTMLElement>(
      '[data-slot="table-scrollbar-thumb"]',
    );
    const onThumb =
      thumb !== null &&
      target !== null &&
      (target === thumb || thumb.contains(target));

    if (!onThumb) {
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const thumbWidth = (clientWidth / scrollWidth) * rect.width;
      const thumbLeft =
        rect.left + (scrollLeft / maxScroll) * (rect.width - thumbWidth);
      const page = clientWidth > 0 ? clientWidth : rect.width;
      onScrollTo(
        event.clientX < thumbLeft ? scrollLeft - page : scrollLeft + page,
      );
      return;
    }

    const rect = track.getBoundingClientRect();
    const thumbWidth = (clientWidth / scrollWidth) * rect.width;
    const travel = Math.max(0, rect.width - thumbWidth);
    if (travel <= 0) return;

    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startScroll = scrollLeft;

    const handleMove = (moveEvent: PointerEvent) => {
      if (
        pointerId !== undefined &&
        moveEvent.pointerId !== undefined &&
        moveEvent.pointerId !== pointerId
      ) {
        return;
      }
      moveEvent.preventDefault();
      const delta = moveEvent.clientX - startX;
      onScrollTo(startScroll + (delta * maxScroll) / travel);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (cleanupRef.current === cleanup) cleanupRef.current = () => {};
    };

    cleanupRef.current();
    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
    if (typeof track.setPointerCapture === 'function') {
      try {
        track.setPointerCapture(pointerId);
      } catch {
        // Synthetic pointers (and browsers without capture) still drag through
        // the window listeners above.
      }
    }
  }

  return (
    <div
      ref={trackRef}
      data-slot={active ? `table-scrollbar-${side}` : undefined}
      data-side={side}
      aria-hidden='true'
      // Always reserve the track height: inserting the track only when the
      // table starts overflowing pushes the table container down by h-2.5.
      className={`relative h-2.5 w-full shrink-0 touch-none select-none${
        active ? '' : ' pointer-events-none'
      }`}
      onPointerDown={active ? handlePointerDown : undefined}
    >
      {active ? (
        <div
          data-slot='table-scrollbar-thumb'
          className='absolute top-0 bottom-0 touch-none select-none'
          style={{ width: `${widthPercent}%`, left: `${leftPercent}%` }}
        />
      ) : null}
    </div>
  );
}

/**
 * The scroll container behind every Table, with an always-visible horizontal
 * scrollbar above and below the table while the table is wider than its
 * container. The track slots stay mounted (only their height) even when the
 * table fits, so first-render content growth cannot shift the table. Both bars
 * and the native scroll container stay in sync; the container keeps the native
 * scrolling (touch, trackpad, Shift+wheel, arrow keys) and its own native
 * horizontal bar is hidden by client/styles.css.
 */
export function TableScrollbars({ children }: { children: React.ReactNode }) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] =
    React.useState<TableScrollMetrics>(EMPTY_METRICS);

  const update = React.useCallback(() => {
    const container = containerRef.current;
    if (container === null) return;
    const next = readMetrics(container);
    setMetrics((previous) => (sameMetrics(previous, next) ? previous : next));
  }, []);

  const scrollTo = React.useCallback((next: number) => {
    const container = containerRef.current;
    if (container === null) return;
    const maxScroll = Math.max(
      0,
      container.scrollWidth - container.clientWidth,
    );
    const clamped = clamp(next, 0, maxScroll);
    container.scrollLeft = clamped;
    setMetrics((previous) =>
      previous.scrollLeft === clamped
        ? previous
        : { ...previous, scrollLeft: clamped },
    );
  }, []);

  React.useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    update();
    const handleScroll = () => update();
    container.addEventListener('scroll', handleScroll, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => update());
      observer.observe(container);
      const content = container.querySelector('table');
      if (content !== null) observer.observe(content);
    }
    window.addEventListener('resize', update);
    return () => {
      container.removeEventListener('scroll', handleScroll);
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [update]);

  const scrollable =
    metrics.clientWidth > 0 && metrics.scrollWidth > metrics.clientWidth;

  return (
    <div data-slot='table-scroll-shell' className='relative w-full'>
      <ScrollbarTrack
        side='top'
        metrics={metrics}
        active={scrollable}
        onScrollTo={scrollTo}
      />
      <div
        ref={containerRef}
        data-slot='table-container'
        className='relative w-full overflow-x-auto'
      >
        {children}
      </div>
      <ScrollbarTrack
        side='bottom'
        metrics={metrics}
        active={scrollable}
        onScrollTo={scrollTo}
      />
    </div>
  );
}
