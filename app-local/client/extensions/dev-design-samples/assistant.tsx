import { useTranslation } from '@nocobase/i18n/client';
import {
  useChatUIContextSource,
  type ChatUIContextSource,
  type PageUIItem,
} from '@nocobase/app-plugin-agents/client/chat';
import {
  HistoryIcon,
  Maximize2Icon,
  Minimize2Icon,
  PlusIcon,
  SendIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from 'react';
import { useSearchParams } from 'react-router';

import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';

import {
  readPanelState,
  writePanelState,
  type ChatPanelState,
} from './chat-panel.js';
import {
  DEMO_QUESTIONS,
  demoAnswer,
  pageUIItem,
  type DemoQuestionId,
} from './ai-demo.js';
import { formatDecimal, type SampleQuery } from './model.js';
import { WIDE_QUERY, useMediaQuery } from './viewport.js';

/**
 * R-101 第二版的 AI 查询演示（以采购订单列表为例）。
 *
 * 入口与面板照 NocoCRM 2026-11-30 的实现（`client/components/crm/assistant-dock.tsx`、
 * `client/components/crm/agent-chat/panel.tsx`）：桌面底部一条「问任何事…」，聚焦展开、发送打开面板；
 * 手机上没有底部条，用列表工具条上的「问 AI」图标进全屏面板。面板的状态沿用框架
 * `@nocobase/app-plugin-agents` 的 `ChatPanelState` 形状（open / docked | expanded / chat | history，
 * 存 sessionStorage），位置按三个断点：≥1280 停靠并把页面收窄、768–1279 浮在页面右侧、<768 全屏。
 *
 * 演示面板里的问答、条件草案全部内置：不发任何网络请求、不调真实模型。真接面板时把这一层换成
 * 框架的 `ChatProvider` + 对话界面（框架包里不带界面块，要移植 NocoCRM 的 `agent-chat/panel.tsx`
 * 或另写），页面只保留 `useChatUIContextSource` 的注册与「应用为筛选」的落点。
 */

export type ChatPanelMode = 'docked' | 'expanded';
export type ChatPanelView = 'chat' | 'history';

interface ChatMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly questionId?: DemoQuestionId;
  readonly draft?: Partial<SampleQuery>;
  readonly note?: string;
  readonly applied?: boolean;
  readonly rejected?: boolean;
}

interface HistoryEntry {
  readonly id: string;
  readonly question: string;
  readonly conversationId: string;
}

export interface AssistantHandle {
  open: () => void;
}

export interface AssistantProps {
  readonly query: SampleQuery;
  readonly total: number;
  readonly narrow: boolean;
  /** 把条件草案渲染成与列表同一套 chip 文案（由页面提供，保证两处一致）。 */
  readonly describePatch: (patch: Partial<SampleQuery>) => readonly string[];
  readonly onApply: (patch: Partial<SampleQuery>) => void;
  readonly onStateChange?: (state: ChatPanelState) => void;
  readonly ref?: Ref<AssistantHandle>;
}

function UserBubble({ children }: { readonly children: string }): ReactElement {
  return (
    <div className='ml-8 rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground'>
      {children}
    </div>
  );
}

