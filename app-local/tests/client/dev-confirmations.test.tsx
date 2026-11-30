import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import ConfirmationsPage from '../../client/extensions/dev-confirmations/index.js';
import type { ConfirmationSnapshot } from '../../client/extensions/dev-confirmations/model.js';
import {
  cardRenderCount,
  resetCardRenderCounts,
} from '../../client/extensions/dev-confirmations/perf.js';
import {
  appendAnswer,
  appendClarification,
  buildSnapshot,
  type ConfirmationQuestion,
  type ConfirmationState,
} from '../../server/dev-tools/confirmations.js';
import { FIXTURE_QUESTIONS, FIXTURE_STATE } from '../fixtures/confirmations.js';
import { createAuthenticatedClientRenderer } from '../helpers/authenticated-client.js';

/**
 * R-083 重做后的待确认事项页。页面连的是被拦截的 fetch，不碰真应用。
 *
 * 结构：页头进度图与三块计数、分组芯片、分段按钮、选项磁贴、收成一行的已答复行、完成态；
 * 行为：磁贴点选、「自己写」展开输入框、数字键选选项、Ctrl/⌘+Enter 提交、提交后跳到下一道、
 * 已答复行上「改」。夹具四条：两条待确认（单选 / 填空）、一条已答复、一条已处理。
 *
 * 提交后的快照与真端点一样由 `buildSnapshot` 算出：答过的进「已答复待处理」；
 * 已处理的条目再答一次仍在「已处理」里（已处理优先于已答复，答复删不掉处理状态）。
 */

const NOW = '2026-11-28T00:00:00+08:00';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// 一个文件只起一次测试应用：每条测试仍有自己的用户、会话与登录态，少占共享机器的负载。
const renderClient = createAuthenticatedClientRenderer();

interface Posted {
  readonly id: string;
  readonly body: {
    answer: string;
    note?: string;
    attachments?: readonly { file: string; name: string; size: number; at: string }[];
    links?: readonly { title: string; url: string }[];
  };
}

interface Uploaded {
  readonly id: string;
  readonly name: string;
}

async function renderConfirmations(
  initial: ConfirmationSnapshot = SNAPSHOT,
  questions: readonly ConfirmationQuestion[] = FIXTURE_QUESTIONS,
  baseState: ConfirmationState = FIXTURE_STATE,
  uploaded: Uploaded[] = [],
  uploadState: { fail: boolean } = { fail: false },
) {
  let state = baseState;
  let current = initial;
  const posted: Posted[] = [];
  await renderClient(<ConfirmationsPage />, {
    afterResponse: async (request, response) => {
      const pathname = new URL(request.url).pathname;
      if (request.method === 'GET' && pathname.endsWith('/dev/confirmations')) {
        return json(current);
      }
      const uploadMatch = /\/dev\/confirmations\/([^/]+)\/attachments$/u.exec(
        pathname,
      );
      if (request.method === 'POST' && uploadMatch) {
        if (uploadState.fail) return json({ error: { reason: 'BOOM' } }, 500);
        const body = (await request.clone().json()) as { name: string; data: string };
        const id = uploadMatch[1] ?? '';
        const base64 = body.data.split(',')[1] ?? '';
        uploaded.push({ id, name: body.name });
        return json(
          {
            file: `.local/confirmations/attachments/${id}/${body.name}`,
            name: body.name,
            size: atob(base64).length,
            at: NOW,
          },
          201,
        );
      }
      const match = /\/dev\/confirmations\/([^/]+)\/answers$/u.exec(pathname);
      if (request.method === 'POST' && match) {
        const body = (await request.clone().json()) as Posted['body'];
        const id = match[1] ?? '';
        posted.push({ id, body });
        state = appendAnswer(state, id, body.answer, body.note ?? '', NOW);
        current = snapshotOf(state, questions);
        return json(current, 201);
      }
      return response;
    },
  });
  return posted;
}

function snapshotOf(
  state: ConfirmationState = FIXTURE_STATE,
  questions: readonly ConfirmationQuestion[] = FIXTURE_QUESTIONS,
): ConfirmationSnapshot {
  return buildSnapshot(questions, state, NOW);
}

const SNAPSHOT = snapshotOf();

/** 多选题夹具（编号用 QA-xx）：两项可同时成立，「其他」在多选题里是另附一句。 */
const MULTI_QUESTIONS: readonly ConfirmationQuestion[] = [
  ...FIXTURE_QUESTIONS,
  {
    id: 'QA-05',
    topic: 'ALPHA',
    question: '夹具：哪几类人也保留提请购？',
    default: '都不保留。',
    options: ['部门主管也保留', '办公室人员也保留', '其他'],
    multi: true,
    source: FIXTURE_QUESTIONS[0]!.source,
  },
];
const MULTI_SNAPSHOT = snapshotOf(FIXTURE_STATE, MULTI_QUESTIONS);

/** 40 道待确认的夹具（编号用 QA-xx，不冒充真实需求编号）：用来量首屏挂载数与分页行为。 */
const MANY_QUESTIONS: readonly ConfirmationQuestion[] = Array.from(
  { length: 40 },
  (_, index) => ({
    id: `QA-${String(index + 10).padStart(2, '0')}`,
    topic: index % 2 === 0 ? 'ALPHA' : 'BETA',
    question: `夹具：第 ${index + 1} 道题`,
    default: '按默认',
    options: ['甲', '乙', '其他'],
    source: 'HANDOFF/tasks/waiting-on-user.md',
  }),
);
const MANY_EMPTY_STATE: ConfirmationState = { answers: [], processed: {} };
const MANY_SNAPSHOT = snapshotOf(MANY_EMPTY_STATE, MANY_QUESTIONS);

const checked = (scope: HTMLElement): number =>
  scope.querySelectorAll('[role=radio][aria-checked=true]').length;

function keyDown(target: Element, key: string, ctrl = false): void {
  fireEvent.keyDown(target, { key, ctrlKey: ctrl });
}

/** jsdom 没有 scrollIntoView；换成可断言的假函数，结束时按原样恢复。 */
function stubScrollIntoView(): {
  readonly calls: () => number;
  readonly restore: () => void;
} {
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'scrollIntoView',
  );
  const spy = vi.fn();
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: spy,
  });
  return {
    calls: () => spy.mock.calls.length,
    restore: () => {
      if (original)
        Object.defineProperty(Element.prototype, 'scrollIntoView', original);
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    },
  };
}

/** 填空题的「自己写」：先点磁贴，输入框才出现。 */
async function openOwn(form: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(form).getByText('Other (write your own)'));
  return await within(form).findByRole(
    'textbox',
    { name: 'Your answer' },
    { timeout: 15_000 },
  );
}

describe('待确认事项页：页头进度与计数', () => {
  it('进度条与「已答 / 共」、三块计数磁贴对得上夹具', async () => {
    await renderConfirmations();
    const bar = await screen.findByRole(
      'progressbar',
      { name: 'Answered 2 of 4' },
      { timeout: 15_000 },
    );
    // 夹具四条：已答复一条、已处理一条，都已答。
    expect(bar).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByText('Answered 2 of 4')).toBeInTheDocument();
    expect(screen.getByTestId('count-pending')).toHaveTextContent('2');
    expect(screen.getByTestId('count-answered')).toHaveTextContent('1');
    expect(screen.getByTestId('count-processed')).toHaveTextContent('1');
    expect(
      screen.getByText(
        'Unanswered items follow the default; an answer replaces it.',
      ),
    ).toBeInTheDocument();
  });

  it('页头写明两个快捷键', async () => {
    await renderConfirmations();
    await screen.findByRole(
      'progressbar',
      { name: 'Answered 2 of 4' },
      { timeout: 15_000 },
    );
    expect(screen.getByTestId('shortcut-pick')).toHaveTextContent('1–9');
    expect(screen.getByTestId('shortcut-submit')).toHaveTextContent('Enter');
  });
});

