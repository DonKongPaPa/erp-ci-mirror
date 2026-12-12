import { useLocale } from '@nocobase/i18n/client';

import enUS from '../../locales/en-US.js';
import zhCN from '../../locales/zh-CN.js';

/**
 * 两张报表页的筛选标签、列名与档位文字按当前语言取，词条本体仍只在 client/locales 两份里维护。
 * 用整组对象而不是逐个 t('...') 拼：列定义和 CSV 表头共用同一份文字，不会各自翻译歪。
 */
export function useReportCopy() {
  const { locale } = useLocale();
  const copy = locale === 'zh-CN' ? zhCN : enUS;
  return { batchQuery: copy.batchQuery, slowMoving: copy.slowMoving };
}
