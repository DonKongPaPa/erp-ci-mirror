import { useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { ChevronDown, ChevronRight } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';

import { ActionGlyph } from '#components/action-glyph';
import type { ActionIconKey } from '#lib/action-icons';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Button } from '#components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '#components/ui/collapsible';
import { Kbd } from '#components/ui/kbd';

/**
 * 待验收事项页：开发区里 272 条复刻验收基线的「打开页面逐条判过不过」清单（R-073，不进部署产物）。
 *
 * 清单来自入库的 `HANDOFF/tasks/acceptance-checklist.json`，用户标的结论从不入库的
 * `.local/acceptance/state.json` 读出；提交只追加一条，不改入库的清单。
 *
 * 交互复用待确认事项页：页头进度与计数、带计数的域芯片、分段状态筛选、选项磁贴
 * （数字键 1/2、Ctrl/⌘+Enter 提交）、提交后收成一行留在原位、首屏只挂一页。
 * 分页只影响挂载多少张卡，计数仍按整份清单算。
 */

import { Progress, ProgressLabel } from '../dev-confirmations/progress.js';
import { ToggleGroup, ToggleGroupItem } from '../dev-confirmations/toggle-group.js';
import {
  byDomain,
  domainCounts,
  emptyDraft,
  percent,
  type AcceptanceItem,
  type AcceptanceSnapshot,
  type Draft,
} from './model.js';
import {
  AnsweredRow,
  QuestionCard,
  type QuestionCardHandle,
} from './question-card.js';

type StatusFilter = 'pending' | 'answered' | 'all';

/** 每页挂载的卡片数：首屏不超过 15 张，多了就页尾「加载更多」。 */
const PAGE_SIZE = 12;

type FocusTarget =
  | { readonly kind: 'card'; readonly id: string }
  | { readonly kind: 'end'; readonly id: string };

const STATUS_OPTIONS: readonly {
  readonly value: StatusFilter;
  readonly label: string;
}[] = [
  { value: 'pending', label: 'devTools.acceptance.pending' },
  { value: 'answered', label: 'devTools.acceptance.answered' },
  { value: 'all', label: 'devTools.acceptance.all' },
];

const TEXT_INPUT = 'input, textarea, select, [contenteditable=true]';

/** 一张卡的宿主：把页面级稳定回调绑到这一条上，卡片才可能在页面重渲染时被 memo 挡住。 */
function QuestionCardSlot({
  item,
  busy,
  hasNext,
  registerCard,
  registerHandle,
  onActivate,
  submit,
  skipToNext,
}: {
  readonly item: AcceptanceItem;
  readonly busy: boolean;
  readonly hasNext: boolean;
  readonly registerCard: (id: string, node: HTMLElement | null) => void;
  readonly registerHandle: (
    id: string,
    handle: QuestionCardHandle | null,
  ) => void;
  readonly onActivate: (id: string) => void;
  readonly submit: (item: AcceptanceItem, draft: Draft) => void;
  readonly skipToNext: (item: AcceptanceItem) => void;
}): ReactElement {
  const handleRef = useRef<QuestionCardHandle | null>(null);
  const setHandle = useCallback(
    (next: QuestionCardHandle | null) => {
      handleRef.current = next;
      registerHandle(item.id, next);
    },
    [item.id, registerHandle],
  );
  const setNode = useCallback(
    (node: HTMLElement | null) => registerCard(item.id, node),
    [item.id, registerCard],
  );
  const submitHere = useCallback(
    () => submit(item, handleRef.current?.getDraft() ?? emptyDraft),
    [item, submit],
  );
  const skipHere = useCallback(() => skipToNext(item), [item, skipToNext]);
  return (
    <QuestionCard
      ref={setHandle}
      item={item}
      busy={busy}
      hasNext={hasNext}
      cardRef={setNode}
      onActivate={onActivate}
      onSubmit={submitHere}
      onSkip={skipHere}
    />
  );
}