describe('待确认事项页：问题卡与选项磁贴', () => {
  it('单选渲染成磁贴：三个选项、一个「默认」小标、没有原生下拉', async () => {
    await renderConfirmations();
    const single = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    expect(within(single).getAllByRole('radio')).toHaveLength(3);
    expect(within(single).getByText('本地盘')).toBeInTheDocument();
    expect(within(single).getAllByText('Default')).toHaveLength(1);
    expect(
      within(single).getByText('Current default: 本地盘。'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(single).getByText('Source')).toBeInTheDocument();
    // 来源不再把整条路径铺在页面上。
    expect(
      within(single).queryByText('HANDOFF/tasks/waiting-on-user.md'),
    ).not.toBeInTheDocument();
  });

  it('磁贴里不画圆形单选点：单选原语只留读屏，选中看边框、底色和对勾', async () => {
    await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    const radios = within(card).getAllByRole('radio');
    for (const radio of radios) expect(radio).toHaveClass('sr-only');
    const tileOf = (index: number): HTMLElement | null =>
      radios[index]?.closest('label') ?? null;
    expect(tileOf(0)?.querySelector('.lucide-check')).toBeInTheDocument();
    fireEvent.click(within(card).getByText('对象存储'));
    await waitFor(() => {
      expect(tileOf(1)).toHaveClass('has-data-checked:border-primary');
    });
    expect(
      tileOf(1)?.querySelector('.lucide-check')?.getAttribute('class') ?? '',
    ).toContain('peer-aria-checked:opacity-100');
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');
    expect(
      within(tileOf(0) as HTMLElement).getByText('本地盘'),
    ).toBeInTheDocument();
  });

  it('「默认」小标认的是清单里的「（默认）」标记：标在第二块就落在第二块，文字里不再重复', async () => {
    // 真清单 51 道单选题都带这个标记；夹具没有，所以这里另造一份。
    const marked: ConfirmationSnapshot = {
      ...SNAPSHOT,
      questions: SNAPSHOT.questions.map((item) =>
        item.id === 'QA-01'
          ? {
              ...item,
              options: ['本地盘', '对象存储（默认）', '其他', '归档（默认）'],
            }
          : item,
      ),
    };
    await renderConfirmations(marked);
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    const tiles = within(card).getAllByRole('radio');
    expect(tiles).toHaveLength(4);
    expect(within(card).getByText('对象存储')).toBeInTheDocument();
    expect(
      within(card).queryByText('对象存储（默认）'),
    ).not.toBeInTheDocument();
    // 小标只有一枚，贴在带标记的第二块磁贴里。
    const badges = within(card).getAllByText('Default');
    expect(badges).toHaveLength(1);
    expect(badges[0]?.closest('label')).toBe(tiles[1]?.closest('label'));
    expect(tiles[0]?.closest('label')).not.toContainElement(badges[0] ?? null);
  });

  it('填空题也是两块磁贴：「按默认提交」（副标题是当前默认的第一句）与「自己写」，不出输入框', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const free = screen.getByTestId('pending-QA-02');
    expect(within(free).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(free).getByText('Submit the default')).toBeInTheDocument();
    expect(within(free).getByText('不能改原单。')).toBeInTheDocument();
    expect(
      within(free).getByText('Other (write your own)'),
    ).toBeInTheDocument();
    expect(
      within(free)
        .getAllByTestId('tile-key')
        .map((node) => node.textContent),
    ).toEqual(['1', '2']);
    fireEvent.click(within(free).getByText('Other (write your own)'));
    expect(
      await within(free).findByRole(
        'textbox',
        { name: 'Your answer' },
        { timeout: 15_000 },
      ),
    ).toBeInTheDocument();
  });

  it('填空题「按默认提交」不打字：提交的是当前默认全文，备注记「按默认」', async () => {
    const posted = await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const free = screen.getByTestId('pending-QA-02');
    fireEvent.click(within(free).getByText('Submit the default'));
    fireEvent.click(
      within(free).getByRole('button', { name: /submit and go to next/i }),
    );
    await waitFor(() => {
      expect(posted).toEqual([
        { id: 'QA-02', body: { answer: '不能改原单。', note: '按默认' } },
      ]);
    });
    expect(
      await screen.findByTestId('answered-QA-02', {}, { timeout: 15_000 }),
    ).toHaveTextContent('不能改原单。');
  });

  it('填空题按数字键 1、2 对应两块磁贴', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const free = screen.getByTestId('pending-QA-02');
    keyDown(free, '1');
    await waitFor(() => {
      expect(
        within(free).getByRole('button', { name: /submit and go to next/i }),
      ).toBeEnabled();
    });
    expect(within(free).queryByRole('textbox')).not.toBeInTheDocument();
    keyDown(free, '2');
    expect(
      await within(free).findByRole(
        'textbox',
        { name: 'Your answer' },
        { timeout: 15_000 },
      ),
    ).toBeInTheDocument();
  });

  it('点磁贴即选中；「自己写」是最后一块，选中才展开输入框，自写内容进备注', async () => {
    const posted = await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    expect(within(card).queryByRole('textbox')).not.toBeInTheDocument();
    const tiles = within(card).getAllByRole('radio');
    fireEvent.click(within(card).getByText('对象存储'));
    expect(checked(card)).toBe(1);
    expect(tiles[1]).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(within(card).getByText('Other (write your own)'));
    await waitFor(() => {
      expect(checked(card)).toBe(1);
      expect(tiles[2]).toHaveAttribute('aria-checked', 'true');
    });
    const own = within(card).getByRole('textbox', { name: 'Your answer' });
    fireEvent.change(own, { target: { value: '放分布式文件系统' } });
    fireEvent.click(
      within(card).getByRole('button', { name: /submit and go to next/i }),
    );
    // 存储格式不变：「其他」按固定的选项值提交，自写内容进备注。
    await waitFor(() => {
      expect(posted).toEqual([
        { id: 'QA-01', body: { answer: '其他', note: '放分布式文件系统' } },
      ]);
    });
    expect(
      await screen.findByTestId('answered-QA-01', {}, { timeout: 15_000 }),
    ).toHaveTextContent('放分布式文件系统');
  });

  it('「其他」不再同时显示成两个选中：数据里的「其他」与页面追加的合成一块', async () => {
    await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    // 夹具的选项自带「其他」：页面不再追加第二块同值的磁贴，所以只有三块。
    expect(within(card).getAllByText('Other (write your own)')).toHaveLength(1);
    expect(checked(card)).toBe(0);
    fireEvent.click(within(card).getByText('Other (write your own)'));
    expect(checked(card)).toBe(1);
  });

  it('提交后这张卡收成一行（编号、问题、已答内容、「改」），并跳到下一道未答的', async () => {
    const posted = await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(card).getByText('本地盘'));
    fireEvent.click(
      within(card).getByRole('button', { name: /submit and go to next/i }),
    );

    const row = await screen.findByTestId(
      'answered-QA-01',
      {},
      { timeout: 15_000 },
    );
    expect(row).toHaveTextContent('QA-01');
    expect(row).toHaveTextContent('文件放本地盘还是对象存储');
    expect(row).toHaveTextContent('本地盘');
    expect(
      within(row).getByRole('button', { name: 'Edit' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('pending-QA-01')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(posted).toEqual([
        { id: 'QA-01', body: { answer: '本地盘', note: '' } },
      ]);
    });

    // 焦点落到下一道未答的卡上，数字键从它开始生效。
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('pending-QA-02'));
    });
  });

  it('答完后没有下一道时按钮只写「提交」', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    // 只看 ALPHA 这一组：它是这一组里最后一道。
    fireEvent.click(screen.getByRole('button', { name: 'ALPHA 1' }));
    const alone = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    expect(
      within(alone).getByRole('button', { name: /^submit$/i }),
    ).toBeInTheDocument();
  });

  it('当前范围里都答完显示居中的完成态，并写明还剩多少按默认处理', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: 'ALPHA 1' }));
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(card).getByText('对象存储'));
    fireEvent.click(within(card).getByRole('button', { name: /^submit$/i }));
    const done = await screen.findByTestId('all-done', {}, { timeout: 15_000 });
    expect(done).toHaveTextContent('All answered');
    // QA-02 没答，仍按默认处理。
    expect(done).toHaveTextContent('Left to default: 1');
    expect(screen.queryByTestId('pending-QA-01')).not.toBeInTheDocument();
  });
});

