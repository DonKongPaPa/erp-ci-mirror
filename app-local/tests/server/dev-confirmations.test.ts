// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { afterAll, describe, expect } from 'vitest';

import {
  FIXTURE_QUESTIONS,
  FIXTURE_QUESTION_TEXT,
} from '../fixtures/confirmations.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 验收第 2、4、7 条：非管理员 403 且响应没有题目文本；单选传清单外的值 400；
 * 提交后状态文件多一条，而临时仓库根的 `git status` 不变 —— 答复不弄脏工作区。
 * 临时目录当仓库根，通过环境变量指过去，不碰主检出的 `.local/`。
 */

const repo = mkdtempSync(path.join(tmpdir(), 'hs-r083-endpoint-'));
writeFileSync(path.join(repo, '.gitignore'), `.local/\n`);

const questionsDir = path.join(repo, 'HANDOFF', 'tasks');
execFileSync('mkdir', ['-p', questionsDir]);
writeFileSync(
  path.join(questionsDir, 'confirmations.json'),
  `${JSON.stringify(FIXTURE_QUESTIONS, null, 2)}\n`,
);

execFileSync('git', ['init', '-q', repo]);
execFileSync('git', ['-C', repo, 'add', '.']);
execFileSync('git', [
  '-C',
  repo,
  '-c',
  'user.name=test',
  '-c',
  'user.email=test@agents.invalid',
  'commit',
  '-qm',
  'init',
]);
process.env.CONFIRMATIONS_REPO_ROOT = repo;

afterAll(() => {
  delete process.env.CONFIRMATIONS_REPO_ROOT;
  rmSync(repo, { recursive: true, force: true });
});

const config = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'http://localhost' },
  body: JSON.stringify(body),
});

const stateFile = path.join(repo, '.local', 'confirmations', 'state.json');
const readState = () => JSON.parse(readFileSync(stateFile, 'utf8')) as {
  answers: readonly { id: string; answer: string }[];
};
const gitStatus = () =>
  execFileSync('git', ['-C', repo, 'status', '--porcelain'], {
    encoding: 'utf8',
  });

