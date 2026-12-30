import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-096 第一片：往来单位拆成三层之后，`customers` / `suppliers` 两个复合资源改到新集合上。
 *
 * 库里的五张表 —— businessEntities（公司信息一份）、customers / suppliers（两张档案，
 * id 沿用原 partners.id）、contacts（联系人按档案归属）、customerAddresses（客户交货地址）。
 * 旧的 partners / partnerContacts / partnerAddresses 冻结不删、不再读：适配层与各业务
 * 模块都改读新表，所以旧的表声明不再登记。
 *
 * 销售只持 customers 的三个动作，采购只持 suppliers 的三个动作；root 不受限。
 * 这样「销售读不到供应商」是授权本身的事实，不是端点记得过滤（照 R-013 的权限收窄）。
 * 数据范围初期用全部（R-013 裁定），所以授权里不带 policy。
 *
 * 授权没有字段这一层，写权限只列到端点真会写的列（同 shift-resources.ts）：
 * - `view` 读实体、自己的档案、联系人与客户交货地址；
 * - `create` 建实体与档案（编码由发号器给，建单人是调用者）；带 contactName 时也建联系人；
 * - `update` 读两张表、改档案的可改列、建改联系人与地址；编码、实体归属、建单人都不在改列里。
 *
 * 客户档案保留一列 status：设计里客户没有状态，但本片适配层要保持旧 PATCH status 的
 * 行为，第五片下线旧端点时再删（见迁移 202611260043 的注释）。
 */
const NAMESPACE = 'app-local';

const entityTitle = {
  key: 'authorization.partners.tables.entities',
  ns: NAMESPACE,
} as const;
const customersTitle = {
  key: 'authorization.partners.tables.customers',
  ns: NAMESPACE,
} as const;
const suppliersTitle = {
  key: 'authorization.partners.tables.suppliers',
  ns: NAMESPACE,
} as const;
const contactsTitle = {
  key: 'authorization.partners.tables.contacts',
  ns: NAMESPACE,
} as const;
const addressesTitle = {
  key: 'authorization.partners.tables.addresses',
  ns: NAMESPACE,
} as const;

/** 读响应逐列拼装；createdById 是人员标识，任何读动作都不回。 */
const ENTITY_READ_FIELDS = [
  'id',
  'name',
  'entityType',
  'unifiedCreditCode',
  'registeredAddress',
  'phone',
  'email',
  'createdAt',
  'updatedAt',
] as const;

/** 建实体真会写的列；实体没有建单人列。 */
const ENTITY_CREATE_FIELDS = ENTITY_READ_FIELDS;

/** PATCH 能改的实体列：entityType 不由这个端点改。 */
const ENTITY_UPDATE_FIELDS = [
  'name',
  'unifiedCreditCode',
  'registeredAddress',
  'phone',
  'email',
  'updatedAt',
] as const;

const CUSTOMER_READ_FIELDS = [
  'id',
  'entityId',
  'code',
  'customerGroupCode',
  'salespersonUserId',
  'note',
  'primaryContactId',
  // 复刻补齐第 1 条：档案的十一个新列（lastContactAt 由联系记录片维护）。
  'tradeType',
  'alias',
  'website',
  'sourceCode',
  'levelCode',
  'sizeCode',
  'tagCodes',
  'legalPerson',
  'followUpStatusCode',
  'customFields',
  'lastContactAt',
  'createdAt',
  'updatedAt',
] as const;
const CUSTOMER_CREATE_FIELDS = [...CUSTOMER_READ_FIELDS, 'createdById'] as const;
const CUSTOMER_UPDATE_FIELDS = [
  'customerGroupCode',
  'salespersonUserId',
  'note',
  'primaryContactId',
  'tradeType',
  'alias',
  'website',
  'sourceCode',
  'levelCode',
  'sizeCode',
  'tagCodes',
  'legalPerson',
  'followUpStatusCode',
  'customFields',
  'updatedAt',
] as const;

