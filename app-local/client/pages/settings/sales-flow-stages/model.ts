import type { FieldErrors } from '#components/erp/form-dialog';

/** 与服务端 `MAX_FLOW_STAGES` 同值；到上限时页面禁用新建并写明上限。 */
export const MAX_FLOW_STAGES = 15;

export interface StageFormValues {
  readonly code: string;
  readonly name: string;
  readonly sort: string;
}

export const EMPTY_STAGE_FORM: StageFormValues = {
  code: '',
  name: '',
  sort: '',
};

export interface StageValidationCopy {
  readonly required: string;
  readonly invalidCode: string;
  readonly invalidName: string;
  readonly invalidSort: string;
}

/** 表单校验用应用自己的词条，不在模型里写死用户可见文字。 */
export function stageCopy(t: (key: string) => string): StageValidationCopy {
  return {
    required: t('erp.form.required'),
    invalidCode: t('salesFlowStages.errors.invalidCode'),
    invalidName: t('salesFlowStages.errors.invalidName'),
    invalidSort: t('salesFlowStages.errors.invalidSort'),
  };
}

const CODE = /^[A-Za-z0-9_-]+$/u;
const SORT = /^\d+$/u;

export function validateStage(
  values: StageFormValues,
  copy: StageValidationCopy,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  const code = values.code.trim();
  if (!code) errors.code = copy.required;
  else if (code.length > 32 || !CODE.test(code)) errors.code = copy.invalidCode;
  const name = values.name.trim();
  if (!name) errors.name = copy.required;
  else if (name.length > 64) errors.name = copy.invalidName;
  const sort = values.sort.trim();
  if (sort && (!SORT.test(sort) || Number(sort) > 1000))
    errors.sort = copy.invalidSort;
  return errors;
}

/** 空排序不发送，让服务端按现有数量给默认值。 */
export function stageCreateInput(values: StageFormValues) {
  return {
    code: values.code.trim(),
    name: values.name.trim(),
    ...(values.sort.trim() ? { sort: Number(values.sort) } : {}),
  };
}
