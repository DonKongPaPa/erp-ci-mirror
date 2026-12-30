import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { lineFieldErrors, serverMessage, type Translate } from '#components/erp/messages';

import {
  parseDate,
  parseDecimal,
  today,
} from '../orders/model.js';
import type {
  CreateInspectionInput,
  InspectionLineInput,
  InspectionOrder,
  InspectionScene,
  InspectionTypeCode,
} from './client.js';

/** R-117：五种场景共用同一张表与同一批端点；下拉与 URL 预选都按这个顺序。 */
export const INSPECTION_SCENES: readonly InspectionScene[] = [
  'iqc', 'ipqc', 'fqc', 'oqc', 'free',
];

/** 只有这三种场景要求上游单据；free 全跳过，IQC 另走 purchaseOrderId。 */
export const SOURCE_SCENES: readonly InspectionScene[] = ['ipqc', 'fqc', 'oqc'];

/**
 * 检验单表单的纯逻辑。不合格、可入库、退货三个算列与采购数量只回显、不发请求；
 * 这里只收原始输入、校验必填与数量上限，不替服务端算数。
 */

export interface LineDraft {
  readonly key: string;
  readonly itemId: string;
  readonly itemLabel: string;
  /** 物料单位，给数量框做单位后缀；拿不到就是空串。 */
  readonly unitCode: string;
  readonly purchaseQty: string;
  readonly inspectionTypeCode: InspectionTypeCode;
  readonly receivedQty: string;
  readonly inspectionQty: string;
  readonly qualifiedQty: string;
  readonly samplingQty: string;
  readonly samplingQualifiedQty: string;
  readonly lossQty: string;
  readonly retainedQty: string;
  readonly note: string;
}

export interface InspectionFormValues {
  readonly scene: InspectionScene;
  readonly inspectionDate: string;
  readonly purchaseOrderId: string;
  readonly purchaseOrderLabel: string;
  /** IPQC 工单 / FQC 完工入库 / OQC 销售出库的上游标识；free 与 IQC 为空。 */
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly inspectorUserId: string;
  readonly remark: string;
  readonly fileIds: readonly string[];
  readonly lines: readonly LineDraft[];
}

export function emptyInspectionForm(scene: InspectionScene = 'iqc'): InspectionFormValues {
  return {
    scene,
    inspectionDate: today(),
    sourceId: '',
    sourceLabel: '',
    purchaseOrderId: '',
    purchaseOrderLabel: '',
    inspectorUserId: '',
    remark: '',
    fileIds: [],
    lines: [],
  };
}

/**
 * R-021 条目 11：详情页「检验」按钮带 `?purchaseOrderId=` 进新建页，
 * 用窄端点的订单选项预填表头与可检明细；取不到订单时保持空表，让用户自己选。
 */
export function inspectionFormFromOrder(
  order: {
    readonly id: string;
    readonly orderNo: string;
    readonly lines: readonly {
      readonly itemId: string;
      readonly item: { readonly code: string; readonly name: string; readonly unitCode: string };
      readonly purchaseQty: number;
      readonly receivedRemainQty: number;
    }[];
  },
): InspectionFormValues {
  return {
    ...emptyInspectionForm(),
    purchaseOrderId: order.id,
    purchaseOrderLabel: order.orderNo,
    lines: order.lines
      .filter((line) => line.receivedRemainQty > 0)
      .map((line) => lineFromOrder(order.id, line)),
  };
}

/**
 * 从选来的采购订单行建草稿：收货与检验默认填未占用的采购数量（按实际到货改），
 * 合格数量留空由检验员自己填。
 */
export function lineFromOrder(
  orderId: string,
  line: {
    readonly itemId: string;
    readonly item: { readonly code: string; readonly name: string; readonly unitCode: string };
    readonly purchaseQty: number;
    readonly receivedRemainQty: number;
  },
): LineDraft {
  const remain = String(line.receivedRemainQty);
  return {
    key: `${orderId}-${line.itemId}`,
    itemId: line.itemId,
    itemLabel: `${line.item.code} ${line.item.name}`,
    unitCode: line.item.unitCode ?? '',
    purchaseQty: String(line.purchaseQty),
    inspectionTypeCode: 'full',
    receivedQty: remain,
    inspectionQty: remain,
    qualifiedQty: '',
    samplingQty: '0',
    samplingQualifiedQty: '0',
    lossQty: '0',
    retainedQty: '0',
    note: '',
  };
}