const SUPPLIER_READ_FIELDS = [
  'id',
  'entityId',
  'code',
  'supplierGroupCode',
  'buyerUserId',
  'payeeAccountNo',
  'payeeBankName',
  'payeeBankCode',
  'note',
  'status',
  'primaryContactId',
  'createdAt',
  'updatedAt',
] as const;
const SUPPLIER_CREATE_FIELDS = [...SUPPLIER_READ_FIELDS, 'createdById'] as const;
const SUPPLIER_UPDATE_FIELDS = [
  'supplierGroupCode',
  'buyerUserId',
  'payeeAccountNo',
  'payeeBankName',
  'payeeBankCode',
  'note',
  'status',
  'primaryContactId',
  'updatedAt',
] as const;

const CONTACT_READ_FIELDS = [
  'id',
  'ownerType',
  'ownerId',
  'name',
  'title',
  'phone',
  'email',
  'isPrimary',
  // 复刻补齐第 1 条：联系人小表的新四列。
  'socialMediaType',
  'socialAccount',
  'department',
  'decisionRole',
  'createdAt',
  'updatedAt',
] as const;
const CONTACT_CREATE_FIELDS = CONTACT_READ_FIELDS;
const CONTACT_UPDATE_FIELDS = [
  'name',
  'title',
  'phone',
  'email',
  'isPrimary',
  'socialMediaType',
  'socialAccount',
  'department',
  'decisionRole',
  'updatedAt',
] as const;

/** 交货地址：读全列、建全列、改内容/默认/状态；没有删除动作。 */
const ADDRESS_READ_FIELDS = [
  'id',
  'customerId',
  'address',
  'isDefault',
  'status',
  'createdAt',
  'updatedAt',
] as const;
const ADDRESS_UPDATE_FIELDS = ['address', 'isDefault', 'status', 'updatedAt'] as const;

const viewEntities = defineDatabasePermission((permission) =>
  permission
    .collection('businessEntities')
    .title(entityTitle)
    .read(ENTITY_READ_FIELDS),
);

const createEntities = defineDatabasePermission((permission) =>
  permission
    .collection('businessEntities')
    .title(entityTitle)
    .read(ENTITY_READ_FIELDS)
    .create([...ENTITY_CREATE_FIELDS]),
);

const updateEntities = defineDatabasePermission((permission) =>
  permission
    .collection('businessEntities')
    .title(entityTitle)
    .read(ENTITY_READ_FIELDS)
    .update([...ENTITY_UPDATE_FIELDS]),
);

const viewCustomers = defineDatabasePermission((permission) =>
  permission.collection('customers').title(customersTitle).read(CUSTOMER_READ_FIELDS),
);

const createCustomers = defineDatabasePermission((permission) =>
  permission
    .collection('customers')
    .title(customersTitle)
    .read(CUSTOMER_READ_FIELDS)
    .create([...CUSTOMER_CREATE_FIELDS]),
);

const updateCustomers = defineDatabasePermission((permission) =>
  permission
    .collection('customers')
    .title(customersTitle)
    .read(CUSTOMER_READ_FIELDS)
    .update([...CUSTOMER_UPDATE_FIELDS]),
);

const viewSuppliers = defineDatabasePermission((permission) =>
  permission.collection('suppliers').title(suppliersTitle).read(SUPPLIER_READ_FIELDS),
);

const createSuppliers = defineDatabasePermission((permission) =>
  permission
    .collection('suppliers')
    .title(suppliersTitle)
    .read(SUPPLIER_READ_FIELDS)
    .create([...SUPPLIER_CREATE_FIELDS]),
);

const updateSuppliers = defineDatabasePermission((permission) =>
  permission
    .collection('suppliers')
    .title(suppliersTitle)
    .read(SUPPLIER_READ_FIELDS)
    .update([...SUPPLIER_UPDATE_FIELDS]),
);

const viewContacts = defineDatabasePermission((permission) =>
  permission.collection('contacts').title(contactsTitle).read(CONTACT_READ_FIELDS),
);

