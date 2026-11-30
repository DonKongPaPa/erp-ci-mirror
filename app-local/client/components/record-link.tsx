import type { ComponentProps, ReactElement } from 'react';
import { Link } from 'react-router';
import { cn } from 'cn';

/** A record name or identifier that opens its route from a list or table. */
export function RecordLink({
  className,
  ...props
}: ComponentProps<typeof Link>): ReactElement {
  return (
    <Link
      {...props}
      data-slot='record-link'
      className={cn(
        // 热区用绝对定位的伪元素扩到 32px，文字大小与表格行高都不变；伪元素不占布局。
        "relative cursor-pointer font-medium text-foreground no-underline decoration-1 underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring after:absolute after:-inset-x-2 after:-inset-y-1.5 after:content-['']",
        className,
      )}
    />
  );
}
