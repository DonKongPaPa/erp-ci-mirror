import type { ReactElement } from 'react';
import { useParams } from 'react-router';

import { PURCHASE } from '../../orders/kinds.js';
import { OrderDetailPage } from '../../orders/order-detail.js';

/** 一张采购订单（R-021） 的子页：表头、明细、合计、状态与这一刻能做的操作。 */
export default function PurchaseOrderDetailPage(): ReactElement {
  const purchaseOrderId = useParams().purchaseOrderId ?? '';
  return (
    <OrderDetailPage
      def={PURCHASE}
      // R-079：本片只给采购订单挂操作记录页签，销售订单等其余单据不挂。
      operationLog={{ docType: 'purchaseOrders', docId: purchaseOrderId }}
    />
  );
}
