import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';
import { Link } from 'react-router';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table';

/**
 * RS-SET-030：下载中心。只读现成的 `/reports/export-traces`，不建新表、不建新端点。
 * 该端点只回导出元数据（报表、人、时间、行数），不回文件字节或存储键；
 * 因此每行提供「重新导出」回到报表中心，原文件不可下载这件事如实写在界面与交付里。
 */
interface Trace {
  readonly id: string;
  readonly reportKey: string;
  readonly at: string;
  readonly format: 'csv';
  readonly rowCount: number;
  readonly user: { readonly userId: string; readonly name: string };
}

export default function DownloadCenterPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const [items, setItems] = useState<readonly Trace[]>([]);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request<{ items: readonly Trace[] }>({ path: 'reports/export-traces', signal: controller.signal })
      .then((page) => {
        if (!controller.signal.aborted) setItems(page.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [api]);

  return (
    <PageContainer>
      <PageHeader
        title={t('downloadCenter.title')}
        description={t('downloadCenter.description')}
      />
      <p className='text-sm text-muted-foreground'>{t('downloadCenter.note')}</p>
      {error ? <p role='alert' className='text-sm text-destructive'>{t('downloadCenter.loadFailed')}</p> : null}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('downloadCenter.report')}</TableHead>
            <TableHead>{t('downloadCenter.user')}</TableHead>
            <TableHead>{t('downloadCenter.at')}</TableHead>
            <TableHead>{t('downloadCenter.rowCount')}</TableHead>
            <TableHead>{t('downloadCenter.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className='text-sm text-muted-foreground'>
                {t('downloadCenter.empty')}
              </TableCell>
            </TableRow>
          ) : (
            items.map((trace) => (
              <TableRow key={trace.id}>
                <TableCell className='break-words'>{trace.reportKey}</TableCell>
                <TableCell>{trace.user.name}</TableCell>
                <TableCell>{trace.at}</TableCell>
                <TableCell className='text-right'>{trace.rowCount}</TableCell>
                <TableCell>
                  <Link to={`/reports?key=${encodeURIComponent(trace.reportKey)}`}>
                    {t('downloadCenter.reexport')}
                  </Link>
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </PageContainer>
  );
}
