import { defineSeed } from '@nocobase/db';

import { persistTargetReport } from './202612020003_seed_sales_target_completion_report.ts';

/**
 * RS-SAL-039：目标完成情况表定义的补种。
 *
 * `202612020003` 建在定义之前：已执行过它的环境只记录了「当时没有定义、什么都不插」，
 * 框架不会因为源文件所在分支后来补上定义而重跑。这里用新的种子名再执行同一条幂等插入，
 * 让已有环境也拿到 `sales_target_completion`；全新安装先跑 202612020003 插入，本种子回 skipped。
 */
export default defineSeed({
  name: '202612040002_seed_sales_target_completion_report_catchup',
  async run({ query }) {
    await persistTargetReport(query);
  },
});
