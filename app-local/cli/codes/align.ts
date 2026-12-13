import { AppCommand } from '@nocobase/app-cli';
import { Flags } from '@oclif/core';

import type { CodeAlignResult } from './align-run.js';

/**
 * `pnpm nocobase codes align [--dry-run]`。
 *
 * 冻结日导入之后、开放新单之前跑一次：把 `code_sequences` 按业务表里现成的标准
 * 单号抬高，避免新系统领到迁入旧单已经占用的号。只读业务表；不加 `--dry-run`
 * 时只增不减地写 `code_sequences`。
 */
export default class CodesAlign extends AppCommand {
  static override summary =
    'Raise code sequences above standard document numbers already present in business tables.';
  static override description =
    'Scans every business table that receives system-issued numbers for standard shapes (PREFIX-yyyymmdd-NNNN or PREFIX-NNNN) and raises code_sequences.last_no to the largest serial per (prefix, period). Never lowers a sequence and never changes a business row. Use --dry-run after a legacy import to print the rows it would change.';
  static override examples = [
    '<%= config.bin %> <%= command.id %> --dry-run',
    '<%= config.bin %> <%= command.id %> --dry-run --json',
    '<%= config.bin %> <%= command.id %>',
  ];
  static override flags = {
    'dry-run': Flags.boolean({
      description: 'Print the (prefix, period, previous, next) rows without writing code_sequences.',
      default: false,
    }),
  };

  async run(): Promise<CodeAlignResult> {
    const { flags } = await this.parse(CodesAlign);
    const result = await this.withApp(async ({ app }) => {
      await app.start();
      // 命令树在 --help 时也会全部导入，重的东西留到真正执行时再加载。
      const { databaseManagerToken } = await import('@nocobase/db');
      const { alignCodeSequences } = await import('./align-run.js');
      return alignCodeSequences(
        app.container.resolve(databaseManagerToken).connection(),
        { dryRun: flags['dry-run'] },
      );
    });
    for (const row of result.adjustments) {
      this.log(`${row.prefix}\t${row.period}\t${row.previous}\t${row.next}`);
    }
    if (result.adjustments.length === 0) {
      this.log('No code sequence needs aligning.');
    }
    if (flags['dry-run'] || result.adjustments.length === 0) {
      this.setStatus('success-noop');
    }
    return result;
  }
}