describe('待确认事项页：多选、附注与单选切换', () => {
  it('多选题点两项都保持勾选；单选题点另一项会换掉前一项', async () => {
    const posted = await renderConfirmations(MULTI_SNAPSHOT, MULTI_QUESTIONS);
    const multi = await screen.findByTestId(
      'pending-QA-05',
      {},
      { timeout: 15_000 },
    );
    const checkedBoxes = (): HTMLElement[] =>
      within(multi)
        .getAllByRole('checkbox')
        .filter((box) => box.getAttribute('aria-checked') === 'true');
    expect(checkedBoxes()).toHaveLength(0);
    fireEvent.click(within(multi).getByText('部门主管也保留'));
    fireEvent.click(within(multi).getByText('办公室人员也保留'));
    await waitFor(() => expect(checkedBoxes()).toHaveLength(2), {
      timeout: 15_000,
    });
    // 再点一次第一项可以取消，另一项不受影响。
    fireEvent.click(within(multi).getByText('部门主管也保留'));
    await waitFor(() => expect(checkedBoxes()).toHaveLength(1), {
      timeout: 15_000,
    });

    const single = screen.getByTestId('pending-QA-01');
    const checkedRadios = (): HTMLElement[] =>
      within(single)
        .getAllByRole('radio')
        .filter((radio) => radio.getAttribute('aria-checked') === 'true');
    fireEvent.click(within(single).getByText('本地盘'));
    fireEvent.click(within(single).getByText('对象存储'));
    await waitFor(() => {
      expect(checkedRadios()).toHaveLength(1);
      expect(checkedRadios()[0]?.closest('label')).toHaveTextContent('对象存储');
    }, { timeout: 15_000 });
    expect(posted).toEqual([]);
  });

  it('选了选项后出现「补充一句」文本框，随多选答复一起提交', async () => {
    const posted = await renderConfirmations(MULTI_SNAPSHOT, MULTI_QUESTIONS);
    const multi = await screen.findByTestId(
      'pending-QA-05',
      {},
      { timeout: 15_000 },
    );
    expect(
      within(multi).queryByRole('textbox', { name: /add a note/i }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(multi).getByText('部门主管也保留'));
    const note = await within(multi).findByRole(
      'textbox',
      { name: /add a note/i },
      { timeout: 15_000 },
    );
    fireEvent.change(note, { target: { value: '办公室一类也可以' } });
    fireEvent.click(
      within(multi).getByRole('button', { name: /submit and go to next/i }),
    );
    await waitFor(() => {
      expect(posted).toEqual([
        {
          id: 'QA-05',
          body: { answer: ['部门主管也保留'], note: '办公室一类也可以' },
        },
      ]);
    }, { timeout: 15_000 });
    expect(
      await screen.findByTestId('answered-QA-05', {}, { timeout: 15_000 }),
    ).toHaveTextContent('办公室一类也可以');
  });

  it('单选题不必点「其他」也能附一句，附注随选项提交', async () => {
    const posted = await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(card).getByText('对象存储'));
    const note = await within(card).findByRole(
      'textbox',
      { name: /add a note/i },
      { timeout: 15_000 },
    );
    fireEvent.change(note, { target: { value: '先这样' } });
    fireEvent.click(
      within(card).getByRole('button', { name: /submit and go to next/i }),
    );
    await waitFor(() => {
      expect(posted).toEqual([
        { id: 'QA-01', body: { answer: '对象存储', note: '先这样' } },
      ]);
    }, { timeout: 15_000 });
  });
});

describe('待确认事项页：键盘', () => {
  it('数字键 1–9 选中对应磁贴，磁贴上显示它的数字', async () => {
    await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    const radios = () => within(card).getAllByRole('radio');
    expect(
      within(card)
        .getAllByTestId('tile-key')
        .map((node) => node.textContent),
    ).toEqual(['1', '2', '3']);
    keyDown(card, '2');
    await waitFor(() => {
      expect(radios()[1]).toHaveAttribute('aria-checked', 'true');
    });
    keyDown(card, '1');
    await waitFor(() => {
      expect(checked(card)).toBe(1);
      expect(radios()[0]).toHaveAttribute('aria-checked', 'true');
    });
  });

  it('输入框里按数字不算选选项', async () => {
    await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(card).getByText('Other (write your own)'));
    const own = await within(card).findByRole(
      'textbox',
      { name: 'Your answer' },
      { timeout: 15_000 },
    );
    // 在输入框里敲 1：选中的仍是「自己写」，第 1 块磁贴不被选上。
    fireEvent.keyDown(own, { key: '1' });
    await waitFor(() => {
      const radios = within(card).getAllByRole('radio');
      expect(radios[2]).toHaveAttribute('aria-checked', 'true');
    });
    expect(within(card).getAllByRole('radio')[0]).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(checked(card)).toBe(1);
  });

  it('Ctrl+Enter 提交当前这道没答的卡', async () => {
    const posted = await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    keyDown(card, '2');
    keyDown(card, 'Enter', true);
    await waitFor(() => {
      expect(posted).toEqual([
        { id: 'QA-01', body: { answer: '对象存储', note: '' } },
      ]);
    });
  });

  it('在「改」的卡里、光标停在输入框时，Ctrl+Enter 提交这张卡', async () => {
    const posted = await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: /^Answered/ }));
    const row = await screen.findByTestId(
      'processed-QA-04',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByTestId(
      'answer-form-QA-04',
      {},
      { timeout: 15_000 },
    );
    const own = await openOwn(form);
    fireEvent.change(own, { target: { value: '改成内审也能看' } });
    // 贴近真实事件：按键落在输入框上，再冒泡到页面。
    fireEvent.keyDown(own, { key: 'Enter', code: 'Enter', ctrlKey: true });
    await waitFor(() => {
      expect(posted).toEqual([
        { id: 'QA-04', body: { answer: '改成内审也能看', note: '' } },
      ]);
    });
  });

  it('⌘+Enter（metaKey）同样提交「改」的卡', async () => {
    const posted = await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: /^Answered/ }));
    const row = await screen.findByTestId(
      'answered-QA-03',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByTestId(
      'answer-form-QA-03',
      {},
      { timeout: 15_000 },
    );
    const radios = within(form).getAllByRole('radio');
    keyDown(radios[0] as Element, '1');
    await waitFor(() => {
      expect(within(form).getAllByRole('radio')[0]).toHaveAttribute(
        'aria-checked',
        'true',
      );
    });
    fireEvent.keyDown(radios[0] as Element, { key: 'Enter', metaKey: true });
    await waitFor(() => {
      expect(posted).toHaveLength(1);
      expect(posted[0]?.id).toBe('QA-03');
    });
  });

  it('「跳过」不清草稿，焦点移到下一道', async () => {
    await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    keyDown(card, '1');
    fireEvent.click(within(card).getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('pending-QA-02'));
    });
    expect(within(card).getAllByRole('radio')[0]).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });
});

