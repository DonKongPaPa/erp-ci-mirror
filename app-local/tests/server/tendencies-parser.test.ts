// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  buildSnapshot,
  buildTendencies,
  DIMENSION_IDS,
  featureScores,
  labelConfirmation,
  labelFeedback,
  parseChangeRecordSignals,
  parseDimensionMap,
  parseLedgerSignals,
  scoreFeature,
  signalsFromSources,
} from '../../server/dev-tools/tendencies.js';
import {
  FIXTURE_ANSWERS,
  FIXTURE_CHANGE_RECORDS,
  FIXTURE_DIMENSION_MAP,
  FIXTURE_FEEDBACKS,
  FIXTURE_LEDGER,
  FIXTURE_QUESTIONS,
  FIXTURE_REGISTRY,
  FOUR_ACCEPTED_SIGNALS,
} from '../fixtures/tendencies.js';

/**
 * 验收第 1、2、3、6 条的纯函数部分：四路信号打维度与方向、功能分三组夹具、
 * 十个维度计数与样本不足、纠正信号让结论变化。不读文件、不连库。
 */

describe('用户倾向画像 信号标签', () => {
  it('十个决策维度固定，不因数据增减而改变', () => {
    expect(DIMENSION_IDS).toHaveLength(10);
    expect(new Set(DIMENSION_IDS).size).toBe(10);
  });

  it('测试反馈：类型与文本定方向，关键词定维度', () => {
    expect(labelFeedback(FIXTURE_FEEDBACKS[0]!)).toMatchObject({
      id: 'FB-001',
      source: 'feedback',
      dimension: 'naming',
      direction: 'defect',
    });
    expect(labelFeedback(FIXTURE_FEEDBACKS[1]!)).toMatchObject({
      dimension: 'permission',
      direction: 'supplemented',
    });
    // 关键词没命中的信号照样保留，维度为空而不是被丢掉。
    expect(labelFeedback(FIXTURE_FEEDBACKS[4]!).dimension).toBeNull();
  });

  it('待确认事项：显式映射表定维度，默认/其他/填空定方向', () => {
    const map = parseDimensionMap(JSON.stringify(FIXTURE_DIMENSION_MAP));
    const byId = (id: string) => {
      const question = FIXTURE_QUESTIONS.find((item) => item.id === id)!;
      return labelConfirmation(question, FIXTURE_ANSWERS[id] ?? null, map);
    };
    expect(byId('PERM01')).toMatchObject({
      dimension: 'permission',
      direction: 'accepted',
    });
    expect(byId('SCOPE01')).toMatchObject({
      dimension: 'scope',
      direction: 'overturned',
    });
    expect(byId('RET01')).toMatchObject({
      dimension: 'retention',
      direction: 'supplemented',
    });
    expect(byId('NOMAP01')).toMatchObject({
      dimension: null,
      direction: 'supplemented',
    });
    expect(labelConfirmation(FIXTURE_QUESTIONS[0]!, null, map)).toBeNull();
  });

  it('多选答复按每项各出一条信号，不把数组当成奇怪字符串', () => {
    const map = parseDimensionMap(JSON.stringify(FIXTURE_DIMENSION_MAP));
    const question = { ...FIXTURE_QUESTIONS[0]!, multi: true };
    const answers: Record<string, string | readonly string[]> = {
      PERM01: ['不放宽（默认）', '放宽给部门主管'],
    };
    const signals = signalsFromSources({
      feedbacks: [],
      questions: [question],
      answers,
      ledger: '',
      changeRecords: [],
      dimensionMap: map,
    });
    expect(signals).toHaveLength(2);
    expect(signals.map((signal) => signal.direction)).toEqual([
      'accepted',
      'overturned',
    ]);
    expect(signals.every((signal) => signal.id === 'PERM01')).toBe(true);
    expect(() => buildSnapshot(signals, [])).not.toThrow();
  });

  it('反馈台账与设计变更记录：只认写明的类型与措辞，猜不出维度就单列', () => {
    const ledger = parseLedgerSignals(FIXTURE_LEDGER);
    expect(ledger).toHaveLength(3);
    expect(ledger[0]).toMatchObject({
      id: 'F-101',
      source: 'ledger',
      dimension: 'permission',
      direction: 'overturned',
    });
    expect(ledger[1]).toMatchObject({
      dimension: 'naming',
      direction: 'defect',
    });
    expect(ledger[2]).toMatchObject({ dimension: null, direction: 'silent' });

    const records = parseChangeRecordSignals(FIXTURE_CHANGE_RECORDS);
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({
      source: 'change-record',
      dimension: 'approval',
      direction: 'supplemented',
    });
    expect(records[1]).toMatchObject({
      dimension: 'plan-first',
      direction: 'overturned',
    });
    expect(records[2]).toMatchObject({
      dimension: null,
      direction: 'supplemented',
    });
  });

  it('四路合并：打不出维度的信号被计数，不被丢掉', () => {
    const result = buildTendencies(
      signalsFromSources({
        feedbacks: FIXTURE_FEEDBACKS,
        questions: FIXTURE_QUESTIONS,
        answers: FIXTURE_ANSWERS,
        ledger: FIXTURE_LEDGER,
        changeRecords: FIXTURE_CHANGE_RECORDS,
        dimensionMap: parseDimensionMap(JSON.stringify(FIXTURE_DIMENSION_MAP)),
      }),
    );
    expect(result.total).toBe(15);
    // FB-003 / FB-004 / FB-005、NOMAP01、F-103、R-030 共六条没有维度关键词。
    expect(result.unmapped).toBe(6);
    expect(
      result.dimensions.find((item) => item.id === 'permission'),
    ).toMatchObject({
      samples: 3,
      accepted: 1,
      overturned: 1,
      supplemented: 1,
      defect: 0,
    });
  });
});

