import { defineCliPlugin } from '@nocobase/app-cli';

import CodesAlign from './align.js';

/**
 * `codes align`：冻结日导入之后对齐发号序列。
 *
 * 本应用的应用命令通常挂在 `app` 主题下，但设计把这条命令定成 `codes align`；
 * 与 `authz` 一样用 CLI 插件登记一个本地主题。包名只用于主题来源与冲突提示。
 */
const codesCli = defineCliPlugin({
  packageName: '@app-local/codes-cli',
  description: 'Align document-number sequences with numbers already in business tables.',
  commands: {
    align: CodesAlign,
  },
});

export default codesCli;