describe('待确认事项页：分组芯片、分段按钮与已答复行', () => {
  it('提交最后一道后焦点落在完成态上，不掉回 body', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: 'ALPHA 1' }));
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(card).getByText('对象存储'));
    fireEvent.click(within(card).getByRole('button', { name: /^submit$/i }));
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('all-done'));
    });
  });

  it('在「改」的卡里提交后，焦点落到当前范围第一道没答的卡', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: /^All$/ }));
    const row = await screen.findByTestId(
      'processed-QA-04',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByTestId(
      'answer-form-QA-04',
      {},
      { timeout: 15_000 },
    );
    fireEvent.change(await openOwn(form), {
      target: { value: '改成内审也能看' },
    });
    fireEvent.click(within(form).getByRole('button', { name: /^submit$/i }));
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('pending-QA-01'));
    });
  });

  it('当前范围里没有下一道也没有完成态（「已答复」里改一条）时，焦点落在刚答完的那一行上', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: /^Answered/ }));
    const row = await screen.findByTestId(
      'processed-QA-04',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByTestId(
      'answer-form-QA-04',
      {},
      { timeout: 15_000 },
    );
    const own = await openOwn(form);
    fireEvent.change(own, { target: { value: '再答一次' } });
    fireEvent.click(within(form).getByRole('button', { name: /^submit$/i }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByTestId('processed-QA-04'),
      );
    });
    expect(screen.queryByTestId('all-done')).not.toBeInTheDocument();
  });

  it('分组芯片带计数、点哪个只看哪个；计数口径与页头「共 N」一致（含已处理）', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    // 夹具四条、已处理那条也算：全部 4，各分组 1。
    expect(screen.getByRole('button', { name: 'All 4' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    for (const chip of ['ALPHA 1', 'BETA 1', 'GAMMA 1', 'DELTA 1']) {
      expect(screen.getByRole('button', { name: chip })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: 'BETA 1' }));
    expect(
      await screen.findByTestId('pending-QA-02', {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('pending-QA-01')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'BETA 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'All 4' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('分组小节可折叠，标题带计数与「已答 / 总数」细进度条', async () => {
    await renderConfirmations();
    const section = await screen.findByTestId(
      'topic-section-ALPHA',
      {},
      { timeout: 15_000 },
    );
    expect(section).toHaveTextContent('ALPHA');
    // ALPHA 在夹具里只有一条待确认：已答 0 / 共 1。
    expect(within(section).getByTestId('topic-progress-ALPHA')).toHaveAttribute(
      'aria-valuenow',
      '0',
    );
    fireEvent.click(within(section).getByTestId('topic-toggle-ALPHA'));
    await waitFor(() => {
      expect(screen.queryByTestId('pending-QA-01')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('topic-toggle-ALPHA'));
    expect(
      await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
  });

  it('分段按钮切到「已答复」：已答复与已处理各成一行，没有待确认的卡', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: /^Answered/ }));
    expect(
      await screen.findByTestId('answered-QA-03', {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('processed-QA-04')).toBeInTheDocument();
    expect(screen.queryByTestId('pending-QA-01')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Answered/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('已处理条目点「改」重新答复：答复追加进去，条目仍在已处理里', async () => {
    const posted = await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: /^Answered/ }));
    const row = await screen.findByTestId(
      'processed-QA-04',
      {},
      { timeout: 15_000 },
    );
    expect(within(row).getByText('Landed')).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByTestId(
      'answer-form-QA-04',
      {},
      { timeout: 15_000 },
    );
    fireEvent.change(await openOwn(form), {
      target: { value: '改成内审也能看' },
    });
    fireEvent.click(within(form).getByRole('button', { name: /^submit$/i }));

    await waitFor(() => {
      expect(posted).toEqual([
        { id: 'QA-04', body: { answer: '改成内审也能看', note: '' } },
      ]);
    });
    expect(
      await screen.findByTestId('processed-QA-04', {}, { timeout: 15_000 }),
    ).toHaveTextContent('改成内审也能看');
  });
});

describe('待确认事项页：答过的一行', () => {
  it('收成真正的一行：问题与答复默认两行截断、点按展开，宽屏同一行', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: /^Answered/ }));
    const row = await screen.findByTestId(
      'processed-QA-04',
      {},
      { timeout: 15_000 },
    );
    const question = within(row).getByTestId('row-question');
    const answer = within(row).getByTestId('row-answer');
    expect(question.tagName).toBe('BUTTON');
    expect(answer.tagName).toBe('BUTTON');
    expect(question.querySelector('.line-clamp-2')).toBeInTheDocument();
    expect(answer.querySelector('.line-clamp-2')).toBeInTheDocument();
    expect(question).toHaveAttribute('aria-expanded', 'false');
    expect(answer).toHaveAttribute('aria-expanded', 'false');
    expect(question).toHaveTextContent('夹具：审查由谁看？');
    expect(answer).toHaveTextContent('管理员');
    expect(row).toHaveClass('sm:flex-row', 'sm:items-center');
    expect(
      within(row).getByRole('button', { name: 'Edit' }),
    ).toBeInTheDocument();
    // 细节全文默认不渲染，不靠悬停；点一下才出。
    expect(within(row).queryByText(/Answered at/u)).not.toBeInTheDocument();
  });

  it('点已答行展开全文、再点收起；键盘 Enter 同样能切换，不依赖悬停', async () => {
    const user = userEvent.setup();
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: /^Answered/ }));
    const row = await screen.findByTestId(
      'processed-QA-04',
      {},
      { timeout: 15_000 },
    );
    const answer = within(row).getByTestId('row-answer');
    fireEvent.click(answer);
    await waitFor(() =>
      expect(answer).toHaveAttribute('aria-expanded', 'true'),
    );
    expect(answer).toHaveTextContent(/Answered at/u);
    expect(answer).toHaveTextContent(/Went to/u);
    expect(answer.querySelector('.line-clamp-2')).not.toBeInTheDocument();

    // 键盘可达：焦点落在按钮上，Enter 收起。
    answer.focus();
    expect(document.activeElement).toBe(answer);
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(answer).toHaveAttribute('aria-expanded', 'false'),
    );
    expect(within(row).queryByText(/Answered at/u)).not.toBeInTheDocument();
    expect(answer.querySelector('.line-clamp-2')).toBeInTheDocument();
  });
});