export function Assistant({
  query,
  total,
  narrow,
  describePatch,
  onApply,
  onStateChange,
  ref,
}: AssistantProps): ReactElement {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE_QUERY);
  const [state, setState] = useState<ChatPanelState>(() => readPanelState());
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const [history, setHistory] = useState<readonly HistoryEntry[]>([]);
  const [focused, setFocused] = useState(false);
  const [draftText, setDraftText] = useState('');
  const sequenceRef = useRef(0);
  const openRef = useRef(state.open);
  openRef.current = state.open;

  const update = useCallback((change: Partial<ChatPanelState>) => {
    setState((previous) => {
      const next = { ...previous, ...change };
      writePanelState(next);
      return next;
    });
  }, []);

  useEffect(() => {
    onStateChange?.(state);
  }, [onStateChange, state]);

  const questionText = useCallback(
    (id: DemoQuestionId): string =>
      t(`devTools.designSamples.ai.questions.${id}`),
    [t],
  );

  const ask = useCallback(
    (id: DemoQuestionId): void => {
      const question = DEMO_QUESTIONS.find((item) => item.id === id);
      if (!question) return;
      const answer = demoAnswer(query, question);
      const top = answer.topOrders
        .map((row) => `${row.orderNo}（¥ ${formatDecimal(row.amount, 2)}）`)
        .join('，');
      const text =
        answer.count > 0
          ? `${t('devTools.designSamples.ai.answerCount', {
              count: answer.count,
              sum: answer.sum,
            })} ${t('devTools.designSamples.ai.answerTop', { orders: top })}`
          : t('devTools.designSamples.ai.answerNone');
      sequenceRef.current += 1;
      const conversationId = `demo-${sequenceRef.current}`;
      setMessages((previous) => [
        ...previous,
        {
          id: `user-${sequenceRef.current}`,
          role: 'user',
          text: questionText(id),
        },
        {
          id: `assistant-${sequenceRef.current}`,
          role: 'assistant',
          text,
          questionId: id,
          draft: question.patch,
        },
      ]);
      setHistory((previous) => [
        { id: conversationId, question: questionText(id), conversationId },
        ...previous,
      ]);
      update({ open: true, view: 'chat', conversationId });
    },
    [query, questionText, t, update],
  );

  const sendFreeText = useCallback((): void => {
    const text = draftText.trim();
    if (!text) return;
    sequenceRef.current += 1;
    setMessages((previous) => [
      ...previous,
      { id: `user-${sequenceRef.current}`, role: 'user', text },
      {
        id: `assistant-${sequenceRef.current}`,
        role: 'assistant',
        text: t('devTools.designSamples.ai.unknown'),
      },
    ]);
    setDraftText('');
    setFocused(false);
    update({ open: true, view: 'chat' });
  }, [draftText, t, update]);

  const describe = useCallback(
    (patch: Partial<SampleQuery>): readonly string[] => describePatch(patch),
    [describePatch],
  );

  const applyDraft = useCallback(
    (message: ChatMessage): void => {
      if (!message.draft) return;
      onApply(message.draft);
      setMessages((previous) =>
        previous.map((item) =>
          item.id === message.id ? { ...item, applied: true } : item,
        ),
      );
    },
    [onApply],
  );

  const rejectDraft = useCallback((message: ChatMessage): void => {
    setMessages((previous) =>
      previous.map((item) =>
        item.id === message.id
          ? { ...item, rejected: true, note: 'rejected' }
          : item,
      ),
    );
  }, []);

  const toggle = useCallback(() => {
    update({ open: !openRef.current });
    setFocused(false);
  }, [update]);

  useImperativeHandle(
    ref,
    () => ({
      open: () => {
        update({ open: true, view: 'chat' });
        setFocused(false);
      },
    }),
    [update],
  );

  // ⌘J / Ctrl+J：与框架面板同一个快捷键；组字、Shift、Alt 时不触发。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.shiftKey || event.altKey) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        toggle();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [toggle]);

  // Esc 关最上层：Dialog 自己处理，aside 面板由这里收。
  useEffect(() => {
    if (!state.open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        update({ open: false });
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [state.open, update]);

  // `?chat=<id|new|history>&chatMode=expanded`：框架面板的直达链接；应用后把这两个参数摘掉。
  const [params, setParams] = useSearchParams();
  const linkAppliedRef = useRef(false);
  useEffect(() => {
    if (linkAppliedRef.current) return;
    linkAppliedRef.current = true;
    const target = params.get('chat');
    if (!target) return;
    update({
      open: true,
      view: target === 'history' ? 'history' : 'chat',
      conversationId: target === 'new' || target === 'history' ? null : target,
      mode: params.get('chatMode') === 'expanded' ? 'expanded' : 'docked',
    });
    const next = new URLSearchParams(params);
    next.delete('chat');
    next.delete('chatMode');
    setParams(next, { replace: true });
  }, [params, setParams, update]);

  // 页面上下文：形状与框架 `ChatUIContextSource` 相同；不是授权来源，服务端仍按用户鉴权。
  const uiSource = useMemo<ChatUIContextSource>(
    () => ({
      kind: 'design-sample-list',
      id: query.view === 'orders' ? 'purchase-orders' : 'stock-on-hand',
      label: t(
        query.view === 'orders'
          ? 'devTools.designSamples.ai.contextOrders'
          : 'devTools.designSamples.ai.contextStock',
      ),
      getSnapshot: () => pageUIItem(query, total) as unknown as PageUIItem,
    }),
    [query, t, total],
  );
  useChatUIContextSource(uiSource);

  const close = (): void => update({ open: false });
  const expanded = focused || draftText.length > 0;
  const fullScreen = narrow || state.mode === 'expanded';
  const docked = wide && !fullScreen;

  const questionButtons = (
    <div
      data-testid='ai-suggestions'
      className='flex flex-col items-stretch gap-1'
    >
      {DEMO_QUESTIONS.map((question) => (
        <Button
          key={question.id}
          type='button'
          variant='outline'
          size='sm'
          className='h-auto justify-start whitespace-normal py-1.5 text-left text-xs'
          onClick={() => ask(question.id)}
        >
          {questionText(question.id)}
        </Button>
      ))}
    </div>
  );

  const chatBody =
    messages.length === 0 ? (
      <div className='flex flex-col gap-3'>
        <p className='text-sm text-muted-foreground'>
          {t('devTools.designSamples.ai.empty')}
        </p>
        {questionButtons}
      </div>
    ) : (
      <div className='flex flex-col gap-3'>
        {messages.map((message) =>
          message.role === 'user' ? (
            <UserBubble key={message.id}>{message.text}</UserBubble>
          ) : (
            <div key={message.id} className='flex flex-col gap-2 text-sm'>
              <p className='whitespace-pre-wrap'>{message.text}</p>
              {message.draft && !message.rejected ? (
                <div
                  data-testid='ai-draft'
                  className='flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2.5'
                >
                  <p className='text-xs font-medium text-muted-foreground'>
                    {t('devTools.designSamples.ai.conditionDraft')}
                  </p>
                  <div className='flex flex-wrap gap-1'>
                    {describe(message.draft).map((label) => (
                      <span
                        key={label}
                        className='rounded-full border border-border bg-background px-2 py-0.5 text-xs'
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                  <div className='flex flex-wrap gap-2'>
                    <Button
                      type='button'
                      size='sm'
                      data-testid='ai-apply'
                      onClick={() => applyDraft(message)}
                    >
                      {t('devTools.designSamples.ai.apply')}
                    </Button>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      data-testid='ai-reject'
                      onClick={() => rejectDraft(message)}
                    >
                      {t('devTools.designSamples.ai.reject')}
                    </Button>
                  </div>
                </div>
              ) : null}
              {message.applied ? (
                <p
                  data-testid='ai-applied'
                  className='text-xs text-muted-foreground'
                >
                  {t('devTools.designSamples.ai.applied')}
                </p>
              ) : null}
              {message.rejected ? (
                <p className='text-xs text-muted-foreground'>
                  {t('devTools.designSamples.ai.rejected')}
                </p>
              ) : null}
            </div>
          ),
        )}
      </div>
    );

  const historyBody =
    history.length === 0 ? (
      <p className='text-sm text-muted-foreground'>
        {t('devTools.designSamples.ai.historyEmpty')}
      </p>
    ) : (
      <div className='flex flex-col gap-1'>
        {history.map((entry) => (
          <Button
            key={entry.id}
            type='button'
            variant='ghost'
            className='h-auto justify-start whitespace-normal py-2 text-left text-sm'
            onClick={() => update({ view: 'chat' })}
          >
            {entry.question}
          </Button>
        ))}
        <p className='pt-2 text-xs text-muted-foreground'>
          {t('devTools.designSamples.ai.historyNote')}
        </p>
      </div>
    );

  const header = (modal: boolean): ReactElement => (
    <header className='flex shrink-0 items-center gap-1 border-b border-border px-3 py-2'>
      <Button
        type='button'
        variant='ghost'
        size='icon-sm'
        aria-label={
          state.view === 'history'
            ? t('devTools.designSamples.ai.chatView')
            : t('devTools.designSamples.ai.historyView')
        }
        aria-pressed={state.view === 'history'}
        data-testid='ai-history-toggle'
        onClick={() =>
          update({ view: state.view === 'history' ? 'chat' : 'history' })
        }
      >
        <HistoryIcon aria-hidden='true' className='size-4' />
      </Button>
      <SparklesIcon
        aria-hidden='true'
        className='ml-1 size-4 shrink-0 text-primary'
      />
      <div className='mx-1.5 min-w-0 flex-1'>
        {modal ? (
          <DialogTitle className='truncate text-sm font-medium'>
            {t('devTools.designSamples.ai.panelTitle')}
          </DialogTitle>
        ) : (
          <p className='truncate text-sm font-medium'>
            {t('devTools.designSamples.ai.panelTitle')}
          </p>
        )}
        <p className='truncate text-xs text-muted-foreground'>
          {t('devTools.designSamples.ai.demoBadge')}
        </p>
      </div>
      <Button
        type='button'
        variant='ghost'
        size='icon-sm'
        aria-label={
          state.mode === 'expanded'
            ? t('devTools.designSamples.ai.dock')
            : t('devTools.designSamples.ai.expand')
        }
        data-testid='ai-mode-toggle'
        onClick={() =>
          update({
            mode: state.mode === 'expanded' ? 'docked' : 'expanded',
          })
        }
      >
        {state.mode === 'expanded' ? (
          <Minimize2Icon aria-hidden='true' className='size-4' />
        ) : (
          <Maximize2Icon aria-hidden='true' className='size-4' />
        )}
      </Button>
      <Button
        type='button'
        variant='ghost'
        size='icon-sm'
        aria-label={t('devTools.designSamples.ai.newConversation')}
        onClick={() => setMessages([])}
      >
        <PlusIcon aria-hidden='true' className='size-4' />
      </Button>
      <Button
        type='button'
        variant='ghost'
        size='icon-sm'
        aria-label={t('devTools.designSamples.ai.close')}
        data-testid='ai-close'
        onClick={close}
      >
        <XIcon aria-hidden='true' className='size-4' />
      </Button>
    </header>
  );

  const body = (
    <>
      <div
        data-testid='ai-panel-body'
        className='min-h-0 flex-1 overflow-y-auto p-3'
      >
        {state.view === 'history' ? historyBody : chatBody}
      </div>
      {state.view === 'chat' ? (
        <form
          className='flex shrink-0 items-center gap-2 border-t border-border p-3'
          onSubmit={(event) => {
            event.preventDefault();
            sendFreeText();
          }}
        >
          <Input
            value={draftText}
            onChange={(event) => setDraftText(event.currentTarget.value)}
            placeholder={t('devTools.designSamples.ai.composerPlaceholder')}
            aria-label={t('devTools.designSamples.ai.composerPlaceholder')}
          />
          <Button
            type='submit'
            size='icon'
            aria-label={t('devTools.designSamples.ai.send')}
            disabled={draftText.trim() === ''}
          >
            <SendIcon aria-hidden='true' className='size-4' />
          </Button>
        </form>
      ) : null}
    </>
  );

  return (
    <>
      {!narrow && !state.open ? (
        <>
          {focused ? (
            <Button
              type='button'
              variant='ghost'
              data-testid='ai-dock-veil'
              aria-label={t('devTools.designSamples.ai.closeDock')}
              className='fixed inset-0 z-30 h-auto w-auto rounded-none bg-foreground/10 backdrop-blur-xs hover:bg-foreground/10'
              onClick={() => setFocused(false)}
            />
          ) : null}
          <div className='pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4'>
            <div
              data-testid='ai-dock'
              data-expanded={expanded}
              className={`pointer-events-auto w-full border border-border bg-popover shadow-lg ${
                expanded ? 'max-w-lg rounded-3xl p-2' : 'max-w-sm rounded-full'
              }`}
            >
              {expanded && draftText === '' ? (
                <div className='mb-2 px-1'>{questionButtons}</div>
              ) : null}
              <form
                className='flex items-center gap-2'
                onSubmit={(event) => {
                  event.preventDefault();
                  sendFreeText();
                }}
              >
                <Input
                  value={draftText}
                  onChange={(event) => setDraftText(event.currentTarget.value)}
                  onFocus={() => setFocused(true)}
                  placeholder={t('devTools.designSamples.ai.dockPlaceholder')}
                  aria-label={t('devTools.designSamples.ai.dockPlaceholder')}
                  className='h-11 min-w-0 flex-1 rounded-full border-0 bg-transparent shadow-none focus-visible:ring-0'
                />
                <Button
                  type='submit'
                  size='icon'
                  aria-label={t('devTools.designSamples.ai.send')}
                  disabled={draftText.trim() === ''}
                  className='shrink-0 rounded-full'
                >
                  <SendIcon aria-hidden='true' className='size-4' />
                </Button>
              </form>
            </div>
          </div>
        </>
      ) : null}

      {state.open && fullScreen ? (
        <Dialog open onOpenChange={(next) => !next && close()}>
          <DialogContent
            data-testid='ai-panel'
            data-mode='expanded'
            showCloseButton={false}
            className='top-0 left-0 flex h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 sm:max-w-none'
          >
            <DialogDescription className='sr-only'>
              {t('devTools.designSamples.ai.panelDescription')}
            </DialogDescription>
            {header(true)}
            {body}
          </DialogContent>
        </Dialog>
      ) : null}

      {state.open && !fullScreen ? (
        <aside
          data-testid='ai-panel'
          data-mode={docked ? 'docked' : 'floating'}
          aria-label={t('devTools.designSamples.ai.panelTitle')}
          className='fixed inset-y-0 right-0 z-40 flex w-112 max-w-full flex-col border-l border-border bg-background shadow-lg'
        >
          {header(false)}
          {body}
        </aside>
      ) : null}
    </>
  );
}
