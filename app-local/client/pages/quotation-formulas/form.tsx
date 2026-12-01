import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { DocFilesPanel } from '#components/erp/doc-files-panel';
import type { DocFile } from '#components/erp/doc-files';
import {
  FormApi,
  FormField,
  FormGrid,
} from '#components/erp/form-dialog';
import { archiveSelectLabels } from '#components/erp/select-labels';
import { ItemSearchSelect } from '#components/erp/item-search-select';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';

import type { FormulaFormValues } from './model.js';
import { FormulaPreview } from './preview.js';

/**
 * 报价公式的表单，新建与编辑共用：名称 / 物品（可选）/ 计算结果 / 小数位数 /
 * 备注 / 附件，加一块只读的公式预览。计算结果与小数位数的字典取值旧系统没拍到，
 * 这里先收自由文本；公式文本只存不执行。
 */
export function FormulaFields({
  form,
  files,
}: {
  readonly form: FormApi<FormulaFormValues>;
  /** 编辑时已挂在该公式上的附件；新建为空。 */
  readonly files: readonly DocFile[];
}): ReactElement {
  const { t } = useTranslation();
  const values = form.values;
  const itemLabel = t('quotationFormulas.fields.item');
  return (
    <FormGrid>
      <FormField name='name' label={t('quotationFormulas.fields.name')} required>
        {(id, invalid) => (
          <Input
            id={id}
            aria-invalid={invalid}
            value={values.name}
            onChange={(event) => form.set('name', event.target.value)}
          />
        )}
      </FormField>
      <FormField name='itemId' label={itemLabel}>
        {(id) => (
          <ItemSearchSelect
            id={id}
            value={values.itemId}
            onChange={(value) => form.set('itemId', value)}
            labels={archiveSelectLabels(t, itemLabel)}
          />
        )}
      </FormField>
      <FormField
        name='resultCode'
        label={t('quotationFormulas.fields.resultCode')}
        required
        hint={t('quotationFormulas.fields.resultCodeHint')}
      >
        {(id, invalid) => (
          <Input
            id={id}
            aria-invalid={invalid}
            value={values.resultCode}
            onChange={(event) => form.set('resultCode', event.target.value)}
          />
        )}
      </FormField>
      <FormField
        name='decimalPlaces'
        label={t('quotationFormulas.fields.decimalPlaces')}
        required
        hint={t('quotationFormulas.fields.decimalPlacesHint')}
      >
        {(id, invalid) => (
          <Input
            id={id}
            aria-invalid={invalid}
            value={values.decimalPlaces}
            onChange={(event) => form.set('decimalPlaces', event.target.value)}
          />
        )}
      </FormField>
      <FormField
        name='expression'
        label={t('quotationFormulas.fields.expression')}
        className='sm:col-span-2'
        hint={t('quotationFormulas.fields.expressionHint')}
      >
        {(id, invalid) => (
          <Textarea
            id={id}
            rows={3}
            aria-invalid={invalid}
            value={values.expression}
            onChange={(event) => form.set('expression', event.target.value)}
          />
        )}
      </FormField>
      <div className='sm:col-span-2'>
        <FormulaPreview text={values.expression} />
      </div>
      <FormField
        name='remark'
        label={t('quotationFormulas.fields.remark')}
        className='sm:col-span-2'
      >
        {(id, invalid) => (
          <Textarea
            id={id}
            rows={2}
            aria-invalid={invalid}
            value={values.remark}
            onChange={(event) => form.set('remark', event.target.value)}
          />
        )}
      </FormField>
      <div className='sm:col-span-2'>
        <DocFilesPanel
          files={files}
          ids={values.fileIds}
          onChange={(ids) => form.set('fileIds', [...ids])}
        />
      </div>
    </FormGrid>
  );
}