/**
 * 改：联系人读 + 建 + 改。读不能省 —— 加完联系人要回读那一行，详情也要把联系人带出来；
 * `create` 里也含联系人建：建档案时带 contactName 会落一条主联系人。
 */
const writeContacts = defineDatabasePermission((permission) =>
  permission
    .collection('contacts')
    .title(contactsTitle)
    .read(CONTACT_READ_FIELDS)
    .create([...CONTACT_CREATE_FIELDS])
    .update([...CONTACT_UPDATE_FIELDS]),
);

/** 建单位时只建一条主联系人：与 writeContacts 同形，但各持一份声明，不共用 builder。 */
const createContacts = defineDatabasePermission((permission) =>
  permission
    .collection('contacts')
    .title(contactsTitle)
    .read(CONTACT_READ_FIELDS)
    .create([...CONTACT_CREATE_FIELDS])
    .update([...CONTACT_UPDATE_FIELDS]),
);

const viewAddresses = defineDatabasePermission((permission) =>
  permission.collection('customerAddresses').title(addressesTitle).read(ADDRESS_READ_FIELDS),
);

/**
 * R-028 售后加片：只读客户联系方式的窄动作 `customers.viewContacts`。
 * 只展开四组窄列：实体名称、客户编码、联系人四列、交货地址一列。
 * 不带客户分级、来源、标签、跟进状态、联系记录、自定义字段、备注与人员标识。
 */
const viewContactEntities = defineDatabasePermission((permission) =>
  permission.collection('businessEntities').title(entityTitle).read(['id', 'name']),
);
const viewContactArchives = defineDatabasePermission((permission) =>
  permission.collection('customers').title(customersTitle).read(['id', 'code']),
);
const viewContactPeople = defineDatabasePermission((permission) =>
  permission.collection('contacts').title(contactsTitle).read(['name', 'title', 'phone', 'email']),
);
const viewContactAddresses = defineDatabasePermission((permission) =>
  permission.collection('customerAddresses').title(addressesTitle).read(['address']),
);

/** 地址没有独立的建动作端点：两条写端点都挂在 update 上，所以建列也写在 update 里。 */
const updateAddresses = defineDatabasePermission((permission) =>
  permission
    .collection('customerAddresses')
    .title(addressesTitle)
    .read(ADDRESS_READ_FIELDS)
    .create([...ADDRESS_READ_FIELDS])
    .update([...ADDRESS_UPDATE_FIELDS]),
);

export const PARTNER_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'businessEntities',
    title: entityTitle,
    actions: ['read', 'create', 'update'],
  },
  {
    name: 'customers',
    title: customersTitle,
    actions: ['read', 'create', 'update'],
  },
  {
    name: 'suppliers',
    title: suppliersTitle,
    actions: ['read', 'create', 'update'],
  },
  {
    name: 'contacts',
    title: contactsTitle,
    actions: ['read', 'create', 'update'],
  },
  {
    name: 'customerAddresses',
    title: addressesTitle,
    actions: ['read', 'create', 'update'],
  },
];

/**
 * 供别的业务资源复用的窄读：摘要只回 id / code / name，不碰联系方式。
 * 名称在实体上，编码在档案上，所以一条摘要跨两张表。
 */
export type PartnerArchiveSide = 'customers' | 'suppliers';

export function partnerSummaryPermissions(side: PartnerArchiveSide): {
  readonly archive: ReturnType<typeof defineDatabasePermission>;
  readonly entity: ReturnType<typeof defineDatabasePermission>;
} {
  const title = side === 'customers' ? customersTitle : suppliersTitle;
  const archive = defineDatabasePermission((permission) =>
    permission.collection(side).title(title).read(['id', 'code']),
  );
  const entity = defineDatabasePermission((permission) =>
    permission.collection('businessEntities').title(entityTitle).read(['id', 'name']),
  );
  return { archive, entity };
}