export default function AcceptancePage(): ReactElement {
  const api = useApiClient();
  const toaster = useToaster();
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<AcceptanceSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [status, setStatus] = useState<StatusFilter>('pending');
  const [domain, setDomain] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  // 本次打开页面后标过的：在「待验收」里留在原位收成一行，刷新后归到「已验收」。
  const [recent, setRecent] = useState<ReadonlySet<string>>(() => new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const cardsRef = useRef(new Map<string, HTMLElement>());
  const handlesRef = useRef(new Map<string, QuestionCardHandle>());
  const rowsRef = useRef(new Map<string, HTMLElement>());
  const doneRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const topRef = useRef<HTMLElement | null>(null);

  const load = useCallback((): (() => void) => {
    const controller = new AbortController();
    void api
      .request<{ data: AcceptanceSnapshot }>({
        path: '/dev/acceptance',
        signal: controller.signal,
      })
      .then((body) => {
        if (!controller.signal.aborted) setSnapshot(body.data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [api]);

  useEffect(() => load(), [load]);

  useEffect(() => {
    if (!focusTarget) return;
    const node =
      focusTarget.kind === 'card'
        ? cardsRef.current.get(focusTarget.id)
        : (doneRef.current ?? rowsRef.current.get(focusTarget.id));
    if (!node) return;
    node.focus();
    node.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    setFocusTarget(null);
  }, [focusTarget, snapshot, page]);

  const answered = snapshot?.counts.answered ?? 0;
  const total = snapshot?.items.length ?? 0;
  const scoped = useMemo(() => {
    const all = snapshot?.items ?? [];
    return all.filter((item) => {
      if (status === 'all') return true;
      if (status === 'pending')
        return item.group === 'pending' || recent.has(item.id);
      return item.group === 'answered';
    });
  }, [snapshot, status, recent]);
  const visible = useMemo(
    () =>
      domain === null ? scoped : scoped.filter((item) => item.domain === domain),
    [scoped, domain],
  );
  const openCards = useMemo(
    () => visible.filter((item) => item.group === 'pending'),
    [visible],
  );
  const paged = useMemo(
    () => visible.slice(0, page * PAGE_SIZE),
    [visible, page],
  );
  const hasMore = paged.length < visible.length;
  const cards = useMemo(
    () =>
      paged.filter(
        (item) => item.group === 'pending' || editing === item.id,
      ),
    [paged, editing],
  );
  const rows = useMemo(
    () =>
      paged.filter(
        (item) =>
          item.group === 'answered' &&
          (status !== 'pending' || recent.has(item.id)),
      ),
    [paged, status, recent],
  );
  const counts = domainCounts(snapshot);
  const chipDomains = counts
    .map((entry) => ({ domain: entry.domain, count: entry.total }))
    .filter((entry) => entry.count > 0);
  const sections = byDomain(paged);

  const nextOpenAfter = useCallback(
    (id: string): string | null => {
      if (openCards.length <= 1) return null;
      const index = openCards.findIndex((item) => item.id === id);
      return openCards[(index + 1) % openCards.length]?.id ?? null;
    },
    [openCards],
  );
  const pageOf = useCallback(
    (id: string): number => {
      const index = visible.findIndex((item) => item.id === id);
      return index < 0 ? 1 : Math.floor(index / PAGE_SIZE) + 1;
    },
    [visible],
  );
  const registerCard = useCallback(
    (id: string, node: HTMLElement | null): void => {
      if (node) cardsRef.current.set(id, node);
      else cardsRef.current.delete(id);
    },
    [],
  );
  const registerHandle = useCallback(
    (id: string, handle: QuestionCardHandle | null): void => {
      if (handle) handlesRef.current.set(id, handle);
      else handlesRef.current.delete(id);
    },
    [],
  );

  const submit = useCallback(
    (item: AcceptanceItem, draft: Draft): void => {
      if (busy !== null || draft.verdict !== 'pass' && draft.verdict !== 'fail') return;
      const next =
        item.group === 'pending'
          ? nextOpenAfter(item.id)
          : (openCards[0]?.id ?? null);
      const neededPage = next ? pageOf(next) : 1;
      setBusy(item.id);
      setSubmitFailed(false);
      void api
        .request<{ data: AcceptanceSnapshot }>({
          path: `/dev/acceptance/${item.id}/verdict`,
          method: 'POST',
          json: { verdict: draft.verdict, note: draft.note.trim() },
        })
        .then((body) => {
          setSnapshot(body.data);
          setRecent((current) => new Set(current).add(item.id));
          setEditing(null);
          setBusy(null);
          toaster.show({
            type: 'success',
            title: t('devTools.acceptance.submitted', { id: item.id }),
          });
          setPage((current) => Math.max(current, neededPage));
          setFocusTarget(
            next ? { kind: 'card', id: next } : { kind: 'end', id: item.id },
          );
        })
        .catch(() => {
          setBusy(null);
          setSubmitFailed(true);
        });
    },
    [api, busy, nextOpenAfter, openCards, pageOf, toaster, t],
  );

  const skipToNext = useCallback(
    (item: AcceptanceItem): void => {
      const next = nextOpenAfter(item.id);
      if (!next) return;
      setPage((current) => Math.max(current, pageOf(next)));
      setFocusTarget({ kind: 'card', id: next });
    },
    [nextOpenAfter, pageOf],
  );

  /** 数字键 1/2 选当前这道卡的两块磁贴；Ctrl/⌘+Enter 提交它。 */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement | null;
    const cardId =
      target
        ?.closest?.('[data-question-card]')
        ?.getAttribute('data-question-card') ??
      activeId ??
      cards[0]?.id;
    if (!cardId) return;
    const handle = handlesRef.current.get(cardId);
    if (!handle) return;
    const item = visible.find((candidate) => candidate.id === cardId);
    if (!item) return;
    const command = event.ctrlKey || event.metaKey;
    if (event.key === 'Enter' && command && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit(item, handle.getDraft());
      return;
    }
    if (command || event.altKey || target?.closest?.(TEXT_INPUT)) return;
    const digit = Number(event.key);
    if (digit !== 1 && digit !== 2) return;
    event.preventDefault();
    handle.pick(digit - 1);
  };

  if (failed) {
    return (
      <PageContainer>
        <p role='alert'>{t('devTools.acceptance.loadFailed')}</p>
      </PageContainer>
    );
  }
  if (!snapshot) {
    return (
      <PageContainer>
        <p>{t('devTools.acceptance.loading')}</p>
      </PageContainer>
    );
  }

  const progressText = t('devTools.acceptance.progress', { answered, total });
  const tiles: readonly {
    readonly key: string;
    readonly status: StatusFilter;
    readonly icon: ActionIconKey;
    readonly label: string;
    readonly value: number;
  }[] = [
    {
      key: 'pending',
      status: 'pending',
      icon: 'review',
      label: t('devTools.acceptance.pending'),
      value: snapshot.counts.pending,
    },
    {
      key: 'answered',
      status: 'answered',
      icon: 'post',
      label: t('devTools.acceptance.answered'),
      value: snapshot.counts.answered,
    },
  ];
  const nothingLeftInView = status === 'pending' && openCards.length === 0;

  return (
    <PageContainer
      ref={topRef}
      onKeyDown={onKeyDown}
      data-testid='acceptance-page'
      className='mx-auto max-w-5xl'
    >
      <PageHeader
        title={t('devTools.acceptance.title')}
        description={t('devTools.acceptance.explain')}
        actions={
          <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground'>
            <span className='inline-flex items-center gap-1' data-testid='shortcut-pick'>
              <Kbd>1–2</Kbd>
              {t('devTools.acceptance.pickHint')}
            </span>
            <span className='inline-flex items-center gap-1' data-testid='shortcut-submit'>
              <Kbd>Ctrl / ⌘</Kbd>
              <Kbd>Enter</Kbd>
              {t('devTools.acceptance.submitHint')}
            </span>
          </div>
        }
      />

      <div className='flex flex-col gap-4'>
        <Progress
          value={percent(answered, total)}
          aria-label={progressText}
          className='flex-col gap-2'
        >
          <ProgressLabel className='text-muted-foreground'>
            {progressText}
          </ProgressLabel>
        </Progress>
        <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
          {tiles.map((tile) => (
            <Button
              key={tile.key}
              type='button'
              data-testid={`count-${tile.key}`}
              aria-label={`${t('devTools.acceptance.statusFilter')}: ${tile.label} ${tile.value}`}
              variant={status === tile.status ? 'secondary' : 'outline'}
              aria-pressed={status === tile.status}
              onClick={() => {
                setStatus(tile.status);
                setPage(1);
                listRef.current?.scrollIntoView?.({
                  block: 'start',
                  behavior: 'smooth',
                });
              }}
              className='h-auto min-h-11 w-full flex-col items-start gap-1 rounded-lg px-4 py-3 text-left'
            >
              <span className='flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground'>
                <ActionGlyph action={tile.icon} />
                {tile.label}
              </span>
              <span className='text-2xl font-semibold tabular-nums'>
                {tile.value}
              </span>
            </Button>
          ))}
        </div>
      </div>

      <div className='flex flex-col gap-3'>
        <div
          className='flex flex-wrap gap-2'
          role='group'
          aria-label={t('devTools.acceptance.domainFilter')}
        >
          <Button
            type='button'
            size='sm'
            variant={domain === null ? 'secondary' : 'outline'}
            aria-pressed={domain === null}
            onClick={() => {
              setDomain(null);
              setPage(1);
            }}
          >
            {t('devTools.acceptance.all')}{' '}
            <span className='tabular-nums text-muted-foreground'>{total}</span>
          </Button>
          {chipDomains.map((entry) => (
            <Button
              key={entry.domain}
              type='button'
              size='sm'
              variant={domain === entry.domain ? 'secondary' : 'outline'}
              aria-pressed={domain === entry.domain}
              onClick={() => {
                setDomain(entry.domain);
                setPage(1);
              }}
            >
              {entry.domain}{' '}
              <span className='tabular-nums text-muted-foreground'>
                {entry.count}
              </span>
            </Button>
          ))}
        </div>
        <ToggleGroup
          value={[status]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === 'pending' || next === 'answered' || next === 'all') {
              setStatus(next);
              setPage(1);
            }
          }}
          aria-label={t('devTools.acceptance.statusFilter')}
        >
          {STATUS_OPTIONS.map((option) => (
            <ToggleGroupItem key={option.value} value={option.value}>
              {t(option.label)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div ref={listRef} className='flex flex-col gap-3'>
        {submitFailed ? (
          <p role='alert'>{t('devTools.acceptance.submitFailed')}</p>
        ) : null}
        {nothingLeftInView && rows.length > 0 ? (
          <div
            ref={doneRef}
            tabIndex={-1}
            data-testid='all-done'
            className='rounded-lg border border-border px-4 py-3 text-sm'
          >
            {t('devTools.acceptance.allDone')}{' '}
            {t('devTools.acceptance.leftToDefault', {
              count: snapshot.counts.pending,
            })}
          </div>
        ) : null}

        {sections.map((section) => {
          const entry = counts.find((candidate) => candidate.domain === section.domain);
          const domainAnswered = entry?.answered ?? 0;
          const domainTotal = entry?.total ?? 0;
          return (
            <Collapsible
              key={section.domain}
              defaultOpen
              data-testid={`domain-section-${section.domain}`}
              className='flex min-w-0 flex-col gap-3'
            >
              <div className='flex flex-wrap items-center gap-x-3 gap-y-1'>
                <CollapsibleTrigger
                  data-testid={`domain-toggle-${section.domain}`}
                  className='group flex min-w-0 basis-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm font-medium outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 md:flex-1 md:basis-0'
                >
                  <ChevronRight
                    className='size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90'
                    aria-hidden='true'
                  />
                  <span className='truncate'>{section.domain}</span>{' '}
                  <span className='truncate text-xs font-normal text-muted-foreground tabular-nums'>
                    {t('devTools.acceptance.sectionCount', {
                      shown: section.items.length,
                      answered: domainAnswered,
                      total: domainTotal,
                    })}
                  </span>
                </CollapsibleTrigger>
                <Progress
                  data-testid={`domain-progress-${section.domain}`}
                  value={percent(domainAnswered, domainTotal)}
                  aria-label={t('devTools.acceptance.sectionProgress', {
                    answered: domainAnswered,
                    total: domainTotal,
                  })}
                  className='w-24 shrink-0 flex-col gap-0'
                />
              </div>
              <CollapsibleContent className='flex min-w-0 flex-col gap-3'>
                {section.items.map((item) => {
                  if (item.group === 'pending' || editing === item.id) {
                    return (
                      <QuestionCardSlot
                        key={item.id}
                        item={item}
                        busy={busy === item.id}
                        hasNext={
                          item.group === 'pending' &&
                          nextOpenAfter(item.id) !== null
                        }
                        registerCard={registerCard}
                        registerHandle={registerHandle}
                        onActivate={setActiveId}
                        submit={submit}
                        skipToNext={skipToNext}
                      />
                    );
                  }
                  return (
                    <AnsweredRow
                      key={item.id}
                      item={item}
                      rowRef={(node) => {
                        if (node) rowsRef.current.set(item.id, node);
                        else rowsRef.current.delete(item.id);
                      }}
                      onEdit={() => setEditing(item.id)}
                    />
                  );
                })}
              </CollapsibleContent>
            </Collapsible>
          );
        })}

        {hasMore ? (
          <div className='flex flex-col items-center gap-2 border-t border-border pt-4'>
            <span className='text-xs text-muted-foreground tabular-nums'>
              {t('devTools.acceptance.showing', {
                shown: paged.length,
                total: visible.length,
              })}
            </span>
            <Button
              type='button'
              variant='outline'
              onClick={() => setPage((current) => current + 1)}
            >
              <ChevronDown data-icon='inline-start' />
              {t('devTools.acceptance.loadMore')}
            </Button>
          </div>
        ) : null}
      </div>
    </PageContainer>
  );
}
