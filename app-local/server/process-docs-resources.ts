import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-067 第一片「工艺文件」的资源声明：两张表合成一个 `processDocuments` 业务资源。
 * 只声明、不赋权 —— 新种子与升级命令按角色补三个动作，默认只有 root 放行。
 *
 * `view` 只读文件表；`maintain` 写文件表 + 追加变更记录；`download` 只读文件表，
 * 逐次下载再在端点上重判并叠加物料 items.view。没有删除动作：状态单向，
 * 版本只追加，旧版靠历史列表与下载端点取回。
 *
 * 上传人与变更记录的 actorId 是审计列，不在任何读字段里；人员只由服务层
 * 通过 people.byIds 选择性回 { userId, name }（R-028）。
 */
const NAMESPACE = 'app-local';

const docsTitle = {
  key: 'authorization.processDocuments.tables.documents',
  ns: NAMESPACE,
} as const;
const changesTitle = {
  key: 'authorization.processDocuments.tables.changes',
  ns: NAMESPACE,
} as const;

const DOC_READ_FIELDS = [
  'id', 'itemId', 'docKey', 'category', 'name', 'version',
  'description', 'status', 'uploaderId', 'createdAt',
] as const;
const CHANGE_READ_FIELDS = [
  'id', 'processDocumentId', 'fromVersion', 'toVersion',
  'reason', 'actorId', 'at', 'recipients',
] as const;
const DOC_WRITE_FIELDS = [
  'itemId', 'docKey', 'category', 'name', 'version',
  'description', 'status', 'uploaderId', 'createdAt',
] as const;
const CHANGE_CREATE_FIELDS = [
  'processDocumentId', 'fromVersion', 'toVersion',
  'reason', 'actorId', 'at', 'recipients',
] as const;

const readDocs = defineDatabasePermission((permission) =>
  permission.collection('processDocuments').title(docsTitle).read(DOC_READ_FIELDS),
);
const writeDocs = defineDatabasePermission((permission) =>
  permission
    .collection('processDocuments')
    .title(docsTitle)
    .read(DOC_READ_FIELDS)
    .create(DOC_WRITE_FIELDS)
    .update(['status']),
);
const appendChanges = defineDatabasePermission((permission) =>
  permission
    .collection('processDocumentChanges')
    .title(changesTitle)
    .read(CHANGE_READ_FIELDS)
    .create(CHANGE_CREATE_FIELDS),
);

/** 动作清单写全：框架默认会把删除也登记上。变更记录只 INSERT，没有改 / 删。 */
export const PROCESS_DOC_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  { name: 'processDocuments', title: docsTitle, actions: ['read', 'create', 'update'] },
  { name: 'processDocumentChanges', title: changesTitle, actions: ['read', 'create'] },
];

export const processDocuments = defineCompositeResource('processDocuments', (resource) =>
  resource
    .title({ key: 'authorization.processDocuments.title', ns: NAMESPACE })
    .action('view', (action) =>
      action
        .title({ key: 'authorization.processDocuments.actions.view', ns: NAMESPACE })
        .grant('processDocuments', readDocs),
    )
    .action('maintain', (action) =>
      action
        .title({ key: 'authorization.processDocuments.actions.maintain', ns: NAMESPACE })
        .grant('processDocuments', writeDocs)
        .grant('processDocumentChanges', appendChanges),
    )
    .action('download', (action) =>
      action
        .title({ key: 'authorization.processDocuments.actions.download', ns: NAMESPACE })
        .grant('processDocuments', readDocs),
    ),
);
