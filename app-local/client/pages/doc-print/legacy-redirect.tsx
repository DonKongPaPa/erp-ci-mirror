import type { ReactElement } from 'react';
import { Navigate, useParams } from 'react-router';

/**
 * R-076：旧的双前缀打印地址（`/main/main/doc-print/:docType/:docNo`）兼容跳转。
 * 路由里曾把部署的 base path 也写进 path，真实地址因此多一层 `/main`；现在主路由是
 * `/doc-print/:docType/:docNo`，直接输单层地址就能打开。这里把旧地址原样换到新地址，
 * docType 与 docNo 都是路径段，重新编码后拼回去。
 */
export default function DocPrintLegacyRedirect(): ReactElement {
  const { docType = '', docNo = '' } = useParams();
  return (
    <Navigate
      to={`/doc-print/${encodeURIComponent(docType)}/${encodeURIComponent(docNo)}`}
      replace
    />
  );
}
