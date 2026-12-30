import type { ReactElement } from 'react';

import { CustomerPrintView } from './customer-view.js';

/** R-132：给客户看的报价单打印视图 /doc-print/quotation/:quotationId。 */
export default function QuotationPrintViewPage(): ReactElement {
  return <CustomerPrintView kind='quotation' />;
}