export function inspectionFormOf(
  inspection: InspectionOrder,
): InspectionFormValues {
  return {
    scene: inspection.scene,
    inspectionDate: inspection.inspectionDate,
    sourceId: inspection.sourceId ?? '',
    sourceLabel: inspection.workOrder?.docNo ?? inspection.stockDoc?.docNo ?? '',
    purchaseOrderId: inspection.purchaseOrder?.id ?? '',
    purchaseOrderLabel: inspection.purchaseOrder?.orderNo ?? '',
    inspectorUserId: inspection.inspector?.userId ?? '',
    remark: inspection.remark,
    fileIds: inspection.files.map((file) => file.id),
    lines: inspection.lines.map((line, index) => ({
      key: `line-${index}-${line.id}`,
      itemId: line.itemId,
      itemLabel: `${line.item.code} ${line.item.name}`,
      unitCode: line.item.unitCode ?? '',
      purchaseQty: String(line.purchaseQty),
      inspectionTypeCode: line.inspectionTypeCode,
      receivedQty: String(line.receivedQty),
      inspectionQty: String(line.inspectionQty),
      qualifiedQty: String(line.qualifiedQty),
      samplingQty: String(line.samplingQty),
      samplingQualifiedQty: String(line.samplingQualifiedQty),
      lossQty: String(line.lossQty),
      retainedQty: String(line.retainedQty),
      note: line.note ?? '',
    })),
  };
}

/** 只用于回显：公式与服务端 derivedQuantities 相同，页面不把它写回请求。 */
export function derivedOf(line: LineDraft): {
  readonly unqualified: number;
  readonly releasable: number;
  readonly return: number;
} {
  const number = (value: string): number => parseDecimal(value) ?? 0;
  return {
    // 合格数量大于检验数量时不能把不合格数量显示成负数（见 qualifiedQtyError）。
    unqualified: Math.max(0, number(line.inspectionQty) - number(line.qualifiedQty)),
    releasable: number(line.qualifiedQty),
    return: number(line.receivedQty) - number(line.qualifiedQty),
  };
}

/** 小修片 A 第 2 条：表单即时提示用；合格数量不得大于检验数量。 */
export function qualifiedQtyError(line: LineDraft, t: Translate): string | undefined {
  const inspection = parseDecimal(line.inspectionQty ?? '');
  const qualified = parseDecimal(line.qualifiedQty ?? '');
  if (inspection === undefined || qualified === undefined) return undefined;
  return qualified > inspection ? t('inspections.errors.qualifiedExceed') : undefined;
}

export interface CompletionOutcome {
  readonly status: 'passed' | 'partial' | 'failed';
  readonly releasable: number;
}

/** 小修片 A 第 3 条：完成检验前的确认框用；判定口径与服务端 complete 一致。 */
export function completionOutcomeOf(
  lines: readonly {
    readonly inspectionQty: number;
    readonly qualifiedQty: number;
    readonly releasableQty?: number;
  }[],
): CompletionOutcome {
  const qualifiedAll = lines.length > 0 &&
    lines.every((line) => line.qualifiedQty === line.inspectionQty);
  const qualifiedNone = lines.every((line) => line.qualifiedQty === 0);
  return {
    status: qualifiedAll ? 'passed' : qualifiedNone ? 'failed' : 'partial',
    releasable: lines.reduce(
      (sum, line) => sum + (line.releasableQty ?? line.qualifiedQty),
      0,
    ),
  };
}

export function validateInspectionForm(
  values: InspectionFormValues,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  // R-117：只有 IQC 要采购单；IPQC/FQC/OQC 要上游单据；free 两者都不要。
  if (values.scene === 'iqc' && !values.purchaseOrderId)
    errors.purchaseOrderId = t('inspections.errors.orderRequired');
  if (SOURCE_SCENES.includes(values.scene) && !values.sourceId.trim())
    errors.sourceId = t('inspections.errors.sourceRequired');
  if (!values.inspectionDate.trim())
    errors.inspectionDate = t('inspections.errors.dateRequired');
  else if (!parseDate(values.inspectionDate))
    errors.inspectionDate = t('inspections.errors.dateInvalid');
  if (values.lines.length === 0)
    errors.lines = t('inspections.errors.linesRequired');

  const used = new Set<string>();
  for (const [index, line] of values.lines.entries()) {
    const lineNo = index + 1;
    const at = (suffix: string) => `${suffix}-${line.key}`;
    if (!line.itemId) errors[at('itemId')] = t('inspections.errors.itemRequired');
    if (used.has(line.itemId))
      errors[at('itemId')] = t('inspections.errors.itemDuplicated');
    used.add(line.itemId);

    const amounts: Record<string, number> = {};
    // R-070：收货、检验、合格三个数量必填；提示写明第几行的哪一项。
    for (const [key, labelKey] of [
      ['receivedQty', 'inspections.fields.receivedQty'],
      ['inspectionQty', 'inspections.fields.inspectionQty'],
      ['qualifiedQty', 'inspections.fields.qualifiedQty'],
    ] as const) {
      const raw = (line[key] ?? '').trim();
      if (raw === '') {
        errors[at(key)] = t('inspections.errors.qtyRequired', {
          line: lineNo, field: t(labelKey),
        });
        continue;
      }
      const value = parseDecimal(raw);
      if (value === undefined || value < 0) {
        errors[at(key)] = t('inspections.errors.qtyInvalid');
        continue;
      }
      amounts[key] = value;
    }
    for (const key of [
      'samplingQty', 'samplingQualifiedQty', 'lossQty', 'retainedQty',
    ] as const) {
      const value = parseDecimal(line[key] ?? '');
      if (value === undefined || value < 0) {
        errors[at(key)] = t('inspections.errors.qtyInvalid');
        continue;
      }
      amounts[key] = value;
    }
    const receivedBlank = (line.receivedQty ?? '').trim() === '';
    const inspectionBlank = (line.inspectionQty ?? '').trim() === '';
    if (!receivedBlank && !(amounts.receivedQty > 0))
      errors[at('receivedQty')] = t('inspections.errors.qtyPositive');
    if (!inspectionBlank && !(amounts.inspectionQty > 0))
      errors[at('inspectionQty')] = t('inspections.errors.qtyPositive');
    if (amounts.receivedQty !== undefined && amounts.inspectionQty !== undefined &&
        amounts.inspectionQty > amounts.receivedQty)
      errors[at('inspectionQty')] = t('inspections.errors.inspectionExceed');
    if (amounts.inspectionQty !== undefined && amounts.qualifiedQty !== undefined &&
        amounts.qualifiedQty > amounts.inspectionQty)
      errors[at('qualifiedQty')] = t('inspections.errors.qualifiedExceed');
    if (amounts.inspectionQty !== undefined && amounts.samplingQty !== undefined &&
        amounts.samplingQty > amounts.inspectionQty)
      errors[at('samplingQty')] = t('inspections.errors.samplingExceed');
    if (amounts.samplingQty !== undefined && amounts.samplingQualifiedQty !== undefined &&
        amounts.samplingQualifiedQty > amounts.samplingQty)
      errors[at('samplingQualifiedQty')] = t('inspections.errors.samplingQualifiedExceed');
    if (line.inspectionTypeCode === 'sampling' && !((amounts.samplingQty ?? 0) > 0))
      errors[at('samplingQty')] = t('inspections.errors.samplingRequired');
    if ([...(line.note ?? '')].length > 500)
      errors[at('note')] = t('inspections.errors.noteTooLong');
  }
  return errors;
}

