import type {
  ScheduleDefinition,
  ScheduleExecutionContext,
  ScheduleTargetStartResult,
  ScheduleTargetType,
} from '@nocobase/app-plugin-scheduler/server';
import type { SchedulerService } from '@nocobase/app-plugin-scheduler/server/tokens';

/**
 * 调度插件服务的最小替身：记下 provider 声明的任务与登记的处理函数，
 * 测试从 `targets` 取声明后的入口触发，与真实调度器触发的是同一个函数。
 * `drain()` 由使用方按需替换，其余方法在这些 provider 的测试里用不到。
 */
export function fakeScheduler() {
  const definitions: ScheduleDefinition[] = [];
  const targets = new Map<string, ScheduleTargetType>();
  const service: SchedulerService = {
    async drain() {
      return;
    },
    registerTarget(target) {
      const type = target.type;
      targets.set(
        type,
        target as unknown as ScheduleTargetType,
      );
      return {
        type,
        async reportCompletion() {
          return;
        },
      };
    },
    defineSchedule(definition) {
      definitions.push(definition);
    },
  };
  return { service, definitions, targets };
}

/** 声明后的处理函数收到的触发上下文；这两个 id 只有插件内部的意义。 */
export const executionContext = (): ScheduleExecutionContext => ({
  scheduleId: 'schedule-test-id',
  occurrenceId: 'occurrence-test-id',
});

export type { ScheduleTargetStartResult };
