import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { Alert, AlertDescription } from '#components/ui/alert';

/**
 * 已下线页面的直达地址（当前是 R-014 的 `/partners`）用它明确回答「页面不存在」。
 * 不能靠框架的通配路由跳首页：那会让「旧地址 404」的测试与浏览器里的行为对不上。
 */
export default function NotFoundPage(): ReactElement {
  const { t } = useTranslation();
  return (
    <Alert role='status' className='max-w-xl'>
      <AlertDescription>{t('erp.errors.notFound')}</AlertDescription>
    </Alert>
  );
}
