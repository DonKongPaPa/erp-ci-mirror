import { createEntityClient } from '#lib/entity-client';

export type WarehouseStatus = 'active' | 'inactive';

/** 一座仓库，与 R-020 的 `Warehouse` 逐列对应。编码是人填的短码，仓库不发号。 */
export interface Warehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: WarehouseStatus;
  readonly note: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WarehouseInput {
  readonly code: string;
  readonly name: string;
  readonly note?: string;
}

/** 编码不在里面：带了会被拒（`WAREHOUSE_CODE_IMMUTABLE`）。停用与启用也是它：`{ status }`。 */
export interface WarehouseUpdate {
  readonly name?: string;
  readonly status?: WarehouseStatus;
  readonly note?: string;
}

export interface WarehouseListQuery {
  readonly status?: WarehouseStatus;
  readonly q?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

/** R-020 的仓库三个端点，四个动作都在标准 CRUD 里；没有非标准动作。 */
export class WarehousesClient extends createEntityClient<
  Warehouse,
  WarehouseInput,
  WarehouseUpdate
>('warehouses') {}
