import { z } from 'zod';

/**
 * R-096 第二片：CRM 与供应商管理两组端点的 zod schema。
 *
 * 请求体里没有 `code`：编码只由发号器给（客户 CU-、供应商 SU-），客户端传了也被剥掉。
 * 客户的请求与响应都没有 status —— 第五片已删掉第一片暂留的 customers.status 列；
 * 供应商保留状态，停用是 PATCH 的一个字段，不另开端点。
 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const id = z.string().min(1).max(64);
const status = z.enum(['active', 'inactive']);
const partyName = z.string().trim().min(1).max(128);
const nullableText = (max: number) =>
  z.union([z.string().trim().min(1).max(max), z.null()]).optional();
const nullableBankCode = z
  .union([z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9]+$/u), z.null()])
  .optional();
/** 空关键词与纯空白等价于不传；去掉首尾空格后交给服务按词拆。 */
const optionalQ = z
  .string()
  .max(128)
  .optional()
  .transform((value) =>
    value === undefined || value.trim() === '' ? undefined : value.trim(),
  );

const personRef = z.object({ userId: z.string(), name: z.string().nullable() });
const primaryContact = z.object({
  name: z.string(),
  phone: z.string().nullable(),
  title: z.string().nullable(),
});
const partyContact = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  isPrimary: z.boolean(),
  // 复刻补齐第 1 条：联系人小表的社媒 / 部门 / 决策角色。
  socialMediaType: z.string().nullable(),
  socialAccount: z.string().nullable(),
  department: z.string().nullable(),
  decisionRole: z.string().nullable(),
});
const customField = z.object({
  name: z.string().trim().min(1).max(64),
  value: z.string().max(255),
});
/** 客户档案的复刻字段：编码即迁移来源键，字典类存 code，不做通用字段引擎。 */
const customerReplicaBody = {
  tradeType: nullableText(32),
  alias: nullableText(128),
  website: nullableText(255),
  sourceCode: nullableText(32),
  levelCode: nullableText(32),
  sizeCode: nullableText(32),
  tagCodes: z.array(z.string().min(1).max(32)).max(20).nullable().optional(),
  legalPerson: nullableText(128),
  followUpStatusCode: nullableText(32),
  // RS-CUS-013：旧系统「绑定百卓账号」的外部账号标识，纯文本记录，不校验、不联动。
  legacyAccount: nullableText(128),
  customFields: z.array(customField).nullable().optional(),
} as const;
const partyAddress = z.object({
  id: z.string(),
  address: z.string(),
  isDefault: z.boolean(),
  status,
  createdAt: z.string(),
  updatedAt: z.string(),
});
const partyEntity = z.object({
  id: z.string(),
  name: z.string(),
  entityType: z.string(),
  unifiedCreditCode: z.string().nullable(),
  registeredAddress: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
});

const paged = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ items: z.array(item), total: z.number(), page: z.number(), pageSize: z.number() });

const partyOption = z.object({ id: z.string(), code: z.string(), name: z.string() });

const createPartyBody = {
  // 名称在服务层校验（有授权的人先过 schema，再拿规则码）；指定 entityId 时可以不填。
  name: partyName.optional(),
  entityId: id.optional(),
  entityType: z.enum(['company', 'person']).optional(),
  taxId: nullableText(64),
  address: nullableText(512),
  phone: nullableText(64),
  email: nullableText(254),
  group: nullableText(32),
  note: nullableText(2000),
} as const;

const updatePartyBody = {
  name: partyName.optional(),
  taxId: nullableText(64),
  address: nullableText(512),
  phone: nullableText(64),
  email: nullableText(254),
  group: nullableText(32),
  note: nullableText(2000),
} as const;

const addressBody = {
  address: z.string().trim().min(1).max(512),
  isDefault: z.boolean().optional(),
} as const;

/* -------------------------------------------------------------------------- */
/* 客户（CRM）                                                                 */
/* -------------------------------------------------------------------------- */

const isoDateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const CustomerListQuery = z.object({
  q: optionalQ,
  group: z.string().min(1).max(32).optional(),
  salesperson: z.string().min(1).max(64).optional(),
  // 复刻补齐第 2 条：档案筛选；联系日期按 lastContactAt，日期含端点。
  sourceCode: z.string().min(1).max(32).optional(),
  levelCode: z.string().min(1).max(32).optional(),
  followUpStatusCode: z.string().min(1).max(32).optional(),
  contactFrom: isoDateOnly.optional(),
  contactTo: isoDateOnly.optional(),
  nextContactFrom: isoDateOnly.optional(),
  nextContactTo: isoDateOnly.optional(),
  page,
  pageSize,
});
export type CustomerListQueryInput = z.infer<typeof CustomerListQuery>;

export const CustomerOptionsQuery = z.object({ q: optionalQ, page, pageSize });

export const CustomerListRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  group: z.string().nullable(),
  salesperson: personRef.nullable(),
  primaryContact: primaryContact.nullable(),
  // 复刻补齐第 2 条：字典名称（码缺失时回码）与最近联系时间。
  source: z.string().nullable(),
  level: z.string().nullable(),
  followUpStatus: z.string().nullable(),
  lastContactAt: z.string().nullable(),
  // RS-CUS-009：行末「设为隐藏 / 推荐」写下的状态列；null 表示未设置。
  hiddenFromMall: z.boolean().nullable(),
  isRecommended: z.boolean().nullable(),
  // 只有 salesOrders.view 才回这一列；没有权限时键不存在，不是 0。
  relatedOrderCount: z.number().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const CustomerListSchema = paged(CustomerListRowSchema);

export const CustomerDetailSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  entity: partyEntity,
  group: z.string().nullable(),
  salesperson: personRef.nullable(),
  note: z.string().nullable(),
  // 复刻补齐第 1 条：档案字段；lastContactAt 供第 2 条列表的联系记录列读。
  tradeType: z.string().nullable(),
  alias: z.string().nullable(),
  website: z.string().nullable(),
  sourceCode: z.string().nullable(),
  levelCode: z.string().nullable(),
  sizeCode: z.string().nullable(),
  tagCodes: z.array(z.string()).nullable(),
  legalPerson: z.string().nullable(),
  followUpStatusCode: z.string().nullable(),
  customFields: z.array(customField).nullable(),
  lastContactAt: z.string().nullable(),
  nextContactDate: z.string().nullable(),
  // RS-CUS-009：客户行末设置的状态；null 表示未设置。
  hiddenFromMall: z.boolean().nullable(),
  isRecommended: z.boolean().nullable(),
  // RS-CUS-013：绑定账号的历史记录；null 表示未填写。
  legacyAccount: z.string().nullable(),
  // R-071 第 4 条：客户附件只有这四列，不回存储键与上传人。
  files: z.array(z.object({
    id: z.string(), name: z.string(), contentType: z.string(), size: z.number(),
  })),
  contacts: z.array(partyContact),
  addresses: z.array(partyAddress),
  // RS-CUS-022：新建人只回标识与姓名（没有邮箱、手机号、工号）。
  createdBy: z.object({ userId: z.string(), name: z.string() }).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // 写端点的回包才有：新建时是否挂到已有实体、该实体是否也是供应商；
  // 改实体信息时该实体是否也有供应商档案（页面据此提示会一起改）。
  linkedExistingEntity: z.boolean().optional(),
  linkedEntityIsSupplier: z.boolean().optional(),
  sharedWithSupplier: z.boolean().optional(),
  // 同侧详情/写回包都有；只回答「另一侧档案是否存在」，不暴露另一侧字段。
  alsoSupplier: z.boolean(),
});


/** R-028 售后加片：只持 customers.viewContacts 时的窄形状（列表每行与详情共用）。 */
export const CustomerNarrowContactSchema = z.object({
  name: z.string(),
  title: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
});

export const CustomerNarrowAddressSchema = z.object({
  address: z.string(),
});

export const CustomerNarrowRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  contacts: z.array(CustomerNarrowContactSchema),
  addresses: z.array(CustomerNarrowAddressSchema),
});

export const CustomerNarrowListSchema = paged(CustomerNarrowRowSchema);
export const CustomerNarrowDetailSchema = CustomerNarrowRowSchema;
export const CustomerListResponseSchema = z.union([CustomerListSchema, CustomerNarrowListSchema]);
export const CustomerDetailResponseSchema = z.union([
  CustomerDetailSchema,
  CustomerNarrowDetailSchema,
]);

