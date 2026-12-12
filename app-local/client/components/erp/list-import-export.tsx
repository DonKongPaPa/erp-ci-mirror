import { useTranslation } from '@nocobase/i18n/client';
import { useNavigate } from 'react-router';
import { type ReactElement } from 'react';

import { Button } from '#components/ui/button';

import { downloadCsv, toCsv, type ExportColumn } from './list-import-export-csv.js';

/**
 * RS-PUR-005 / RS-INV-010 / 017：列表上的「导入 / 导出」入口。
 *
 * 导入按钮跳到系统设置的导入页并预选模板种类；导入端点本来就只有 root 能调，
 * 页面授权也不给业务角色，所以普通角色看不到这个按钮。导出是纯前端动作：
 * 把当前页已加载的行按页面给的列映射拼成 UTF-8 CSV。
 */
export function ListImportExport<T>({
  kind,
  columns,
  rows,
  canImport,
  disabled,
  filename,
}: {
  readonly kind: string;
  readonly columns: readonly ExportColumn<T>[];
  readonly rows: readonly T[];
  readonly canImport: boolean;
  readonly disabled?: boolean;
  /** 片段另有约定时覆盖默认的 `<kind>.csv`；默认值保持不变。 */
  readonly filename?: string;
}): ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <div className='flex flex-wrap items-center gap-2'>
      {canImport ? (
        <Button
          type='button'
          variant='outline'
          disabled={disabled}
          onClick={() => {
            void navigate(`/settings/imports?kind=${encodeURIComponent(kind)}`);
          }}
        >
          {t('erp.listImport')}
        </Button>
      ) : null}
      <Button
        type='button'
        variant='outline'
        disabled={disabled || rows.length === 0}
        onClick={() => {
          downloadCsv(filename ?? `${kind}.csv`, toCsv(columns, rows));
        }}
      >
        {t('erp.listExport')}
      </Button>
    </div>
  );
}