describe('用户倾向画像 功能分', () => {
  it('有严重反馈：基础 100 减 20，再减一条一般反馈，加一条明确认可', () => {
    // items 上 FB-001 严重(-20)、FB-005 一般(-5)、FB-004 明确认可(+10)。
    expect(scoreFeature(FIXTURE_FEEDBACKS, 'items')).toBe(85);
  });

  it('有「不修」：减 2 并保留原因，不和一般反馈重复计', () => {
    // partners 上 FB-002 一般(-5)、FB-003 不修(-2)。
    expect(scoreFeature(FIXTURE_FEEDBACKS, 'partners')).toBe(93);
    expect(featureScores(FIXTURE_REGISTRY, FIXTURE_FEEDBACKS).shifts).toBe(100);
  });

  it('下限为 0，不出现负分', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({
      ...FIXTURE_FEEDBACKS[0]!,
      id: `FB-${String(index + 100).padStart(3, '0')}`,
      severe: true,
    }));
    expect(scoreFeature(many, 'items')).toBe(0);
  });
});

describe('用户倾向画像 维度倾向', () => {
  it('样本少于 5 条时结论写「样本不足」', () => {
    const result = buildTendencies(FOUR_ACCEPTED_SIGNALS);
    const naming = result.dimensions.find((item) => item.id === 'naming')!;
    expect(naming.samples).toBe(4);
    expect(naming.conclusion).toBe('样本不足');
    expect(result.dimensions).toHaveLength(10);
  });

  it('纠正信号计入推翻，下一次生成时计数与结论都变化', () => {
    const before = buildTendencies(FOUR_ACCEPTED_SIGNALS).dimensions.find(
      (item) => item.id === 'naming',
    )!;
    const after = buildTendencies(FOUR_ACCEPTED_SIGNALS, [
      {
        dimension: 'naming',
        note: '这条不对',
        at: '2026-11-28T12:00:00+08:00',
      },
    ]).dimensions.find((item) => item.id === 'naming')!;
    expect(after.samples).toBe(before.samples + 1);
    expect(after.overturned).toBe(before.overturned + 1);
    expect(after.conclusion).not.toBe(before.conclusion);
    expect(after.conclusion).not.toBe('样本不足');
    expect(after.evidence).toContain('纠正');
  });

  it('快照带生成时刻、十个维度与未打维度的计数', () => {
    const snapshot = buildSnapshot(
      signalsFromSources({
        feedbacks: FIXTURE_FEEDBACKS,
        questions: FIXTURE_QUESTIONS,
        answers: FIXTURE_ANSWERS,
        ledger: FIXTURE_LEDGER,
        changeRecords: FIXTURE_CHANGE_RECORDS,
        dimensionMap: parseDimensionMap(JSON.stringify(FIXTURE_DIMENSION_MAP)),
      }),
      [],
      '2026-11-28T00:00:00+08:00',
    );
    expect(snapshot.generatedAt).toBe('2026-11-28T00:00:00+08:00');
    expect(snapshot.dimensions).toHaveLength(10);
    expect(snapshot.signals.total).toBe(15);
    expect(snapshot.signals.unmapped).toBe(6);
  });
});
