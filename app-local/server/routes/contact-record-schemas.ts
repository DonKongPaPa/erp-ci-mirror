import { z } from 'zod';

/** 复刻补齐第 3 条：联系记录五个端点的请求与响应形状。 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const id = z.string().min(1).max(64);
const isoDateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const nullableText = (max: number) =>
  z.union([z.string().trim().max(max), z.null()]).optional();

export const ContactRecordViewSchema = z.object({
  id: z.string(),
  customerId: z.string(),
  contactAt: z.string(),
  nextContactAt: z.string().nullable(),
  methodCode: z.string().nullable(),
  contactPerson: z.string().nullable(),
  content: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const personRef = z.object({ userId: z.string(), name: z.string().nullable() });

export const ContactCustomerRefSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  groupCode: z.string().nullable(),
  levelCode: z.string().nullable(),
  salesperson: personRef.nullable(),
});

export const ContactRecordListRowSchema = ContactRecordViewSchema.extend({
  customer: ContactCustomerRefSchema,
  addUserName: z.string().nullable(),
});

export const ContactRecordPageSchema = z.object({
  items: z.array(ContactRecordListRowSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

export const FollowUpRowSchema = z.object({
  customer: ContactCustomerRefSchema,
  contactAt: z.string().nullable(),
  nextContactDate: z.string().nullable(),
  content: z.string().nullable(),
});

export const FollowUpPageSchema = z.object({
  items: z.array(FollowUpRowSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

export const ContactReportRowSchema = z.object({
  customerCode: z.string(),
  customerName: z.string(),
  groupCode: z.string().nullable(),
  levelCode: z.string().nullable(),
  salespersonName: z.string().nullable(),
  addUserName: z.string().nullable(),
  contactAt: z.string(),
  methodCode: z.string().nullable(),
  contactPerson: z.string().nullable(),
  content: z.string(),
});

export const ContactReportPageSchema = z.object({
  items: z.array(ContactReportRowSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

export const CreateContactRecordBody = z.object({
  contactAt: z.string().min(1).max(40),
  nextContactAt: nullableText(40),
  methodCode: nullableText(32),
  contactPerson: nullableText(128),
  content: z.string().max(4000),
});

export const ContactListQuery = z.object({
  customerId: id.optional(),
  page,
  pageSize,
});

export const CustomerContactListQuery = z.object({ page, pageSize });

export const ContactRangeQuery = z.object({
  range: z.enum(['today', 'month']),
  customerId: id.optional(),
  page,
  pageSize,
});

export const FollowUpQuery = z.object({
  type: z.enum(['planned', 'done']),
  page,
  pageSize,
});

export const ContactReportQuery = z.object({
  from: isoDateOnly.optional(),
  to: isoDateOnly.optional(),
  page,
  pageSize,
});
