/** 报表中心筛选配置的 URL 形状；键一律先过服务端 schema 白名单。 */
import type { ReportFilterValue, ReportSchema } from './model.js';

export interface FilterConfig {
  readonly filters: Readonly<Record<string, ReportFilterValue>>;
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
}

/** URL 只恢复白名单内的键；值形状交给服务端再校验，页面不自己放宽。 */
export function readUrlConfig(params: URLSearchParams, schema: ReportSchema): FilterConfig | null {
  const raw = params.get('cfg');
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FilterConfig>;
    const allowedDimensions = new Set(schema.dimensions);
    const allowedMeasures = new Set(schema.measures);
    const filters = Object.fromEntries(
      Object.entries(parsed.filters ?? {}).filter(([key]) => allowedDimensions.has(key)),
    );
    return {
      filters,
      dimensions: (parsed.dimensions ?? []).filter((key) => allowedDimensions.has(key)),
      measures: (parsed.measures ?? []).filter((key) => allowedMeasures.has(key)),
    };
  } catch {
    return null;
  }
}
