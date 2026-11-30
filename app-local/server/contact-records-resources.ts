import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：客户联系记录的资源声明（只声明、不赋权）。
 *
 * 一张 `customerContactRecords` 表，记录客户沟通；读响应不回 createdById，
 * 「添加人」只用于报表里的姓名列。两个动作：view 读记录，create 建记录并连同
 * 事务维护客户上的 lastContactAt / nextContactDate。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;
const tableTitle = title('authorization.contactRecords.tables.records');

const READ_FIELDS = [
  'id', 'customerId', 'contactAt', 'nextContactAt', 'methodCode',
  'contactPerson', 'content', 'createdById', 'createdAt', 'updatedAt',
] as const;
const CREATE_FIELDS = [
  'id', 'customerId', 'contactAt', 'nextContactAt', 'methodCode',
  'contactPerson', 'content', 'createdById', 'createdAt', 'updatedAt',
] as const;

const readRecords = defineDatabasePermission((permission) =>
  permission.collection('customerContactRecords').title(tableTitle).read(READ_FIELDS),
);
const createRecords = defineDatabasePermission((permission) =>
  permission
    .collection('customerContactRecords')
    .title(tableTitle)
    .read(READ_FIELDS)
    .create(CREATE_FIELDS),
);

export const CONTACT_RECORD_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'customerContactRecords',
    title: tableTitle,
    actions: ['read', 'create'],
  },
];

export const customerContactRecords = defineCompositeResource(
  'customerContactRecords',
  (resource) =>
    resource
      .title(title('authorization.contactRecords.title'))
      .action('view', (action) =>
        action
          .title(title('authorization.contactRecords.actions.view'))
          .grant('customerContactRecords', readRecords),
      )
      .action('create', (action) =>
        action
          .title(title('authorization.contactRecords.actions.create'))
          .grant('customerContactRecords', createRecords),
      ),
);