export const CustomerOptionsSchema = paged(partyOption);

/**
 * R-096 第二批 / R-138 补记 A：客户详情的开票 / 收款窄读。一行是单号、日期、金额、是否退款、备注
 * 五列（出库行仍是四键 + 仓库）—— 没有单据标识，不能拿它去读单据详情；也没有经办人、客户摘要、付款方与类型。
 */
export const CustomerLedgerQuery = z.object({
  kind: z.enum(['income', 'invoice', 'out']),
  page,
  pageSize,
});

export const CustomerLedgerEntrySchema = z.object({
  docNo: z.string(),
  date: z.string(),
  amount: z.number(),
  /** R-138 补记 A：收款 / 开票窄读的退款标识；出库窄读没有这一列。 */
  isRefund: z.boolean().optional(),
  remark: z.string(),
  /** 出库窄读才有：该单明细涉及的仓库（去重）。 */
  warehouses: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
});

export const CustomerLedgerSchema = paged(CustomerLedgerEntrySchema);

export const CreateCustomerBody = z.object({
  ...createPartyBody,
  ...customerReplicaBody,
  salespersonUserId: nullableText(64),
  // RS-CUS-009：行末两项状态标记，可空；不填表示未设置。
  hiddenFromMall: z.boolean().nullable().optional(),
  isRecommended: z.boolean().nullable().optional(),
  // R-071 第 4 条：整组附件 id，最多 10 个；上传走通用 /doc-files。
  fileIds: z.array(z.string().min(1).max(64)).optional(),
});
export type CreateCustomerInput = z.infer<typeof CreateCustomerBody>;

export const UpdateCustomerBody = z.object({
  ...updatePartyBody,
  ...customerReplicaBody,
  salespersonUserId: nullableText(64),
  // RS-CUS-009：行末两项状态标记；只发要改的那一个键。
  hiddenFromMall: z.boolean().nullable().optional(),
  isRecommended: z.boolean().nullable().optional(),
  fileIds: z.array(z.string().min(1).max(64)).optional(),
});
export type UpdateCustomerInput = z.infer<typeof UpdateCustomerBody>;

/* -------------------------------------------------------------------------- */
/* 供应商                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * 复刻补齐（第三批，R-015）：供应商的法人姓名与自定义字段。
 * customFields 的形状由服务层判（非 {name,value} 数组 422 SUPPLIER_CUSTOM_FIELD_INVALID），
 * 线上形状放宽，zod 只收口 legalPerson。
 */
const supplierReplicaBody = {
  legalPerson: nullableText(128),
  // RS-PUR-012：只记外部账号标识；商城访问权限不在此列（另走设计门）。
  legacyAccount: nullableText(128),
  customFields: z.unknown().optional(),
} as const;

export const SupplierListQuery = z.object({
  q: optionalQ,
  group: z.string().min(1).max(32).optional(),
  buyer: z.string().min(1).max(64).optional(),
  status: status.optional(),
  // 复刻补齐（第三批，R-015）：displayStatus 与 status 同义；自定义字段筛选
  // 两个同时给才过滤，只给一个在 schema 上 400。
  displayStatus: status.optional(),
  customFieldName: z.string().trim().min(1).max(64).optional(),
  customFieldValue: z.string().min(1).max(255).optional(),
  page,
  pageSize,
})
  .superRefine((value, ctx) => {
    const hasName = value.customFieldName !== undefined;
    const hasValue = value.customFieldValue !== undefined;
    if (hasName !== hasValue) {
      ctx.addIssue({
        code: 'custom',
        path: hasName ? ['customFieldValue'] : ['customFieldName'],
        message: 'customFieldName and customFieldValue must be given together',
      });
    }
  });
export type SupplierListQueryInput = z.infer<typeof SupplierListQuery>;

export const SupplierOptionsQuery = z.object({ q: optionalQ, page, pageSize });

export const SupplierListRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  group: z.string().nullable(),
  buyer: personRef.nullable(),
  primaryContact: primaryContact.nullable(),
  status,
  // RS-PUR-012 / RS-PUR-007：列表新列与行末状态标记。
  legacyAccount: z.string().nullable(),
  hiddenFromMall: z.boolean().nullable(),
  isRecommended: z.boolean().nullable(),
  // 只有 purchaseOrders.view 才回这一列；没有权限时键不存在，不是 0。
  relatedOrderCount: z.number().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const SupplierListSchema = paged(SupplierListRowSchema);

