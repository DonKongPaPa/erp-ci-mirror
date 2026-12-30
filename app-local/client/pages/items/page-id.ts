/**
 * 物料页的页面授权 id（《基座ERP前端设计》1.3）：物料清单、计量单位、物料分类三个标签共用一条路由、
 * 一个页面授权 id。它只管「能不能打开这一页」；打开之后能读、能写由 `items` 业务资源的 view / create / manage 决定。
 * 页面授权给销售、采购与工艺（工艺由 2026-12-21 小修片 B 种子补）；新建由 items.create 另给工艺（2026-12-22），
 * 管理动作（改、复制、停用、单位与分类）只给 root，不写进任何业务角色的 seed。
 * 存量授权记的是这个 id，改名属于数据迁移，不是重构。
 */
export const ITEMS_PAGE_ID = 'items' as const;

/**
 * 业务资源（R-019 服务端登记的形状）：物料、计量单位、物料分类合成一个 `items` 资源 ——
 * 读三张表要 view，新建物料要 create 或 manage，其余建改三张表要 manage。
 */
export const ITEMS_RESOURCE = { type: 'composite', id: 'items' } as const;

/** 三个标签各自要的权限：读靠 `items` 的 view，三个标签的写靠 manage；新建物料由 index 另看 create。 */
export interface ListAccess {
  readonly canView: boolean;
  readonly canManage: boolean;
  /** 权限还没落定：先不发请求。 */
  readonly pending: boolean;
}
