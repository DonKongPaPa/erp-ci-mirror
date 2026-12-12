import { useTranslation } from '@nocobase/i18n/client';
import { Link } from 'react-router';
import { cn } from 'cn';
import {
  memo,
  useCallback,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from 'react';

import { ActionGlyph } from '#components/action-glyph';
import { StatusBadge } from '#components/status-badge';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import {
  Field,
  FieldContent,
  FieldLabel,
  FieldTitle,
} from '#components/ui/field';
import { Kbd } from '#components/ui/kbd';
import { RadioGroup, RadioGroupItem } from '#components/ui/radio-group';
import { Textarea } from '#components/ui/textarea';

import {
  emptyDraft,
  isMarked,
  type AcceptanceItem,
  type AcceptanceVerdict,
  type Draft,
} from './model.js';

/**
 * 待验收事项的三块：未标的卡片（两条结论磁贴 + 备注 + 操作行）、标完收成一行、
 * 域编号徽章。交互与待确认事项页一致：磁贴点一下就选中，数字键 1/2 直接选，
 * Ctrl/⌘+Enter 提交，提交后这道收成一行留在原位。草稿只归这张卡自己持有，
 * 页面通过命令式句柄在提交时读，打字不惊动页面。
 */

export interface QuestionCardHandle {
  readonly pick: (index: number) => void;
  readonly getDraft: () => Draft;
}

export interface QuestionCardProps {
  readonly item: AcceptanceItem;
  readonly busy: boolean;
  readonly hasNext: boolean;
  readonly cardRef: (node: HTMLElement | null) => void;
  readonly onActivate: (id: string) => void;
  readonly onSubmit: () => void;
  readonly onSkip: () => void;
  readonly ref?: Ref<QuestionCardHandle>;
}

function ChoiceTile({
  value,
  label,
  index,
  groupId,
  checked,
}: {
  readonly value: AcceptanceVerdict;
  readonly label: string;
  readonly index: number;
  readonly groupId: string;
  readonly checked: boolean;
}): ReactElement {
  const id = `${groupId}-${value}`;
  return (
    <FieldLabel
      htmlFor={id}
      className='*:data-[slot=field]:p-3 has-data-checked:border-primary has-data-checked:bg-primary/5'
    >
      <Field orientation='horizontal'>
        {/* 原语只留读屏与键盘焦点；选中看边框与底色。 */}
        <RadioGroupItem id={id} value={value} aria-label={label} className='sr-only' />
        <FieldContent className='gap-0.5'>
          <FieldTitle className='font-normal break-words'>{label}</FieldTitle>
        </FieldContent>
        <Kbd data-testid='tile-key' className='ms-auto'>
          {index + 1}
        </Kbd>
        <span
          aria-hidden='true'
          className={cn(
            'size-2 shrink-0 rounded-full bg-primary transition-opacity',
            checked ? 'opacity-100' : 'opacity-0',
          )}
        />
      </Field>
    </FieldLabel>
  );
}

function QuestionCardBase({
  item,
  busy,
  hasNext,
  cardRef,
  onActivate,
  onSubmit,
  onSkip,
  ref,
}: QuestionCardProps): ReactElement {
  const { t } = useTranslation();
  const groupId = useId();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const draftRef = useRef(draft);
  const change = useCallback((next: Draft) => {
    draftRef.current = next;
    setDraft(next);
  }, []);
  useImperativeHandle(
    ref,
    () => ({
      pick(index: number) {
        if (index === 0) change({ ...draftRef.current, verdict: 'pass' });
        if (index === 1) change({ ...draftRef.current, verdict: 'fail' });
      },
      getDraft: () => draftRef.current,
    }),
    [change],
  );

  return (
    <article
      ref={cardRef}
      data-testid={`pending-${item.id}`}
      data-question-card={item.id}
      tabIndex={-1}
      onFocus={() => onActivate(item.id)}
      className='flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50'
    >
      <div className='flex min-w-0 flex-col gap-1.5 md:flex-row md:items-start md:gap-3'>
        <div className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 md:contents'>
          <StatusBadge tone='info' size='sm' className='shrink-0 md:mt-0.5'>
            {item.id}
          </StatusBadge>
        </div>
        <h3 className='min-w-0 text-base font-semibold break-words md:max-w-3xl md:flex-1'>
          {item.name}
        </h3>
      </div>

      {/* 链接与验收标准原文都在卡片上，点开即可逐条核对，不用翻 430 行 markdown。 */}
      <div className='flex min-w-0 flex-wrap gap-x-4 gap-y-1'>
        {item.links.map((link) => (
          <Link
            key={`${link.title}:${link.url}`}
            to={link.url}
            className='min-w-0 break-words text-sm text-primary underline-offset-4 hover:underline'
          >
            {link.title}
          </Link>
        ))}
      </div>
      <div className='flex min-w-0 flex-col gap-1 rounded-lg bg-muted px-3 py-2'>
        <p className='text-xs font-medium text-muted-foreground'>
          {t('devTools.acceptance.criteria')}
        </p>
        <p className='min-w-0 whitespace-pre-line break-words text-sm'>
          {item.criteria}
        </p>
      </div>
      <div className='flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground'>
        <span>{t('devTools.acceptance.statusLabel', { status: item.status })}</span>
        <span>{t('devTools.acceptance.sourceVerdict', { verdict: item.verdict })}</span>
      </div>

      <div
        className='flex flex-col gap-3'
        data-testid={`answer-form-${item.id}`}
      >
        <RadioGroup
          value={draft.verdict === '' ? '' : draft.verdict}
          onValueChange={(value: unknown) =>
            change({
              ...draftRef.current,
              verdict: value === 'pass' || value === 'fail' ? value : '',
            })
          }
          aria-label={t('devTools.acceptance.yourVerdict')}
          className='gap-3 xl:grid-cols-2'
        >
          <ChoiceTile
            value='pass'
            label={t('devTools.acceptance.pass')}
            index={0}
            groupId={groupId}
            checked={draft.verdict === 'pass'}
          />
          <ChoiceTile
            value='fail'
            label={t('devTools.acceptance.fail')}
            index={1}
            groupId={groupId}
            checked={draft.verdict === 'fail'}
          />
        </RadioGroup>
        <Textarea
          aria-label={t('devTools.acceptance.note')}
          placeholder={t('devTools.acceptance.note')}
          rows={2}
          value={draft.note}
          onChange={(event) =>
            change({ ...draftRef.current, note: event.target.value })
          }
        />
        <div className='flex justify-end gap-2'>
          <Button
            type='button'
            variant='outline'
            disabled={busy}
            onClick={onSkip}
          >
            <ActionGlyph action='cancel' />
            {t('devTools.acceptance.skip')}
          </Button>
          <Button
            type='button'
            disabled={busy || !isMarked(draft)}
            onClick={onSubmit}
          >
            <ActionGlyph action='submit' />
            {busy
              ? t('devTools.acceptance.submitting')
              : t(
                  hasNext
                    ? 'devTools.acceptance.submitNext'
                    : 'devTools.acceptance.submit',
                )}
          </Button>
        </div>
      </div>
    </article>
  );
}

export const QuestionCard = memo(QuestionCardBase);

/** 标完收成一行：编号、名称、我的验收、备注与时刻，行尾「改」可重新标。 */
export function AnsweredRow({
  item,
  rowRef,
  onEdit,
}: {
  readonly item: AcceptanceItem;
  readonly rowRef: (node: HTMLElement | null) => void;
  readonly onEdit: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const latest = item.latest;
  const passed = latest?.verdict === 'pass';
  return (
    <article
      ref={rowRef}
      tabIndex={-1}
      data-testid={`answered-${item.id}`}
      className='flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card px-4 py-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:flex-row sm:items-center sm:gap-3'
    >
      <StatusBadge tone='info' size='sm' className='shrink-0'>
        {item.id}
      </StatusBadge>
      <span className='min-w-0 flex-1 font-medium break-words'>{item.name}</span>
      <Badge variant={passed ? 'default' : 'destructive'} className='shrink-0'>
        {t(passed ? 'devTools.acceptance.passedBadge' : 'devTools.acceptance.failedBadge')}
      </Badge>
      {latest?.note ? (
        <span className='min-w-0 break-words text-muted-foreground'>
          {t('devTools.acceptance.withNote', { note: latest.note })}
        </span>
      ) : null}
      <span className='shrink-0 text-xs text-muted-foreground'>
        {t('devTools.acceptance.answeredAt', { at: latest?.at ?? '' })}
      </span>
      <Button type='button' variant='outline' size='sm' className='sm:ms-auto' onClick={onEdit}>
        {t('devTools.acceptance.edit')}
      </Button>
    </article>
  );
}
