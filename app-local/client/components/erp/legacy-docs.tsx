import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

/** 迁移档案的关联边读模型；与服务端 `legacyLinks` 同形。 */
export interface LegacyDocLink {
  readonly relation: string;
  readonly domain: string;
  readonly docNo: string;
  readonly id: string | null;
}

const DOMAIN_PATH: Readonly<Record<string, string>> = {
  purchase_order: '/purchase-orders',
  sales_order: '/sales-orders',
  stock_in: '/inbound-orders',
  stock_out: '/outbound-orders',
};

/** 列表 / 详情上的「迁移档案」小标记；原生单不画。 */
export function LegacySourceBadge({
  sourceSystem,
  readonly = false,
}: {
  readonly sourceSystem?: string | null;
  readonly readonly?: boolean;
}): ReactElement | null {
  const { t } = useTranslation();
  if (sourceSystem !== 'legacy') return null;
  return (
    <span className='inline-flex items-center rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground'>
      {readonly ? t('legacyDocs.archiveReadonly') : t('legacyDocs.archive')}
    </span>
  );
}

/** 详情里的上下游旧单：每条都能点进对端详情；没有 id 时只显示旧单号。 */
export function LegacyDocLinks({
  links,
}: {
  readonly links?: readonly LegacyDocLink[];
}): ReactElement | null {
  const { t } = useTranslation();
  if (links === undefined || links.length === 0) return null;
  return (
    <ul className='grid gap-2 text-sm sm:grid-cols-2'>
      {links.map((link) => {
        const path = DOMAIN_PATH[link.domain];
        const relation = t(`legacyDocs.relation.${link.relation}`);
        return (
          <li key={`${link.relation}:${link.domain}:${link.docNo}`} className='flex min-w-0 items-center gap-2'>
            <span className='shrink-0 text-muted-foreground'>{relation}</span>
            {path !== undefined && link.id !== null ? (
              <Link
                className='min-w-0 truncate underline underline-offset-4'
                to={`${path}/${encodeURIComponent(link.id)}`}
              >
                {link.docNo}
              </Link>
            ) : (
              <span className='min-w-0 truncate'>{link.docNo}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
