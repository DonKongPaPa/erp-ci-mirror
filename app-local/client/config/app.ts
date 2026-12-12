import { defineAppConfig, type AppConfigFactory } from '@nocobase/app-client';

/** 单据时间显示用的固定时区：全站显示格式从这里读，不用浏览器本地时区。 */
export const APP_TIME_ZONE = 'Asia/Shanghai';

const app: AppConfigFactory<{ title: string }> = defineAppConfig(
  (_runtime) => ({
    title: 'NocoBase',
  }),
);
export default app;
