import {
  defineAppConfig,
  type AppConfigFactory,
} from '@nocobase/app-server/config';

/**
 * R-008 S2a：反馈附件与单据附件共用的一份存储配置。
 *
 * 这些值不是密钥，可以进仓库；桶的凭据经部署环境的密钥注入到 drive.ts，不在这里。
 * 默认值就是设计稿配置表的值，部署时覆盖；业务代码只读这里，不写死盘名与前缀。
 */
export interface FeedbackFilesConfig {
  /** 上传写到哪个盘；盘名要在 drive.ts 的 disks 里登记过。 */
  readonly disk: string;
  /** 对象键前缀。 */
  readonly storagePrefix: string;
  readonly maxFileSize: number;
  readonly bodyHeadroom: number;
  readonly allowedTypes: Readonly<Record<string, readonly string[]>>;
  readonly orphanRetentionDays: number;
  readonly discardedRetentionDays: number;
  readonly orphanLimitPerUser: number;
  readonly uploadConcurrency: number;
  readonly cleanupBatchSize: number;
  readonly cleanupDryRun: boolean;
}

const feedbackFiles: AppConfigFactory<FeedbackFilesConfig> = defineAppConfig({
  defaults: {
    disk: 'local',
    storagePrefix: 'fqc-feedback',
    maxFileSize: 10 * 1024 * 1024,
    bodyHeadroom: 64 * 1024,
    allowedTypes: {
      'image/jpeg': ['jpg', 'jpeg'],
      'image/png': ['png'],
      'image/webp': ['webp'],
      'application/pdf': ['pdf'],
    },
    orphanRetentionDays: 7,
    discardedRetentionDays: 90,
    orphanLimitPerUser: 20,
    uploadConcurrency: 4,
    cleanupBatchSize: 500,
    cleanupDryRun: false,
  },
});

export default feedbackFiles;
