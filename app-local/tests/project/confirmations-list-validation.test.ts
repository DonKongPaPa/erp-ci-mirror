// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  InvalidConfirmationList,
  parseQuestionList,
} from '../../server/dev-tools/confirmations-validation.mjs';
import { FIXTURE_QUESTIONS } from '../fixtures/confirmations.js';

/**
 * 清单解析的夹具守门：端点、脚本与这里共用服务端同一处解析。
 * 这一份不读 HANDOFF/ 与本机状态文件，脱敏镜像里同样运行；真实清单文件那一半
 * （文件在不在、内容能不能整份读进来）留在 confirmations-list-valid.test.ts。
 *
 * 2026-11-29 的 12 小时事故：一条 explanation 的 asked 是空串，服务端整份清单判废，
 * 而文档轮只做 json.loads、confirmations.mjs 不校验形状，两处都放行到用户发现。
 */
describe('待确认清单解析：夹具走服务端同一份校验', () => {
  it('合法的夹具清单整份读进来，id 不重复', () => {
    const questions = parseQuestionList(JSON.stringify(FIXTURE_QUESTIONS));
    expect(questions.length).toBe(FIXTURE_QUESTIONS.length);
    expect(new Set(questions.map((question) => question.id)).size).toBe(
      questions.length,
    );
  });

  it('asked 为空串的 explanation 让整份清单判废，报错带服务端原话', () => {
    const first = FIXTURE_QUESTIONS[0];
    expect(first).toBeDefined();
    const broken = [
      {
        ...first!,
        explanations: [{ at: '2026-11-29T10:17:00+08:00', asked: '', text: '说明正文' }],
      },
      ...FIXTURE_QUESTIONS.slice(1),
    ];
    expect(() => parseQuestionList(JSON.stringify(broken))).toThrow(
      InvalidConfirmationList,
    );
    let message = '';
    try {
      parseQuestionList(JSON.stringify(broken));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('QA-01 的 explanations 格式不对');
  });
});
