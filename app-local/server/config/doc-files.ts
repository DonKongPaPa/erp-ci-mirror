import {
  defineAppConfig,
  type AppConfigFactory,
} from '@nocobase/app-server/config';

/**
 * R-008 追加：`doc_files` 未绑定文件的清理配置。
 *
 * 上传后没有挂到任何单据（`owner_id` 为空）的文件，超过保留天数由每日任务清掉。
 * 这些值不是密钥，可以进仓库；默认值即设计稿，部署时覆盖。
 */
export interface DocFilesCleanupConfig {
  /** 未绑定文件保留多少天；从上传时间算。 */
  readonly retentionDays: number;
  /** 每跑至多处理几条。 */
  readonly batchSize: number;
  /** 只出清单、不删行也不删对象。 */
  readonly dryRun: boolean;
}

const docFiles: AppConfigFactory<DocFilesCleanupConfig> = defineAppConfig({
  defaults: {
    retentionDays: 7,
    batchSize: 500,
    dryRun: false,
  },
});

export default docFiles;
