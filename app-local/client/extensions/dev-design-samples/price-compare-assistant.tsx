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
  PRICE_DEMO_QUESTIONS,
  bestOnTime,
  cheapestQualified,
  formatMoney,
  formatPercent,
  newSuppliers,
  pricePageUIItem,
  type BomLine,
  type CompareQuery,
  type PriceDemoQuestionId,
} from './price-compare-model.js';
import { WIDE_QUERY, useMediaQuery } from './viewport.js';

/**
 * R-015 比价打样页的 AI 查询演示（与 R-101 同一套入口与面板形态）。
 *
 * 桌面底部提问条、聚焦展开、发送打开面板；手机没有底部条，工具条上的 ✨ 打开全屏面板。
 * 面板状态沿用框架的 `ChatPanelState` 形状（open / docked | expanded / chat | history，
 * 存 sessionStorage），位置按断点：≥1280 停靠并收窄页面、768–1279 浮在右侧、<768 全屏。
 * 回答、条件草案全部内置，不发任何网络请求、不调真实模型。
 */

interface Message {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly patch?: Partial<CompareQuery>;
  readonly applied?: boolean;
  readonly rejected?: boolean;
}

interface HistoryEntry {
  readonly id: string;
  readonly question: string;
}

export interface PriceAssistantHandle {
  open: () => void;
}

export interface PriceAssistantProps {
  readonly query: CompareQuery;
  readonly line: BomLine;
  readonly establishedCount: number;
  readonly newCount: number;
  readonly narrow: boolean;
  /** 把条件草案渲染成与页面同一套 chip 文案。 */
  readonly describePatch: (patch: Partial<CompareQuery>) => readonly string[];
  readonly onApply: (patch: Partial<CompareQuery>) => void;
  readonly onStateChange?: (state: ChatPanelState) => void;
  readonly ref?: Ref<PriceAssistantHandle>;
}

function UserBubble({ children }: { readonly children: string }): ReactElement {
  return (
    <div className='ml-8 rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground'>
      {children}
    </div>
  );
}

export function PriceAssistant({
  query,
  line,
  establishedCount,
  newCount,
  narrow,
  describePatch,
  onApply,
  onStateChange,
  ref,
}: PriceAssistantProps): ReactElement {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE_QUERY);
  const [state, setState] = useState<ChatPanelState>(() => readPanelState());
  const [messages, setMessages] = useState<readonly Message[]>([]);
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
    (id: PriceDemoQuestionId): string =>
      t(`devTools.designSamples.priceCompare.ai.questions.${id}`),
    [t],
  );

  const answerFor = useCallback(
    (id: PriceDemoQuestionId): string => {
      if (id === 'cheapestQualified') {
        const answer = cheapestQualified(line);
        if (answer.qualified.length === 0) {
          return t('devTools.designSamples.priceCompare.ai.answerCheapestNone');
        }
        const names = answer.qualified.map((row) => row.name).join('、');
        if (!answer.bestEstablished?.currentQuote) {
          return t(
            'devTools.designSamples.priceCompare.ai.answerCheapestNoEstablished',
            { names },
          );
        }
        return t('devTools.designSamples.priceCompare.ai.answerCheapest', {
          names,
          best: answer.bestEstablished.name,
          price: formatMoney(answer.bestEstablished.currentQuote.price),
          newCount: answer.newCount,
        });
      }
      if (id === 'newSuppliers') {
        const rows = newSuppliers(line);
        if (rows.length === 0) {
          return t('devTools.designSamples.priceCompare.ai.answerNewNone');
        }
        return t('devTools.designSamples.priceCompare.ai.answerNew', {
          count: rows.length,
          names: rows.map((row) => row.name).join('、'),
        });
      }
      const answer = bestOnTime(line);
      if (!answer.best) {
        return t('devTools.designSamples.priceCompare.ai.answerOnTimeNone');
      }
      return t('devTools.designSamples.priceCompare.ai.answerOnTime', {
        name: answer.best.name,
        rate: formatPercent(answer.best.onTimeRate),
        batches: answer.best.batchCount,
        note: answer.best.isNew
          ? t('devTools.designSamples.priceCompare.ai.newNote')
          : '',
      });
    },
    [line, t],
  );

  const ask = useCallback(
    (id: PriceDemoQuestionId): void => {
      const question = PRICE_DEMO_QUESTIONS.find((item) => item.id === id);
      if (!question) return;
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
          text: answerFor(id),
          patch: question.patch,
        },
      ]);
      setHistory((previous) => [
        {
          id: conversationId,
          question: questionText(id),
        },
        ...previous,
      ]);
      update({ open: true, view: 'chat', conversationId });
    },
    [answerFor, questionText, update],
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

  const applyDraft = useCallback(
    (message: Message): void => {
      if (!message.patch) return;
      onApply(message.patch);
      setMessages((previous) =>
        previous.map((item) =>
          item.id === message.id ? { ...item, applied: true } : item,
        ),
      );
    },
    [onApply],
  );

  const rejectDraft = useCallback((message: Message): void => {
    setMessages((previous) =>
      previous.map((item) =>
        item.id === message.id ? { ...item, rejected: true } : item,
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

  // 页面上下文：只带物料行 id、筛选条件与计数，不带供应商名称与价格；不是授权来源。
  const uiSource = useMemo<ChatUIContextSource>(
    () => ({
      kind: 'design-sample-price-compare',
      id: line.id,
      label: t('devTools.designSamples.priceCompare.ai.context'),
      getSnapshot: () =>
        pricePageUIItem(
          query,
          line,
          establishedCount,
          newCount,
        ) as unknown as PageUIItem,
    }),
    [establishedCount, line, newCount, query, t],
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
      {PRICE_DEMO_QUESTIONS.map((question) => (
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
              {message.patch && !message.rejected ? (
                <div
                  data-testid='ai-draft'
                  className='flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2.5'
                >
                  <p className='text-xs font-medium text-muted-foreground'>
                    {t('devTools.designSamples.ai.conditionDraft')}
                  </p>
                  <div className='flex flex-wrap gap-1'>
                    {describePatch(message.patch).map((label) => (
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