describe('待确认事项页：性能（打字只重渲染当前卡、首屏只挂一页）', () => {
  it('在一张卡的输入框里打字，其它卡的渲染次数不增加', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const card = screen.getByTestId('pending-QA-01');
    const own = await openOwn(within(card).getByTestId('answer-form-QA-01'));
    resetCardRenderCounts();
    fireEvent.change(own, { target: { value: '甲' } });
    fireEvent.change(own, { target: { value: '甲乙' } });
    await waitFor(() => {
      expect(cardRenderCount('QA-01')).toBeGreaterThan(0);
    });
    // 页面级草稿会让每敲一个字整页重渲染；现在别的卡一次都不渲染。
    expect(cardRenderCount('QA-02')).toBe(0);
  });

  it('40 道待确认：首屏只挂一页（≤15 张卡），页头与芯片仍是全量数字', async () => {
    await renderConfirmations(MANY_SNAPSHOT, MANY_QUESTIONS, MANY_EMPTY_STATE);
    await screen.findByTestId('pending-QA-10', {}, { timeout: 15_000 });
    const mounted = document.querySelectorAll('[data-question-card]');
    expect(mounted.length).toBeGreaterThan(0);
    expect(mounted.length).toBeLessThanOrEqual(15);
    expect(screen.getByTestId('count-pending')).toHaveTextContent('40');
    expect(
      screen.getByRole('button', { name: 'ALPHA 20' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'BETA 20' })).toBeInTheDocument();
    // 没加载的页不挂载。
    expect(screen.queryByTestId('pending-QA-34')).not.toBeInTheDocument();
  });

  it('页尾「加载更多」是常规按钮：每点一次多挂一页，加载完按钮消失', async () => {
    await renderConfirmations(MANY_SNAPSHOT, MANY_QUESTIONS, MANY_EMPTY_STATE);
    await screen.findByTestId('pending-QA-10', {}, { timeout: 15_000 });
    const cards = () => document.querySelectorAll('[data-question-card]');
    expect(cards()).toHaveLength(12);
    const more = await screen.findByRole(
      'button',
      { name: /load more/i },
      { timeout: 15_000 },
    );
    expect(more).toHaveAttribute('type', 'button');
    fireEvent.click(more);
    await waitFor(() => expect(cards()).toHaveLength(24));
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => expect(cards()).toHaveLength(36));
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => expect(cards()).toHaveLength(40));
    expect(
      screen.queryByRole('button', { name: /load more/i }),
    ).not.toBeInTheDocument();
  });

  it('切分组芯片与状态分段按钮都回到第一页', async () => {
    await renderConfirmations(MANY_SNAPSHOT, MANY_QUESTIONS, MANY_EMPTY_STATE);
    await screen.findByTestId('pending-QA-10', {}, { timeout: 15_000 });
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: /load more/i },
        { timeout: 15_000 },
      ),
    );
    await waitFor(() =>
      expect(document.querySelectorAll('[data-question-card]')).toHaveLength(
        24,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'ALPHA 20' }));
    await waitFor(() =>
      expect(document.querySelectorAll('[data-question-card]')).toHaveLength(
        12,
      ),
    );
    expect(screen.getByTestId('pending-QA-10')).toBeInTheDocument();
    expect(screen.queryByTestId('pending-QA-11')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^All$/ }));
    await waitFor(() =>
      expect(document.querySelectorAll('[data-question-card]')).toHaveLength(
        12,
      ),
    );
  });

  it('提交后「下一道」在还没加载的页里：自动加载到那一页再聚焦', async () => {
    const posted = await renderConfirmations(
      MANY_SNAPSHOT,
      MANY_QUESTIONS,
      MANY_EMPTY_STATE,
    );
    await screen.findByTestId('pending-QA-10', {}, { timeout: 15_000 });
    expect(document.querySelectorAll('[data-question-card]')).toHaveLength(12);
    // 第一页最后一道是 QA-32；下一道 QA-34 在第二页，提交时要先加载。
    const card = screen.getByTestId('pending-QA-32');
    fireEvent.click(within(card).getByText('甲'));
    fireEvent.click(
      within(card).getByRole('button', { name: /submit and go to next/i }),
    );
    const next = await screen.findByTestId(
      'pending-QA-34',
      {},
      { timeout: 15_000 },
    );
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(posted).toEqual([{ id: 'QA-32', body: { answer: '甲', note: '' } }]);
  });
});

/**
 * R-083 补充说明：请求写进 state.json 的 clarifications，说明由主会话写进清单的 explanations。
 * 这一组用例把 POST /clarifications 也拦下来，用与真端点同样的 buildSnapshot 算出新快照。
 * 夹具用 QA-xx，不冒充真实需求编号。
 */
interface ClarifyPosted {
  readonly id: string;
  readonly body: { note?: string };
}

const EXPLANATION = {
  at: '2026-11-28T04:00:00+08:00',
  asked: '为什么？',
  text: '第一段。\n\n第二段。\n- 要点一\n- 要点二\n<b>不是标签</b>',
};
const EXPLAINED_QUESTIONS: readonly ConfirmationQuestion[] =
  FIXTURE_QUESTIONS.map((item) =>
    item.id === 'QA-02' ? { ...item, explanations: [EXPLANATION] } : item,
  );
const AWAITING_STATE: ConfirmationState = {
  ...FIXTURE_STATE,
  clarifications: [
    { id: 'QA-02', note: '为什么？', at: '2026-11-28T03:30:00+08:00' },
  ],
};
const ANSWERED_CLARIFICATION_STATE: ConfirmationState = {
  ...FIXTURE_STATE,
  clarifications: [
    {
      id: 'QA-02',
      note: '为什么？',
      at: '2026-11-28T03:30:00+08:00',
      answeredAt: EXPLANATION.at,
    },
  ],
};
const AWAITING_SNAPSHOT = snapshotOf(AWAITING_STATE, FIXTURE_QUESTIONS);
const EXPLAINED_SNAPSHOT = snapshotOf(
  ANSWERED_CLARIFICATION_STATE,
  EXPLAINED_QUESTIONS,
);

/** #531 之后的说明正文带 Markdown 记号：成对「**」成粗体、落单原样、「# 」标题行去记号显示。 */
const MARKDOWN_EXPLANATION = {
  at: '2026-11-28T06:00:00+08:00',
  asked: '配置怎么落？',
  text: '# QA-02 处置说明\n**一、结论**：按默认执行。\n\n- 先改 **清单** 再改状态\n- 星号 ** 落单不配对\n\n<u>还是标签</u>',
};
/** 老清单可能没有附带用户原话：asked 为空串时那一行不渲染。 */
const EMPTY_ASKED_EXPLANATION = {
  at: '2026-11-28T07:00:00+08:00',
  asked: '',
  text: '只有正文。',
};
const MARKDOWN_QUESTIONS: readonly ConfirmationQuestion[] =
  FIXTURE_QUESTIONS.map((item) =>
    item.id === 'QA-02'
      ? { ...item, explanations: [MARKDOWN_EXPLANATION] }
      : item,
  );
const EMPTY_ASKED_QUESTIONS: readonly ConfirmationQuestion[] =
  FIXTURE_QUESTIONS.map((item) =>
    item.id === 'QA-02'
      ? { ...item, explanations: [EMPTY_ASKED_EXPLANATION] }
      : item,
  );
const MARKDOWN_SNAPSHOT = snapshotOf(FIXTURE_STATE, MARKDOWN_QUESTIONS);
const EMPTY_ASKED_SNAPSHOT = snapshotOf(FIXTURE_STATE, EMPTY_ASKED_QUESTIONS);

async function renderClarifyScenario(
  initial: ConfirmationSnapshot,
  questions: readonly ConfirmationQuestion[],
  baseState: ConfirmationState,
) {
  let state = baseState;
  let current = initial;
  const answers: Posted[] = [];
  const clarifications: ClarifyPosted[] = [];
  await renderClient(<ConfirmationsPage />, {
    afterResponse: async (request, response) => {
      const pathname = new URL(request.url).pathname;
      if (request.method === 'GET' && pathname.endsWith('/dev/confirmations'))
        return json(current);
      const clarify = /\/dev\/confirmations\/([^/]+)\/clarifications$/u.exec(
        pathname,
      );
      if (request.method === 'POST' && clarify) {
        const body = (await request.clone().json()) as { note?: string };
        const id = clarify[1] ?? '';
        clarifications.push({ id, body });
        state = appendClarification(state, id, body.note ?? '', NOW);
        current = snapshotOf(state, questions);
        return json(current, 201);
      }
      const answer = /\/dev\/confirmations\/([^/]+)\/answers$/u.exec(pathname);
      if (request.method === 'POST' && answer) {
        const body = (await request.clone().json()) as {
          answer: string;
          note?: string;
        };
        const id = answer[1] ?? '';
        answers.push({ id, body });
        state = appendAnswer(state, id, body.answer, body.note ?? '', NOW);
        current = snapshotOf(state, questions);
        return json(current, 201);
      }
      return response;
    },
  });
  return { answers, clarifications };
}

async function openClarify(card: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(
    within(card).getByRole('button', { name: /ask for clarification/i }),
  );
  return await within(card).findByRole(
    'textbox',
    { name: /what do you want to know/i },
    { timeout: 15_000 },
  );
}

