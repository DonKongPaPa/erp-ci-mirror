import type { ApiClient } from '@nocobase/app-client';

import type {
  LabelFieldKey,
  LabelFontSize,
  LabelTemplate,
} from '#lib/label-templates';

export interface LabelTemplateInput {
  readonly name: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly fields: readonly LabelFieldKey[];
  readonly fontSize: LabelFontSize;
  readonly isDefault: boolean;
}

/** 只调用服务端已有的六条端点，不造额外请求。 */
export class LabelTemplatesClient {
  constructor(private readonly api: ApiClient) {}

  list(): Promise<{ items: readonly LabelTemplate[] }> {
    return this.api.request<{ items: readonly LabelTemplate[] }>({
      path: 'label-templates',
    });
  }

  create(input: LabelTemplateInput): Promise<LabelTemplate> {
    return this.api.request<LabelTemplate>({
      path: 'label-templates',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: LabelTemplateInput): Promise<LabelTemplate> {
    return this.api.request<LabelTemplate>({
      path: `label-templates/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  remove(id: string): Promise<void> {
    return this.api.request<void>({
      path: `label-templates/${encodeURIComponent(id)}`,
      method: 'DELETE',
    });
  }

  setDefault(id: string): Promise<LabelTemplate> {
    return this.api.request<LabelTemplate>({
      path: `label-templates/${encodeURIComponent(id)}/default`,
      method: 'POST',
      json: {},
    });
  }
}
