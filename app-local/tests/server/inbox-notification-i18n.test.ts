// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import {
  notificationServiceToken,
  type NotificationService,
} from '@nocobase/app-plugin-notification/server';
import type { Application } from '@nocobase/app-server/application';
import { expect, vi } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 收件箱文案的服务端来源：审批提交之后落进站内信的内容必须是「模板键 + 参数」，
 * 参数里带业务单号，不带裸审批单标识；渲染出来的中英文案由词条提供。
 * 通知服务是假实现，业务数据写在真 Postgres 上。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'inbox-i18n-test-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'InboxI18n-test-123!';
const TIMEOUT = 30_000;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

const write = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});

async function expectStatus(response: Response, status: number) {
  const text = await response.text();
  expect(response.status).toBe(status);
  return JSON.parse(text) as { data?: Record<string, unknown> };
}

async function makeUser(admin: TestSession) {
  const username = `i18n${marker()}`;
  const created = await expectStatus(
    await admin.fetch(
      '/users',
      write({
        name: `测试${marker()}`,
        username,
        email: `${username}@example.test`,
        password: PASSWORD,
        roleScopes: { app: ['staff'] },
      }),
    ),
    201,
  );
  return { id: String(created.data?.id ?? ''), username };
}

function fakeSender(app: Application) {
  const notifications = app.container.resolve(
    notificationServiceToken,
  ) as NotificationService;
  const sent: Array<Record<string, unknown>> = [];
  const spy = vi.spyOn(notifications, 'send').mockImplementation(async (input) => {
    sent.push(input as unknown as Record<string, unknown>);
    return {
      notificationId: randomUUID(),
      idempotencyKey: String(
        (input as { idempotencyKey?: string }).idempotencyKey ?? '',
      ),
      deduplicated: false,
      status: 'completed',
      deliveries: [],
    } as never;
  });
  return { sent, spy };
}

interface Envelope {
  readonly key: string;
  readonly params: Record<string, unknown>;
  readonly text: string;
}

function envelopeOf(value: string): Envelope {
  const prefix = 'i18n1:';
  expect(value.startsWith(prefix)).toBe(true);
  return JSON.parse(value.slice(prefix.length)) as Envelope;
}

test(
  '请款单提交审批：站内信存模板键与参数，中文案带单号、不露审批单标识',
  async ({ testApp, app, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const applicant = await makeUser(admin);
    const approver = await makeUser(admin);
    const session = await signIn(testApp, {
      username: applicant.username,
      password: PASSWORD,
    });
    const { sent, spy } = fakeSender(app);
    try {
      const docId = randomUUID();
      const docNo = `QK-20261130-${marker().slice(0, 4)}`;
      const now = new Date().toISOString();
      await connection.query
        .insertInto('financeRequestDocs')
        .values({
          id: docId,
          docType: 'payment_request',
          docNo,
          requestDate: '2026-11-30',
          amount: 100,
          reason: 'synthetic',
          handlerUserId: applicant.id,
          status: 'draft',
          createdById: applicant.id,
          createdAt: now,
          updatedAt: now,
        })
        .execute();

      const created = await expectStatus(
        await session.fetch(
          '/approvals',
          write({
            collectionName: 'financeRequestDocs',
            dataKey: docId,
            workflowKey: 'finance_request',
            data: { amount: 100, approvers: [approver.id] },
            submit: true,
          }),
        ),
        201,
      );
      const approvalId = String(created.data?.id ?? '');
      expect(approvalId).not.toBe('');

      const submission = sent.find(
        (entry) =>
          String(entry.idempotencyKey ?? '').startsWith('approval:submit:'),
      );
      expect(submission).toBeDefined();
      const inbox = (
        submission as { messages: Record<string, { title: string; body: string }> }
      ).messages.inbox;
      const title = envelopeOf(inbox.title);
      const body = envelopeOf(inbox.body);
      expect(title.key).toBe('approvalNotifications.submit.title');
      expect(body.key).toBe('approvalNotifications.submit.body');
      expect(title.params.workflowKey).toBe('finance_request');
      expect(title.params.docType).toBe('payment_request');
      expect(body.params.docNo).toBe(docNo);
      expect(title.text).toContain('请款申请待审批');
      expect(body.text).toContain('请款单');
      expect(body.text).toContain(docNo);
      expect(body.text).not.toContain('finance_request');
      expect(body.text).not.toContain(approvalId);
      expect(body.text).not.toMatch(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu,
      );
    } finally {
      spy.mockRestore();
    }
  },
  TIMEOUT,
);

test(
  '报销单与请款单同流程不同小类：docType 决定文案里的单据名',
  async ({ testApp, app, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const applicant = await makeUser(admin);
    const approver = await makeUser(admin);
    const session = await signIn(testApp, {
      username: applicant.username,
      password: PASSWORD,
    });
    const { sent, spy } = fakeSender(app);
    try {
      const docId = randomUUID();
      const docNo = `BX-20261130-${marker().slice(0, 4)}`;
      const now = new Date().toISOString();
      await connection.query
        .insertInto('financeRequestDocs')
        .values({
          id: docId,
          docType: 'expense_claim',
          docNo,
          requestDate: '2026-11-30',
          amount: 50,
          reason: 'synthetic',
          handlerUserId: applicant.id,
          status: 'draft',
          createdById: applicant.id,
          createdAt: now,
          updatedAt: now,
        })
        .execute();
      await expectStatus(
        await session.fetch(
          '/approvals',
          write({
            collectionName: 'financeRequestDocs',
            dataKey: docId,
            workflowKey: 'finance_request',
            data: { amount: 50, approvers: [approver.id] },
            submit: true,
          }),
        ),
        201,
      );
      const submission = sent.find((entry) =>
        String(entry.idempotencyKey ?? '').startsWith('approval:submit:'),
      );
      const inbox = (
        submission as { messages: Record<string, { title: string; body: string }> }
      ).messages.inbox;
      const title = envelopeOf(inbox.title);
      const body = envelopeOf(inbox.body);
      expect(title.params.docType).toBe('expense_claim');
      expect(title.text).toContain('报销申请待审批');
      expect(body.text).toContain('报销单');
      expect(body.text).toContain(docNo);
      expect(body.text).not.toContain('finance_request');
    } finally {
      spy.mockRestore();
    }
  },
  TIMEOUT,
);