function optionalNumber(value: string): number | undefined {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? undefined : Number(trimmed);
}

/** 发给端点的明细只含原始输入；四个算列与采购数量一律不带。 */
export function lineInputsOf(
  values: InspectionFormValues,
): readonly InspectionLineInput[] {
  return values.lines.map((line) => ({
    itemId: line.itemId,
    inspectionTypeCode: line.inspectionTypeCode,
    receivedQty: Number(line.receivedQty),
    inspectionQty: Number(line.inspectionQty),
    qualifiedQty: Number(line.qualifiedQty),
    samplingQty: Number(line.samplingQty),
    samplingQualifiedQty: Number(line.samplingQualifiedQty),
    ...(optionalNumber(line.lossQty) === undefined
      ? {}
      : { lossQty: optionalNumber(line.lossQty)! }),
    ...(optionalNumber(line.retainedQty) === undefined
      ? {}
      : { retainedQty: optionalNumber(line.retainedQty)! }),
    ...((line.note ?? '').trim() ? { note: line.note.trim() } : {}),
  }));
}

/** 发给端点的表头：空串不发明键，详情回显的采购单号只用于展示。 */
export function createInputOf(
  values: InspectionFormValues,
): CreateInspectionInput {
  return {
    scene: values.scene,
    inspectionDate: values.inspectionDate.trim(),
    // 非 IQC 不送采购单；free 不送任何上游键，服务端把三个外键写 null。
    ...(values.scene === 'iqc' ? { purchaseOrderId: values.purchaseOrderId.trim() } : {}),
    ...(SOURCE_SCENES.includes(values.scene) ? { sourceId: values.sourceId.trim() } : {}),
    ...(values.inspectorUserId.trim()
      ? { inspectorUserId: values.inspectorUserId.trim() }
      : {}),
    ...(values.remark.trim() ? { remark: values.remark.trim() } : {}),
    fileIds: [...values.fileIds],
    lines: lineInputsOf(values),
  };
}

/** 服务端的规则码落到哪一项下面；提示用服务端翻好的那句话。 */
export function inspectionFieldErrors(
  error: unknown,
  lines?: readonly { readonly key: string }[],
  t?: Translate,
): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  const message = serverMessage(error);
  const positioned = lineFieldErrors(
    error,
    message,
    ({ line, field }) => {
      const key = lines?.[line - 1]?.key;
      return key === undefined ? undefined : `${field}-${key}`;
    },
    t,
  );
  if (positioned !== undefined) return positioned;
  switch (error.reason) {
    case 'IQC_ORDER_INVALID':
      return { purchaseOrderId: message };
    case 'INSPECTION_SOURCE_INVALID':
      return { sourceId: message };
    case 'IQC_PERSON_INVALID':
      return { inspectorUserId: message };
    case 'IQC_DUPLICATE_ITEM':
    case 'IQC_QTY_INVALID':
    case 'IQC_RECEIVED_EXCEED':
    case 'ITEM_NOT_FOUND':
    case 'ITEM_INACTIVE':
      return { lines: message };
    case 'FILE_NOT_FOUND':
    case 'FILE_UNAVAILABLE':
    case 'FILE_TOO_MANY':
      return { fileIds: message };
    default:
      return {};
  }
}