export const SupplierDetailSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  entity: partyEntity,
  group: z.string().nullable(),
  buyer: personRef.nullable(),
  payeeAccountNo: z.string().nullable(),
  payeeBankName: z.string().nullable(),
  payeeBankCode: z.string().nullable(),
  note: z.string().nullable(),
  status,
  // 复刻补齐（第三批，R-015）：法人姓名、自定义字段与附件窄视图（只有四列）。
  legalPerson: z.string().nullable(),
  legacyAccount: z.string().nullable(),
  hiddenFromMall: z.boolean().nullable(),
  isRecommended: z.boolean().nullable(),
  customFields: z.array(customField).nullable(),
  files: z.array(z.object({
    id: z.string(), name: z.string(), contentType: z.string(), size: z.number(),
  })),
  contacts: z.array(partyContact),
  createdAt: z.string(),
  updatedAt: z.string(),
  linkedExistingEntity: z.boolean().optional(),
  linkedEntityIsCustomer: z.boolean().optional(),
  sharedWithCustomer: z.boolean().optional(),
  alsoCustomer: z.boolean(),
});

export const SupplierOptionsSchema = paged(partyOption);

export const CreateSupplierBody = z.object({
  ...createPartyBody,
  buyerUserId: nullableText(64),
  payeeAccountNo: nullableText(64),
  payeeBankName: nullableText(128),
  payeeBankCode: nullableBankCode,
  ...supplierReplicaBody,
  // RS-PUR-007：行末两项状态标记，可空；不填表示未设置。
  hiddenFromMall: z.boolean().nullable().optional(),
  isRecommended: z.boolean().nullable().optional(),
  // 整组附件 id，最多 10 个（超出的在服务层 422）；上传走通用 /doc-files。
  fileIds: z.array(z.string().min(1).max(64)).optional(),
});
export type CreateSupplierInput = z.infer<typeof CreateSupplierBody>;

export const UpdateSupplierBody = z.object({
  ...updatePartyBody,
  buyerUserId: nullableText(64),
  payeeAccountNo: nullableText(64),
  payeeBankName: nullableText(128),
  payeeBankCode: nullableBankCode,
  status: status.optional(),
  ...supplierReplicaBody,
  // RS-PUR-007：只发要改的那一个键；另一个键保持原值。
  hiddenFromMall: z.boolean().nullable().optional(),
  isRecommended: z.boolean().nullable().optional(),
  fileIds: z.array(z.string().min(1).max(64)).optional(),
});
export type UpdateSupplierInput = z.infer<typeof UpdateSupplierBody>;

/* -------------------------------------------------------------------------- */
/* 联系人 / 地址（两组共用形状，响应各自只回本档案的行）                       */
/* -------------------------------------------------------------------------- */

export const PartyContactSchema = partyContact;

export const CreateContactBody = z.object({
  name: partyName,
  title: nullableText(128),
  phone: nullableText(64),
  email: nullableText(254),
  isPrimary: z.boolean().optional(),
  socialMediaType: nullableText(32),
  socialAccount: nullableText(128),
  department: nullableText(128),
  decisionRole: nullableText(32),
});
export type CreateContactInput = z.infer<typeof CreateContactBody>;

export const UpdateContactBody = z.object({
  name: partyName.optional(),
  title: nullableText(128),
  phone: nullableText(64),
  email: nullableText(254),
  isPrimary: z.boolean().optional(),
  socialMediaType: nullableText(32),
  socialAccount: nullableText(128),
  department: nullableText(128),
  decisionRole: nullableText(32),
});
export type UpdateContactInput = z.infer<typeof UpdateContactBody>;

export const AddressSchema = partyAddress;

export const CreateAddressBody = z.object({ ...addressBody });
export type CreateAddressInput = z.infer<typeof CreateAddressBody>;

export const UpdateAddressBody = z.object({
  address: z.string().trim().min(1).max(512).optional(),
  isDefault: z.boolean().optional(),
  status: status.optional(),
});
export type UpdateAddressInput = z.infer<typeof UpdateAddressBody>;