/** 客户详情窄读能读的字段：收入记录五列（R-138 补记 A 多 isRefund），销售开票记录四列。 */
const ledgerIncome = defineDatabasePermission((permission) =>
  permission
    .collection('incomeRecords')
    .title({ key: 'authorization.incomeRecords.tables.records', ns: NAMESPACE })
    .read(['docNo', 'incomeDate', 'totalAmount', 'isRefund', 'remark']),
);
const ledgerInvoice = defineDatabasePermission((permission) =>
  permission
    .collection('saleInvoiceRecords')
    .title({ key: 'authorization.saleInvoiceRecords.tables.records', ns: NAMESPACE })
    .read(['docNo', 'invoiceDate', 'totalAmount', 'remark']),
);

/** 客户与供应商同形不同名：动作名一致，授权的对象不同。 */
const definePartnerResource = (id: 'customers' | 'suppliers') =>
  defineCompositeResource(id, (resource) => {
    const side = id === 'customers';
    const base = resource
      .title({ key: `authorization.${id}.title`, ns: NAMESPACE })
      .action('view', (action) =>
        action
          .title({ key: `authorization.${id}.actions.view`, ns: NAMESPACE })
          // 数据范围的键沿用旧名字（partners / partnerContacts / partnerAddresses），
          // 已有环境里管理员设过的范围不因拆表失效；绑定的是新集合。
          .grant('businessEntities', viewEntities)
          .grant('partners', side ? viewCustomers : viewSuppliers)
          .grant('partnerContacts', viewContacts)
          .grant('partnerAddresses', viewAddresses),
      )
      .action('create', (action) =>
        action
          .title({ key: `authorization.${id}.actions.create`, ns: NAMESPACE })
          .grant('businessEntities', createEntities)
          .grant('partners', side ? createCustomers : createSuppliers)
          .grant('partnerContacts', createContacts),
      )
      .action('update', (action) =>
        action
          .title({ key: `authorization.${id}.actions.update`, ns: NAMESPACE })
          .grant('businessEntities', updateEntities)
          .grant('partners', side ? updateCustomers : updateSuppliers)
          .grant('partnerContacts', writeContacts)
          .grant('partnerAddresses', updateAddresses),
      );
    // 2026-12-13：出入库单要手选往来单位，但选单位的人不该拿到档案读权限。
    // `options` 只覆盖 /customers/options 与 /suppliers/options 的摘要三列
    // （id / code / name，不碰联系人、电话、地址与银行信息）；端点按 view 或
    // options 任一放行，老角色仍只持 view，仓管只持 options。
    const summary = partnerSummaryPermissions(id);
    const withOptions = base.action('options', (action) =>
      action
        .title({ key: `authorization.${id}.actions.options`, ns: NAMESPACE })
        .grant('businessEntities', summary.entity)
        .grant('partners', summary.archive),
    );
    // R-096 第二批 / R-138 补记 A：只有客户有这个窄读 —— 销售在客户详情里看本客户的开票与收款。
    // 框架要求每个动作至少授一条；这里收入记录授五列（单号、日期、金额、isRefund、备注），开票记录四列，
    // 不授经办人、付款方、发票号码、明细与客户；端点另按客户过滤。
    if (!side) return withOptions;
    return withOptions
      .action('financeLedgerView', (action) =>
        action
          .title({ key: `authorization.${id}.actions.financeLedgerView`, ns: NAMESPACE })
          .grant('incomeRecords', ledgerIncome)
          .grant('saleInvoiceRecords', ledgerInvoice),
      )
      // R-028 售后加片：只读客户联系方式的窄动作；与 view 分开，不连带建改与其它资源。
      .action('viewContacts', (action) =>
        action
          .title({ key: `authorization.${id}.actions.viewContacts`, ns: NAMESPACE })
          .grant('businessEntities', viewContactEntities)
          .grant('partners', viewContactArchives)
          .grant('partnerContacts', viewContactPeople)
          .grant('partnerAddresses', viewContactAddresses),
      );
  });

export const customers = definePartnerResource('customers');
export const suppliers = definePartnerResource('suppliers');
