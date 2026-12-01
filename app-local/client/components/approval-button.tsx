import { useApiClient, useClientApplication } from '@nocobase/app-client';
import {
  authorizationClientToken,
  useCan,
} from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { ClipboardCheck } from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';
import { Link, useLocation } from 'react-router';

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#components/ui/tooltip';
import { cn } from 'cn';

/**
 * R-086 第三批复刻（RS-HOM-012）：头部的审批入口。
 * 显示条件用审批资源自己的 review 动作（最窄）；待处理数用现有 `myTasks` 计数端点，
 * 拿不到计数时只显示入口、不显示角标。入口只链到我的审批列表，不扩大任何读权限。
 *
 * 授权客户端不在容器里（例如只验语言与外壳的测试）时整块不画，不去碰 useCan。
 */
export function ApprovalButton(): ReactElement | null {
  const app = useClientApplication();
  return app.container.has(authorizationClientToken) ? (
    <ApprovalButtonBody />
  ) : null;
}

function ApprovalButtonBody(): ReactElement | null {
  const { t } = useTranslation();
  const api = useApiClient();
  const { pathname } = useLocation();
  const review = useCan({
    resource: { type: 'composite', id: 'approval' },
    action: 'review',
  });
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (review.isPending || !review.can) return;
    const controller = new AbortController();
    void api
      .request<{ meta?: { total?: unknown } }>({
        path: 'approvals/tasks?countOnly=true',
        signal: controller.signal,
      })
      .then((body) => {
        if (!controller.signal.aborted && typeof body.meta?.total === 'number')
          setCount(body.meta.total);
      })
      .catch(() => {
        // 计数拿不到就不显示角标，入口仍可点。
      });
    return () => controller.abort();
  }, [api, review.can, review.isPending]);

  if (review.isPending || !review.can) return null;
  const current =
    pathname === '/approvals/tasks' || pathname.startsWith('/approvals/tasks/');
  const title = t('dashboard.approvalEntry');
  const label =
    count > 0 ? t('dashboard.approvalPending', { count }) : title;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to='/approvals/tasks'
            aria-current={current ? 'page' : undefined}
            className={cn(
              'relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-md:size-[var(--tap-target)]',
              current
                ? 'border-foreground/40 bg-accent text-foreground hover:bg-accent'
                : 'border-border bg-background/60 text-foreground hover:bg-muted',
            )}
            data-testid='approval-entry-button'
          />
        }
        aria-label={label}
      >
        <ClipboardCheck className='size-4.5' aria-hidden='true' />
        {count > 0 ? (
          <span
            className='absolute top-0 right-0 flex h-4.5 min-w-4.5 translate-x-1/3 -translate-y-1/3 items-center justify-center rounded-full bg-(--status-warning) px-1 text-xs leading-none font-semibold text-(--status-warning-background) tabular-nums ring-2 ring-background'
            data-testid='approval-entry-badge'
            aria-hidden='true'
          >
            {count > 99 ? '99+' : count}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipContent side='bottom' className='max-w-64 flex-col items-start'>
        <span>{title}</span>
        {count > 0 ? <span className='opacity-80'>{label}</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}
