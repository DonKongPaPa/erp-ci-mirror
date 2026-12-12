/**
 * 标准 CRUD 页面客户端的骨头：端点直接回裸对象或一页，四个动作都走同一套路径。
 * 只迁结构完全相同的页面；复制、停用、作废、反查这类非标准动作留在各自的 client.ts。
 */
import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

/** 拼查询串：空、undefined、null 与 false 都不发，端点不必区分「没传」和「关掉」。 */
export function queryStringOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '' && value !== null && value !== false)
      search.set(key, String(value));
  }
  return search.toString();
}

export function createEntityClient<Entity, CreateInput, UpdateInput>(
  basePath: string,
) {
  return class EntityClient {
    constructor(protected readonly api: ApiClient) {}

    list(query: object = {}): Promise<EntityPage<Entity>> {
      return this.api.request<EntityPage<Entity>>({
        path: `${basePath}?${queryStringOf(query)}`,
      });
    }

    get(id: string): Promise<Entity> {
      return this.api.request<Entity>({
        path: `${basePath}/${encodeURIComponent(id)}`,
      });
    }

    create(input: CreateInput): Promise<Entity> {
      return this.api.request<Entity>({
        path: basePath,
        method: 'POST',
        json: input,
      });
    }

    update(id: string, input: UpdateInput): Promise<Entity> {
      return this.api.request<Entity>({
        path: `${basePath}/${encodeURIComponent(id)}`,
        method: 'PATCH',
        json: input,
      });
    }
  };
}
