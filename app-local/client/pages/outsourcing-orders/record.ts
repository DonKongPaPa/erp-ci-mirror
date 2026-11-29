import { useRecord } from '#components/erp/record';

import type { OutsourcingOrder } from './client.js';

/** 盖在详情上的编辑子页开着时不取数，关掉时重新取一次。 */
export function useOutsourcing(id: string, enabled = true) {
  return useRecord<OutsourcingOrder>(
    `outsourcing-orders/${encodeURIComponent(id)}`,
    enabled,
  );
}
