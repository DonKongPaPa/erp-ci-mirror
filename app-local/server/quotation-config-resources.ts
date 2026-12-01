import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-022 复刻补齐第 7 条：报价参数与报价公式的业务资源（只声明，不查库、不赋权）。
 *
 * 一个复合资源 `quotationConfigs`，三个动作：view / create / update；没有删除。
 * 授权没有字段这一层：读列在下面逐列声明，`createdById` 是审计列，不进任何读授权；
 * 公式的 `expression` 是只读预览文本，随公式读写但不执行。
 * 物料只读五列（编号、名称、规格、单位），不带两个基准价。
 * 本片有两页，注册时 `ui.place` 到「销售」分组之外没有页面目录需求，交给页面授权。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const paramTitle = title('authorization.quotationConfigs.tables.params');
const formulaTitle = title('authorization.quotationConfigs.tables.formulas');
const itemTitle = title('authorization.items.tables.items');

/** 读列逐项列出；createdById 不在其中，任何读响应都不回。 */
const PARAM_READ = [
  'id', 'name', 'unit', 'inputMode', 'minValue', 'maxValue', 'createdAt', 'updatedAt',
] as const;
const PARAM_CREATE = [
  'name', 'unit', 'inputMode', 'minValue', 'maxValue', 'createdById', 'createdAt', 'updatedAt',
] as const;
const PARAM_UPDATE = [
  'name', 'unit', 'inputMode', 'minValue', 'maxValue', 'updatedAt',
] as const;
const FORMULA_READ = [
  'id', 'name', 'itemId', 'resultCode', 'decimalPlaces', 'expression', 'remark',
  'createdAt', 'updatedAt',
] as const;
const FORMULA_CREATE = [
  'name', 'itemId', 'resultCode', 'decimalPlaces', 'expression', 'remark',
  'createdById', 'createdAt', 'updatedAt',
] as const;
const FORMULA_UPDATE = [
  'name', 'itemId', 'resultCode', 'decimalPlaces', 'expression', 'remark', 'updatedAt',
] as const;

const readParams = defineDatabasePermission((permission) =>
  permission.collection('quotationParams').title(paramTitle).read(PARAM_READ),
);
const writeParams = defineDatabasePermission((permission) =>
  permission
    .collection('quotationParams')
    .title(paramTitle)
    .read(PARAM_READ)
    .create(PARAM_CREATE)
    .update(PARAM_UPDATE),
);
const readFormulas = defineDatabasePermission((permission) =>
  permission.collection('quotationFormulas').title(formulaTitle).read(FORMULA_READ),
);
const writeFormulas = defineDatabasePermission((permission) =>
  permission
    .collection('quotationFormulas')
    .title(formulaTitle)
    .read(FORMULA_READ)
    .create(FORMULA_CREATE)
    .update(FORMULA_UPDATE),
);
/** 公式行回物品摘要：编号、名称、规格、单位；不带基准采购价与销售价。 */
const readItem = defineDatabasePermission((permission) =>
  permission.collection('items').title(itemTitle).read([
    'id', 'code', 'name', 'spec', 'unitCode',
  ]),
);

/** 动作清单写全，否则框架默认把删除也登记上；本片没有删除。 */
export const QUOTATION_CONFIG_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  { name: 'quotationParams', title: paramTitle, actions: ['read', 'create', 'update'] },
  { name: 'quotationFormulas', title: formulaTitle, actions: ['read', 'create', 'update'] },
];

export const quotationConfigs = defineCompositeResource('quotationConfigs', (resource) =>
  resource
    .title(title('authorization.quotationConfigs.title'))
    .action('view', (action) =>
      action
        .title(title('authorization.quotationConfigs.actions.view'))
        .grant('quotationParams', readParams)
        .grant('quotationFormulas', readFormulas)
        .grant('items', readItem),
    )
    .action('create', (action) =>
      action
        .title(title('authorization.quotationConfigs.actions.create'))
        .grant('quotationParams', writeParams)
        .grant('quotationFormulas', writeFormulas)
        .grant('items', readItem),
    )
    .action('update', (action) =>
      action
        .title(title('authorization.quotationConfigs.actions.update'))
        .grant('quotationParams', writeParams)
        .grant('quotationFormulas', writeFormulas)
        .grant('items', readItem),
    ),
);
