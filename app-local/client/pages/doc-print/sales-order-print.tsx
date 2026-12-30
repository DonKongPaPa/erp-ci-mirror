import type { ReactElement } from 'react';

import { CustomerPrintView } from './customer-view.js';

/** R-132：给客户看的销售订单打印视图 /doc-print/sales-order/:salesOrderId。 */
export default function SalesOrderPrintViewPage(): ReactElement {
  return <CustomerPrintView kind='sales-order' />;
}