describe('待确认事项端点（开发环境，开关打开）', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    server: { env: { NODE_ENV: 'development' } },
    config: { ...config, devTools: { accountSwitcher: { enabled: true } } },
  });

  test('单选传清单外的值 400，填空超长也 400', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const invalid = await admin.fetch(
      '/dev/confirmations/QA-01/answers',
      json({ answer: '清单外的值' }),
    );
    expect(invalid.status).toBe(400);
    const body = (await invalid.json()) as {
      error?: { reason?: string };
    };
    expect(body.error?.reason).toBe('NOT_IN_OPTIONS');

    const tooLong = await admin.fetch(
      '/dev/confirmations/QA-02/answers',
      json({ answer: '好'.repeat(2001) }),
    );
    expect(tooLong.status).toBe(400);
  }, 60_000);

  test('提交后状态文件多一条，临时仓库根 git status 不变', async ({
    testApp,
  }) => {
    let before = 0;
    try {
      before = readState().answers.length;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const response = await admin.fetch(
      '/dev/confirmations/QA-01/answers',
      json({ answer: '对象存储', note: '改主意' }),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      data: {
        counts: { pending: number; answered: number };
        questions: readonly { id: string; group: string; latestAnswer: { answer: string } | null }[];
      };
    };
    expect(body.data.counts.answered).toBeGreaterThan(0);
    expect(
      body.data.questions.find((item) => item.id === 'QA-01')?.latestAnswer?.answer,
    ).toBe('对象存储');
    expect(readState().answers).toHaveLength(before + 1);
    expect(gitStatus()).toBe('');
  }, 60_000);

  test('单选给两项 400；多选给两项 200，附注随选项写进状态文件', async ({
    testApp,
  }) => {
    const questionsFile = path.join(repo, 'HANDOFF', 'tasks', 'confirmations.json');
    const original = readFileSync(questionsFile, 'utf8');
    const multiQuestion = {
      id: 'QA-05',
      topic: 'ALPHA',
      question: '夹具：哪几类人也保留提请购？',
      default: '都不保留。',
      options: ['部门主管也保留', '办公室人员也保留', '其他'],
      multi: true,
      source: FIXTURE_QUESTIONS[0]!.source,
    };
    try {
      writeFileSync(
        questionsFile,
        JSON.stringify([...JSON.parse(original) as unknown[], multiQuestion]),
      );
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      const bad = await admin.fetch(
        '/dev/confirmations/QA-01/answers',
        json({ answer: ['本地盘', '对象存储'] }),
      );
      expect(bad.status).toBe(400);

      const response = await admin.fetch(
        '/dev/confirmations/QA-05/answers',
        json({
          answer: ['部门主管也保留', '办公室人员也保留'],
          note: '另附一句',
        }),
      );
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        data: {
          questions: readonly {
            id: string;
            latestAnswer: { answer: unknown; note: string } | null;
          }[];
        };
      };
      expect(
        body.data.questions.find((item) => item.id === 'QA-05')?.latestAnswer,
      ).toMatchObject({
        answer: ['部门主管也保留', '办公室人员也保留'],
        note: '另附一句',
      });
      const stored = readState().answers.find((item) => item.id === 'QA-05') as
        | { answer: unknown; note: string }
        | undefined;
      expect(stored?.answer).toEqual(['部门主管也保留', '办公室人员也保留']);
      expect(stored?.note).toBe('另附一句');
    } finally {
      writeFileSync(questionsFile, original);
    }
  }, 60_000);

  test('补充说明请求只追加、快照透传说明、「等补充」随 answeredAt 变化', async ({
    testApp,
  }) => {
    const questionsFile = path.join(
      repo,
      'HANDOFF',
      'tasks',
      'confirmations.json',
    );
    const originalQuestions = readFileSync(questionsFile, 'utf8');
    const explanation = {
      at: '2026-11-28T04:00:00+08:00',
      asked: '为什么？',
      text: '第一段。\n\n第二段。\n- 要点',
    };
    try {
      writeFileSync(
        questionsFile,
        JSON.stringify(
          FIXTURE_QUESTIONS.map((item) =>
            item.id === 'QA-02' ? { ...item, explanations: [explanation] } : item,
          ),
        ),
      );
      const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
      const first = await admin.fetch(
        '/dev/confirmations/QA-02/clarifications',
        json({ note: '为什么？' }),
      );
      expect(first.status).toBe(201);
      const second = await admin.fetch(
        '/dev/confirmations/QA-02/clarifications',
        json({ note: '再问一次' }),
      );
      expect(second.status).toBe(201);
      const created = (await second.json()) as {
        data: {
          questions: readonly {
            id: string;
            group: string;
            clarifications: readonly {
              note: string;
              at: string;
              answeredAt: string | null;
            }[];
            explanations: readonly { at: string; asked: string; text: string }[];
          }[];
        };
      };
      const item = created.data.questions.find((entry) => entry.id === 'QA-02');
      expect(item?.group).toBe('awaiting');
      expect(item?.clarifications.map((entry) => entry.note)).toEqual([
        '为什么？',
        '再问一次',
      ]);
      expect(item?.clarifications.every((entry) => entry.answeredAt === null)).toBe(
        true,
      );
      expect(item?.explanations).toEqual([explanation]);
      expect(readState().clarifications ?? []).toHaveLength(2);

      // 过长的 note 400；不存在的 id 400。
      expect(
        (
          await admin.fetch(
            '/dev/confirmations/QA-02/clarifications',
            json({ note: '好'.repeat(2001) }),
          )
        ).status,
      ).toBe(400);
      const unknown = await admin.fetch(
        '/dev/confirmations/QA-99/clarifications',
        json({ note: '？' }),
      );
      expect(unknown.status).toBe(400);
      expect(
        ((await unknown.json()) as { error?: { reason?: string } }).error
          ?.reason,
      ).toBe('UNKNOWN_ID');

      // 主会话把请求标答后，回到 pending；历史仍全留。
      const state = JSON.parse(readFileSync(stateFile, 'utf8')) as {
        clarifications: { id: string; answeredAt?: string }[];
      };
      for (const entry of state.clarifications)
        if (entry.id === 'QA-02') entry.answeredAt = explanation.at;
      writeFileSync(stateFile, JSON.stringify(state));
      const after = (await (await admin.fetch('/dev/confirmations')).json()) as {
        data: {
          questions: readonly {
            id: string;
            group: string;
            clarifications: readonly { answeredAt: string | null }[];
          }[];
        };
      };
      const back = after.data.questions.find((entry) => entry.id === 'QA-02');
      expect(back?.group).toBe('pending');
      expect(back?.clarifications).toHaveLength(2);
      expect(back?.clarifications.every((entry) => entry.answeredAt !== null)).toBe(
        true,
      );
    } finally {
      writeFileSync(questionsFile, originalQuestions);
    }
  }, 60_000);

  test('站内链接可随答复提交，//evil、/../ 与 javascript: 仍被拒', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const internal = { title: '打开打样页', url: '/main/dev/design-samples/price-compare' };
    const accepted = await admin.fetch(
      '/dev/confirmations/QA-02/answers',
      json({ answer: '不能改原单', links: [internal] }),
    );
    expect(accepted.status).toBe(201);
    const body = (await accepted.json()) as {
      data: {
        questions: readonly {
          id: string;
          latestAnswer: { links?: readonly { title: string; url: string }[] } | null;
        }[];
      };
    };
    expect(
      body.data.questions.find((item) => item.id === 'QA-02')?.latestAnswer?.links,
    ).toEqual([internal]);
    for (const url of ['//evil.example.test', '/main/../evil', 'javascript:alert(1)']) {
      const rejected = await admin.fetch(
        '/dev/confirmations/QA-02/answers',
        json({ answer: '不能改原单', links: [{ title: '坏链接', url }] }),
      );
      expect(rejected.status).toBe(400);
    }
  }, 60_000);

  test('附图只写真图片到 .local，答复只记相对路径；非 http 链接与非图片魔数被拒', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const dataUrl = (bytes: Uint8Array): string =>
      `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;
    const uploaded = await admin.fetch(
      '/dev/confirmations/QA-01/attachments',
      json({ name: '比价样本.png', data: dataUrl(png) }),
    );
    expect(uploaded.status).toBe(201);
    const saved = ((await uploaded.json()) as {
      data: { file: string; name: string; size: number; at: string };
    }).data;
    expect(saved.file).toMatch(/^\.local\/confirmations\/attachments\/QA-01\//u);
    expect(existsSync(path.join(repo, saved.file))).toBe(true);
    expect(gitStatus()).toBe('');

    expect(
      (
        await admin.fetch(
          '/dev/confirmations/QA-01/attachments',
          json({
            name: '伪图.png',
            data: dataUrl(Uint8Array.from([0x4d, 0x5a, 0x90, 0x00])),
          }),
        )
      ).status,
    ).toBe(400);

    const storedName = saved.file.split('/').at(-1) ?? '';
    const content = await admin.fetch(
      `/dev/confirmations/QA-01/attachments/${encodeURIComponent(storedName)}/content`,
    );
    expect(content.status).toBe(200);
    expect(content.headers.get('content-type')).toBe('image/png');
    expect(content.headers.get('x-content-type-options')).toBe('nosniff');

    const answered = await admin.fetch(
      '/dev/confirmations/QA-01/answers',
      json({
        answer: '本地盘',
        note: '比价界面附图',
        attachments: [saved],
        links: [{ title: '比价界面', url: 'https://example.test/pricing' }],
      }),
    );
    expect(answered.status).toBe(201);
    const latest = (await answered.json()) as {
      data: {
        questions: readonly {
          id: string;
          latestAnswer: { attachments?: unknown[]; links?: unknown[] } | null;
        }[];
      };
    };
    expect(
      latest.data.questions.find((item) => item.id === 'QA-01')?.latestAnswer,
    ).toMatchObject({
      attachments: [saved],
      links: [{ title: '比价界面', url: 'https://example.test/pricing' }],
    });

    const badLink = await admin.fetch(
      '/dev/confirmations/QA-02/answers',
      json({
        answer: '不能改原单',
        links: [{ title: '坏链接', url: 'javascript:alert(1)' }],
      }),
    );
    expect(badLink.status).toBe(400);
    expect(
      ((await badLink.json()) as { error?: { reason?: string } }).error?.reason,
    ).toBe('INVALID_LINK');
  }, 60_000);

  test('超长链接 400；坏附件不拖垮整份清单；超长文件名读图 400', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const tooLong = await admin.fetch(
      '/dev/confirmations/QA-02/answers',
      json({
        answer: '不能改原单',
        links: [{ title: 'x'.repeat(10_000), url: `https://example.test/${'a'.repeat(10_000)}` }],
      }),
    );
    expect(tooLong.status).toBe(400);
    // zod 的 .max() 先拦（INVALID_INPUT），共用校验再兜一层（INVALID_LINK）。
    expect(
      ['INVALID_LINK', 'INVALID_INPUT'],
    ).toContain(
      ((await tooLong.json()) as { error?: { reason?: string } }).error?.reason,
    );

    const longName = await admin.fetch(
      `/dev/confirmations/QA-01/attachments/${'a'.repeat(5000)}.png/content`,
    );
    expect(longName.status).toBe(400);

    const questionsFile = path.join(
      repo,
      'HANDOFF',
      'tasks',
      'confirmations.json',
    );
    const original = readFileSync(questionsFile, 'utf8');
    try {
      const broken = (JSON.parse(original) as Record<string, unknown>[]).map(
        (item) =>
          item.id === 'QA-01'
            ? { ...item, attachments: [{ file: '../bad.png' }] }
            : item,
      );
      writeFileSync(questionsFile, JSON.stringify(broken));
      const listed = await admin.fetch('/dev/confirmations');
      expect(listed.status).toBe(200);
      const body = (await listed.json()) as {
        data: {
          questions: readonly {
            id: string;
            question: string;
            attachments?: readonly unknown[];
          }[];
        };
      };
      expect(body.data.questions.some((item) => item.id === 'QA-02')).toBe(true);
      const brokenItem = body.data.questions.find((item) => item.id === 'QA-01');
      expect(brokenItem?.question).toContain('文件放本地盘');
      expect(brokenItem?.attachments).toBeUndefined();
    } finally {
      writeFileSync(questionsFile, original);
    }
  }, 60_000);

  // 放在管理员用例之后：切换身份会签退当前会话，别让它影响上面的管理员请求。
  test('非管理员 403，响应体没有任何问题文本', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const listed = await admin.fetch('/dev-tools/accounts');
    expect(listed.status).toBe(200);
    const accounts = ((await listed.json()) as {
      data: readonly { id: string; username: string }[];
    }).data;
    const staff = accounts.find((account) => account.username === 'demo.staff');
    expect(staff).toBeDefined();

    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff!.id }),
    );
    expect(switched.status).toBe(200);
    const cookie = switched.headers
      .getSetCookie()
      .map((header) => header.split(';')[0])
      .join('; ');

    const response = await testApp.request('/dev/confirmations', {
      headers: { cookie },
    });
    expect(response.status).toBe(403);
    const text = await response.text();
    const body = JSON.parse(text) as {
      error?: { reason?: string };
      data?: unknown;
    };
    expect(body.error?.reason).toBe('DEV_TOOLS_ADMIN_ONLY');
    expect(body).not.toHaveProperty('data');
    expect(text).not.toContain(FIXTURE_QUESTION_TEXT);
    expect(text).not.toContain('本地盘');
    expect(text).not.toContain('对象存储');

    const denied = await testApp.request(
      '/dev/confirmations/QA-01/clarifications',
      { ...json({ note: '为什么？' }), headers: { ...json({}).headers, cookie } },
    );
    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain('为什么？');
  }, 60_000);
});

describe('待确认事项端点（开发工具关着）', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config,
  });

  test('非开发环境端点不存在', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    expect((await admin.fetch('/dev/confirmations')).status).toBe(404);
    expect(
      (
        await admin.fetch('/dev/confirmations/QA-01/answers', json({ answer: '本地盘' }))
      ).status,
    ).toBe(404);
    expect(
      (
        await admin.fetch(
          '/dev/confirmations/QA-01/clarifications',
          json({ note: '？' }),
        )
      ).status,
    ).toBe(404);
  }, 60_000);
});