describe('待确认事项页：请求补充说明', () => {
  it('点「请补充说明」发送后，卡片进「等补充」且不显示提交通道', async () => {
    const { answers, clarifications } = await renderClarifyScenario(
      SNAPSHOT,
      FIXTURE_QUESTIONS,
      FIXTURE_STATE,
    );
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    const input = await openClarify(card);
    fireEvent.change(input, { target: { value: '上限是多少？' } });
    fireEvent.click(within(card).getByRole('button', { name: /^send$/i }));
    await waitFor(() => {
      expect(clarifications).toEqual([
        { id: 'QA-01', body: { note: '上限是多少？' } },
      ]);
    });
    const awaiting = await screen.findByTestId(
      'awaiting-QA-01',
      {},
      { timeout: 15_000 },
    );
    expect(awaiting).toHaveTextContent('Asked for clarification');
    expect(awaiting).toHaveTextContent('上限是多少？');
    expect(awaiting).toHaveTextContent(
      'The main session will write the explanation here',
    );
    expect(within(awaiting).queryByRole('radio')).not.toBeInTheDocument();
    expect(
      within(awaiting).queryByRole('button', { name: /submit/i }),
    ).not.toBeInTheDocument();
    expect(answers).toEqual([]);
  });

  it('补充说明输入框里数字键不触发选项，Ctrl+Enter 发送请求但不提交答复', async () => {
    const { answers, clarifications } = await renderClarifyScenario(
      SNAPSHOT,
      FIXTURE_QUESTIONS,
      FIXTURE_STATE,
    );
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    const input = await openClarify(card);
    fireEvent.change(input, { target: { value: '请说清上限' } });
    fireEvent.keyDown(input, { key: '2' });
    await waitFor(() => expect(checked(card)).toBe(0));
    expect(within(card).getAllByRole('radio')[1]).toHaveAttribute(
      'aria-checked',
      'false',
    );
    fireEvent.keyDown(input, {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: true,
    });
    await waitFor(() => expect(clarifications).toHaveLength(1));
    expect(clarifications[0]?.body.note).toBe('请说清上限');
    expect(answers).toEqual([]);
    expect(
      await screen.findByTestId('awaiting-QA-01', {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
  });

  it('有了说明后回到待确认、排最前、带标记并显示分段与列表正文（不渲染 HTML）', async () => {
    await renderClarifyScenario(
      EXPLAINED_SNAPSHOT,
      EXPLAINED_QUESTIONS,
      ANSWERED_CLARIFICATION_STATE,
    );
    const shown = await screen.findByTestId(
      'pending-QA-02',
      {},
      { timeout: 15_000 },
    );
    expect(shown).toHaveTextContent('Explained');
    expect(shown).toHaveTextContent(EXPLANATION.at);
    expect(within(shown).getByText('第一段。')).toBeInTheDocument();
    expect(within(shown).getByText('第二段。')).toBeInTheDocument();
    const items = within(shown).getAllByRole('listitem');
    expect(items.map((node) => node.textContent)).toEqual(['要点一', '要点二']);
    expect(shown.textContent).toContain('<b>不是标签</b>');
    expect(within(shown).queryByText('不是标签')).not.toBeInTheDocument();
    const firstCard = document.querySelector('[data-question-card]');
    expect(firstCard).toHaveAttribute('data-question-card', 'QA-02');
  });

  it('说明显示用户原话与 Markdown 记号：成对星号成粗体、落单星号与「#」不露出、HTML 仍当文字', async () => {
    await renderClarifyScenario(
      MARKDOWN_SNAPSHOT,
      MARKDOWN_QUESTIONS,
      FIXTURE_STATE,
    );
    const card = await screen.findByTestId(
      'pending-QA-02',
      {},
      { timeout: 15_000 },
    );
    // 用户问的原话单独一行，在时刻那行上面。
    expect(within(card).getByText('Asked: 配置怎么落？')).toBeInTheDocument();
    // 成对的「**」渲染成 <strong>，段落文本里不再有「**」字面。
    const strong = within(card).getByText('一、结论');
    expect(strong.tagName).toBe('STRONG');
    const paragraph = within(card).getByText('：按默认执行。');
    expect(paragraph.textContent).toBe('一、结论：按默认执行。');
    expect(paragraph.textContent).not.toContain('**');
    // 列表项同样处理；落单的「**」原样保留、不在粗体里。
    expect(within(card).getByText('清单').tagName).toBe('STRONG');
    const lone = within(card).getByText('星号 ** 落单不配对');
    expect(lone.closest('strong')).toBeNull();
    // 「# 」开头的行按普通段落去「#」显示，整张卡不露「#」。
    const heading = within(card).getByText('QA-02 处置说明');
    expect(heading.tagName).toBe('P');
    expect(card.textContent).not.toContain('#');
    // HTML 标签仍然当文字，不经解释。
    expect(card.textContent).toContain('<u>还是标签</u>');
    expect(within(card).queryByText('还是标签')).not.toBeInTheDocument();
  });

  it('说明没附带用户原话（asked 为空串）时不渲染那一行', async () => {
    await renderClarifyScenario(
      EMPTY_ASKED_SNAPSHOT,
      EMPTY_ASKED_QUESTIONS,
      FIXTURE_STATE,
    );
    const card = await screen.findByTestId(
      'pending-QA-02',
      {},
      { timeout: 15_000 },
    );
    // 先等说明真的渲染出来：没有这一步，下面的否定断言恒绿。
    expect(within(card).getByText('只有正文。')).toBeInTheDocument();
    expect(
      within(card).getByText('Explained at 2026-11-28T07:00:00+08:00'),
    ).toBeInTheDocument();
    expect(within(card).queryByText(/^Asked:/)).not.toBeInTheDocument();
  });

  it('再要一次说明时历史按时间全留，新的在上', async () => {
    const { clarifications } = await renderClarifyScenario(
      EXPLAINED_SNAPSHOT,
      EXPLAINED_QUESTIONS,
      ANSWERED_CLARIFICATION_STATE,
    );
    const card = await screen.findByTestId(
      'pending-QA-02',
      {},
      { timeout: 15_000 },
    );
    const input = await openClarify(card);
    fireEvent.change(input, { target: { value: '再问一次' } });
    fireEvent.click(within(card).getByRole('button', { name: /^send$/i }));
    await waitFor(() => expect(clarifications).toHaveLength(1));
    const awaiting = await screen.findByTestId(
      'awaiting-QA-02',
      {},
      { timeout: 15_000 },
    );
    expect(awaiting).toHaveTextContent('再问一次');
    expect(awaiting).toHaveTextContent('为什么？');
    const text = awaiting.textContent ?? '';
    expect(text.indexOf('再问一次')).toBeLessThan(text.indexOf('为什么？'));
  });

  it('页头加「等补充」计数、分段按钮加一项；芯片把等补充算进未关闭问题', async () => {
    await renderClarifyScenario(
      AWAITING_SNAPSHOT,
      FIXTURE_QUESTIONS,
      AWAITING_STATE,
    );
    await screen.findByTestId('awaiting-QA-02', {}, { timeout: 15_000 });
    expect(screen.getByTestId('count-awaiting')).toHaveTextContent('1');
    expect(screen.getByTestId('count-pending')).toHaveTextContent('1');
    expect(screen.getByTestId('count-answered')).toHaveTextContent('1');
    expect(screen.getByTestId('count-processed')).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: 'BETA 1' })).toBeInTheDocument();
    // 锚定完整名称：新磁贴的可访问名也含「Awaiting clarification」，不能靠子串命中。
    const segmented = screen.getByRole('button', {
      name: /^awaiting clarification$/i,
    });
    expect(segmented).toBeInTheDocument();
    fireEvent.click(segmented);
    expect(
      await screen.findByTestId('awaiting-QA-02', {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('pending-QA-01')).not.toBeInTheDocument();
  });
});

describe('待确认事项页：统计磁贴可点', () => {
  it('点「已答复待处理」磁贴切到已答复筛选：磁贴与分段按钮同显选中态，列表滚入视野', async () => {
    const scroll = stubScrollIntoView();
    try {
      await renderConfirmations();
      const tile = await screen.findByTestId(
        'count-answered',
        {},
        { timeout: 15_000 },
      );
      // 旧代码的磁贴是 div，既不是按钮也没有筛选动作。
      expect(tile.tagName).toBe('BUTTON');
      expect(tile).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(tile);
      expect(
        await screen.findByTestId('answered-QA-03', {}, { timeout: 15_000 }),
      ).toBeInTheDocument();
      expect(screen.queryByTestId('pending-QA-01')).not.toBeInTheDocument();
      expect(tile).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: /^Answered/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(scroll.calls()).toBeGreaterThan(0);
    } finally {
      scroll.restore();
    }
  });

  it('键盘可到达并触发磁贴；「已处理」磁贴按主会话裁决切到「全部」筛选', async () => {
    const user = userEvent.setup();
    await renderConfirmations();
    const tile = await screen.findByTestId(
      'count-processed',
      {},
      { timeout: 15_000 },
    );
    tile.focus();
    expect(document.activeElement).toBe(tile);
    await user.keyboard('{Enter}');
    expect(
      await screen.findByTestId('processed-QA-04', {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
    expect(tile).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^All$/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('四块磁贴各带一个来自 action-icons 映射的图标，彼此不同', async () => {
    await renderConfirmations();
    await screen.findByTestId('count-pending', {}, { timeout: 15_000 });
    const icons = [
      'count-pending',
      'count-awaiting',
      'count-answered',
      'count-processed',
    ].map(
      (id) =>
        screen.getByTestId(id).querySelector('svg')?.getAttribute('class') ??
        '',
    );
    expect(icons.every((icon) => icon.length > 0)).toBe(true);
    expect(new Set(icons).size).toBe(4);
  });
});

describe('待确认事项页：分组完成态的下一步', () => {
  it('答完当前分组最后一道后，完成态点名分组并给出「去下一个分组 / 回到顶部」', async () => {
    await renderConfirmations();
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: 'ALPHA 1' }));
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(card).getByText('对象存储'));
    fireEvent.click(within(card).getByRole('button', { name: /^submit$/i }));
    const done = await screen.findByTestId('all-done', {}, { timeout: 15_000 });
    // 旧代码只给一句「都答完了」，焦点丢回卡片；新代码点名分组并给下一步。
    expect(done).toHaveTextContent('ALPHA group is done');
    const next = within(done).getByRole('button', {
      name: /next group with pending: BETA/i,
    });
    const top = within(done).getByRole('button', { name: /back to top/i });
    expect(next).toHaveAttribute('type', 'button');
    expect(top).toHaveAttribute('type', 'button');
    await waitFor(() => expect(document.activeElement).toBe(done));
    fireEvent.click(next);
    expect(
      await screen.findByTestId('pending-QA-02', {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'BETA 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByTestId('all-done')).not.toBeInTheDocument();
  });

  it('没有下一个还有未答的分组时只给「回到顶部」，点了回到全部分组', async () => {
    const questions = FIXTURE_QUESTIONS.filter((item) => item.id !== 'QA-02');
    await renderConfirmations(snapshotOf(FIXTURE_STATE, questions), questions);
    await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByRole('button', { name: 'ALPHA 1' }));
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(within(card).getByText('对象存储'));
    fireEvent.click(within(card).getByRole('button', { name: /^submit$/i }));
    const done = await screen.findByTestId('all-done', {}, { timeout: 15_000 });
    expect(done).toHaveTextContent('ALPHA group is done');
    expect(
      within(done).queryByRole('button', { name: /next group/i }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(done).getByRole('button', { name: /back to top/i }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'All 3' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );
  });
});

describe('待确认事项页：卡片动作按钮的图标', () => {
  it('跳过、请补充说明、提交并看下一条各带一个不同的映射表图标', async () => {
    await renderConfirmations();
    const card = await screen.findByTestId(
      'pending-QA-01',
      {},
      { timeout: 15_000 },
    );
    const icons = [
      /^skip$/i,
      /ask for clarification/i,
      /submit and go to next/i,
    ].map((name) => {
      const button = within(card).getByRole('button', { name });
      const svg = button.querySelector('svg');
      expect(svg).toBeInTheDocument();
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      return svg?.getAttribute('class') ?? '';
    });
    expect(new Set(icons).size).toBe(3);
  });
});

describe('待确认事项页：卡片头部的手机排版', () => {
  /**
   * 用户 2026-11-30 反馈：375 宽的手机上卡片头部挤成一行多列，题目被压成一条窄带竖排。
   * 期望的窄屏（<768）布局：第一行是题号 + 徽标 + 来源（放不下就换行），题目独占整行。
   * JSDOM 量不了真实宽度，这里守的是结构与响应式类名：题目与「题号 + 徽标 + 来源」
   * 不在同一个横向容器里、头部容器默认纵向、md 起才横向；真实宽度由主会话用
   * Playwright 脚本在真浏览器里量（脚本随交付附在 /tmp/ui-confirm-mobile-fix-20261130/）。
   */

  it('带「已补充说明」徽标的待确认卡：题号、徽标、来源一行（可换行），题目独占整行', async () => {
    await renderClarifyScenario(
      EXPLAINED_SNAPSHOT,
      EXPLAINED_QUESTIONS,
      ANSWERED_CLARIFICATION_STATE,
    );
    const card = await screen.findByTestId(
      'pending-QA-02',
      {},
      { timeout: 15_000 },
    );
    const title = within(card).getByText('夹具：已过账的单据录错后怎么办？');
    const idBadge = within(card).getByText('QA-02');
    const source = within(card).getByText('Source');
    // 头部容器窄屏纵向堆叠，md 起恢复横向（桌面不变）。
    const header = title.parentElement;
    expect(header).toHaveClass('flex-col');
    expect(header).toHaveClass('md:flex-row');
    // 题号、徽标、来源收进一行（可换行），题目不在其中。
    const metaRow = idBadge.parentElement;
    expect(metaRow).not.toBe(header);
    expect(metaRow).toHaveClass('flex-wrap');
    expect(metaRow).toContainElement(idBadge);
    expect(metaRow).toContainElement(source);
    expect(metaRow).not.toContainElement(title);
    // 桌面合同：题目仍是弹性主体，来源仍排在行尾。
    expect(title).toHaveClass('md:flex-1');
    expect(source).toHaveClass('md:order-last');
  });

  it('等补充的卡同样堆叠：题号与来源一行，题目独占整行', async () => {
    await renderConfirmations(
      AWAITING_SNAPSHOT,
      FIXTURE_QUESTIONS,
      AWAITING_STATE,
    );
    const card = await screen.findByTestId(
      'awaiting-QA-02',
      {},
      { timeout: 15_000 },
    );
    const title = within(card).getByText('夹具：已过账的单据录错后怎么办？');
    const idBadge = within(card).getByText('QA-02');
    const source = within(card).getByText('Source');
    expect(title.parentElement).toHaveClass('flex-col');
    expect(title.parentElement).toHaveClass('md:flex-row');
    const metaRow = idBadge.parentElement;
    expect(metaRow).not.toBe(title.parentElement);
    expect(metaRow).toContainElement(idBadge);
    expect(metaRow).toContainElement(source);
    expect(metaRow).not.toContainElement(title);
    expect(source).toHaveClass('md:order-last');
  });
});

describe('待确认事项页：附图与链接', () => {
  /** 手机「粘贴图片」给的是 clipboardData 里的 File：这里用 jsdom 的 File 复现同一条路径。 */
  function pastedFile(): File {
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return new File([bytes], '比价样本.png', { type: 'image/png' });
  }

  it('粘贴图片先出缩略图，提交时把服务端返回的附件路径写进答复', async () => {
    const uploaded: Uploaded[] = [];
    const posted = await renderConfirmations(undefined, undefined, undefined, uploaded);
    const card = await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const zone = within(card).getByTestId('attachments-QA-01');
    fireEvent.paste(zone, { clipboardData: { files: [pastedFile()] } });
    const thumb = await within(zone).findByRole(
      'img',
      { name: 'Attached image: 比价样本.png' },
      { timeout: 15_000 },
    );
    expect(thumb.getAttribute('src') ?? '').toContain('data:image/png;base64');
    await waitFor(() => expect(uploaded).toHaveLength(1), { timeout: 15_000 });
    expect(uploaded[0]).toEqual({ id: 'QA-01', name: '比价样本.png' });

    await userEvent.click(within(card).getByText('本地盘'));
    await userEvent.click(within(card).getByRole('button', { name: /submit/i }));
    await waitFor(() => expect(posted).toHaveLength(1), { timeout: 15_000 });
    expect(posted[0]?.body).toMatchObject({
      answer: '本地盘',
      note: '',
      attachments: [
        {
          file: '.local/confirmations/attachments/QA-01/比价样本.png',
          name: '比价样本.png',
          size: 8,
          at: NOW,
        },
      ],
    });
  });

  it('填标题与地址后出现可点链接，提交时随答复带上', async () => {
    const posted = await renderConfirmations();
    const card = await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    await userEvent.click(within(card).getByRole('button', { name: 'Add link' }));
    await userEvent.type(
      await within(card).findByRole('textbox', { name: 'Link title' }, { timeout: 15_000 }),
      '比价界面',
    );
    await userEvent.type(
      within(card).getByRole('textbox', { name: 'Link URL' }),
      'https://example.test/pricing',
    );
    await userEvent.click(within(card).getByRole('button', { name: 'Save link' }));
    const link = await within(card).findByRole(
      'link',
      { name: '比价界面' },
      { timeout: 15_000 },
    );
    expect(link).toHaveAttribute('href', 'https://example.test/pricing');
    expect(link).toHaveAttribute('target', '_blank');

    await userEvent.click(within(card).getByText('本地盘'));
    await userEvent.click(within(card).getByRole('button', { name: /submit/i }));
    await waitFor(() => expect(posted).toHaveLength(1), { timeout: 15_000 });
    expect(posted[0]?.body.links).toEqual([
      { title: '比价界面', url: 'https://example.test/pricing' },
    ]);
  });

  it('题目参考图显示张数与链接数，点开灯箱能看大图并缩放', async () => {
    const reference = {
      file: '.local/confirmations/attachments/QA-01/reference.png',
      name: '参考图.png',
    };
    const withReferences: ConfirmationSnapshot = {
      ...SNAPSHOT,
      questions: SNAPSHOT.questions.map((item) =>
        item.id === 'QA-01'
          ? {
              ...item,
              attachments: [reference],
              links: [{ title: '比价界面', url: 'https://example.test/pricing' }],
            }
          : item,
      ),
    };
    await renderConfirmations(withReferences);
    const card = await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    expect(within(card).getByTestId('reference-summary-QA-01')).toHaveTextContent(
      'Reference images: 1',
    );
    expect(within(card).getByTestId('reference-summary-QA-01')).toHaveTextContent(
      'Links: 1',
    );
    await userEvent.click(
      within(card).getByRole('img', { name: 'Reference image: 参考图.png' }),
    );
    const lightbox = await screen.findByTestId('image-lightbox', {}, { timeout: 15_000 });
    const large = within(lightbox).getByRole('img', {
      name: 'Reference image: 参考图.png',
    });
    expect(large.getAttribute('src') ?? '').toContain(
      '/api/dev/confirmations/QA-01/attachments/reference.png/content',
    );
    expect(large.getAttribute('style') ?? '').toContain('scale(1)');
    await userEvent.click(
      within(lightbox).getByRole('button', { name: 'Zoom in' }),
    );
    await waitFor(
      () =>
        expect(
          within(lightbox).getByRole('img', { name: 'Reference image: 参考图.png' })
            .getAttribute('style') ?? '',
        ).toContain('scale(1.25)'),
      { timeout: 15_000 },
    );
    await userEvent.click(
      within(lightbox).getByRole('button', { name: 'Close image' }),
    );
    await waitFor(
      () => expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument(),
      { timeout: 15_000 },
    );
  });
});

describe('待确认事项页：附图失败的可见提示与重试', () => {
  function imageFile(name: string, type: string, bytes: number): File {
    return new File([new Uint8Array(bytes)], name, { type });
  }

  it('不支持的类型留在列表里并说明原因，不静默丢弃', async () => {
    await renderConfirmations();
    const card = await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const zone = within(card).getByTestId('attachments-QA-01');
    fireEvent.paste(zone, {
      clipboardData: { files: [imageFile('样本.gif', 'image/gif', 8)] },
    });
    expect(
      await within(zone).findByText(/Unsupported image type/u, {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
    expect(within(zone).getByText('样本.gif')).toBeInTheDocument();
  });

  it('超过 5 MiB 留在列表里并说明原因', async () => {
    await renderConfirmations();
    const card = await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const zone = within(card).getByTestId('attachments-QA-01');
    fireEvent.paste(zone, {
      clipboardData: {
        files: [imageFile('大图.png', 'image/png', 5 * 1024 * 1024 + 1)],
      },
    });
    expect(
      await within(zone).findByText(/too large/u, {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
    expect(within(zone).getByText('大图.png')).toBeInTheDocument();
  });

  it('上传失败留在列表里，可重试成功，也可移除', async () => {
    const uploaded: Uploaded[] = [];
    const uploadState = { fail: true };
    await renderConfirmations(undefined, undefined, undefined, uploaded, uploadState);
    const card = await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const zone = within(card).getByTestId('attachments-QA-01');
    fireEvent.paste(zone, {
      clipboardData: { files: [imageFile('样本.png', 'image/png', 8)] },
    });
    expect(
      await within(zone).findByText(/Upload failed/u, {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
    uploadState.fail = false;
    await userEvent.click(within(zone).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(uploaded).toHaveLength(1), { timeout: 15_000 });
    await waitFor(
      () => expect(within(zone).queryByText(/Upload failed/u)).not.toBeInTheDocument(),
      { timeout: 15_000 },
    );
    await userEvent.click(
      within(zone).getByRole('button', { name: /Remove attachment/u }),
    );
    await waitFor(
      () => expect(within(zone).queryByText('样本.png')).not.toBeInTheDocument(),
      { timeout: 15_000 },
    );
  });
});

describe('待确认事项页：站内链接走应用内跳转', () => {
  it('题目参考里的 /main/ 地址渲染成站内 Link，不新开窗口；外链照旧', async () => {
    const internalUrl = '/main/dev/design-samples/price-compare';
    const withInternal: ConfirmationSnapshot = {
      ...SNAPSHOT,
      questions: SNAPSHOT.questions.map((item) =>
        item.id === 'QA-01'
          ? {
              ...item,
              links: [
                { title: '打开打样页', url: internalUrl },
                { title: '设计稿', url: 'https://example.test/spec' },
              ],
            }
          : item,
      ),
    };
    await renderConfirmations(withInternal);
    const card = await screen.findByTestId('pending-QA-01', {}, { timeout: 15_000 });
    const inside = within(card).getByRole('link', { name: '打开打样页' });
    expect(inside).toHaveAttribute('href', internalUrl);
    expect(inside).not.toHaveAttribute('target');
    const outside = within(card).getByRole('link', { name: '设计稿' });
    expect(outside).toHaveAttribute('href', 'https://example.test/spec');
    expect(outside).toHaveAttribute('target', '_blank');
  });
});
