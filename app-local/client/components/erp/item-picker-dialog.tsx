/** 明细物料的模态选择器：服务端 q 搜索 items/options，列编码/名称/规格/单位。 */
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';

import { DataSelectDialog, type DataSelectColumn } from './data-select-dialog.js';

export interface ItemOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unit: string;
  /** RS-SAL-005：明细里要显示的五个物品属性与首图随选项一起回，选中后不用再逐行请求。 */
  readonly englishName?: string | null;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  readonly barcode?: string | null;
  readonly categoryCode?: string | null;
  readonly itemImageFileId?: string | null;
}

export function ItemPickerDialog({
  open,
  onOpenChange,
  known,
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly known?: ItemOption | null;
  readonly onPick: (item: ItemOption) => void;
}): ReactElement {
  const { t } = useTranslation();
  const columns = useMemo<readonly DataSelectColumn<ItemOption>[]>(
    () => [
      { id: 'code', header: t('erp.fields.code'), cell: (row) => row.code },
      { id: 'name', header: t('erp.fields.name'), cell: (row) => row.name },
      {
        id: 'spec',
        header: t('items.columns.spec'),
        cell: (row) => row.spec ?? '—',
      },
      {
        id: 'unit',
        header: t('orderDocs.fields.unit'),
        cell: (row) => row.unit,
      },
    ],
    [t],
  );
  return (
    <DataSelectDialog<ItemOption>
      open={open}
      onOpenChange={onOpenChange}
      title={t('erp.partyPick.titleItem')}
      path='items/options'
      columns={columns}
      getRowId={(row) => row.id}
      rowLabel={(row) => `${row.code} ${row.name}`}
      known={known}
      searchLabel={t('erp.partyPick.search')}
      emptyMessage={t('erp.archiveSelect.empty')}
      onPick={onPick}
    />
  );
}
