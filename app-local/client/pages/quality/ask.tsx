import { ApiClientError, useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { Alert, AlertDescription, AlertTitle } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '#components/ui/card';
import { Textarea } from '#components/ui/textarea';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { type FormEvent, type ReactElement, useState } from 'react';

/**
 * R-004：一问一答。只有输入框、提交按钮、回答与并排的聚合数字。
 *
 * 页面把「这次查的是哪个范围」明写出来，回答旁边就是聚合原文，用户随时能对数。
 * 出网面由服务端类型定死：页面只渲染服务端回的数字与经办人姓名映射，不渲染
 * 邮箱、手机号、用户名、账号 id。
 */

interface TicketStatsView {
  readonly range: { from: string | null; to: string | null };
  readonly total: number;
  readonly byState: Readonly<Record<string, number>>;
  readonly byDepartment: readonly { departmentTitle: string; count: number }[];
  readonly byAssignee: readonly { key: string; count: number }[];
  readonly unassigned: number;
}

interface DraftingStatsView {
  readonly from: string;
  readonly to: string;
  readonly total: number;
  readonly engines: { rules: number; model: number };
  readonly redacted: number;
  readonly confirmed: number;
}

interface AskResultView {
  readonly answer: string;
  readonly ticketStats?: TicketStatsView;
  readonly draftingStats?: DraftingStatsView;
  readonly assignees?: readonly { key: string; name: string }[];
}

const STATES = ['open', 'in_progress', 'resolved', 'closed', 'reopened'] as const;

function errorKey(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 403 && error.reason === 'QUALITY_ASK_REQUIRED') {
      return 'qualityAsk.error.forbidden';
    }
    if (error.status === 409 && error.reason === 'MODEL_DISABLED') {
      return 'qualityAsk.error.disabled';
    }
    if (error.status === 409 && error.reason === 'MODEL_NOT_CONFIGURED') {
      return 'qualityAsk.error.notConfigured';
    }
    if (error.status === 502 && error.reason === 'TIMEOUT') {
      return 'qualityAsk.error.timeout';
    }
    if (error.status === 502 && error.reason === 'INVALID_OUTPUT') {
      return 'qualityAsk.error.invalid';
    }
  }
  return 'qualityAsk.error.failed';
}

export default function QualityAskPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AskResultView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const { data } = await api.request<{ data: AskResultView }>({
        path: 'quality/ask',
        method: 'POST',
        json: { question },
      });
      setResult(data);
    } catch (caught: unknown) {
      setError(t(errorKey(caught)));
    } finally {
      setBusy(false);
    }
  };

  const names = new Map(
    (result?.assignees ?? []).map((entry) => [entry.key, entry.name]),
  );
  const range = result?.ticketStats?.range ??
    (result?.draftingStats
      ? { from: result.draftingStats.from, to: result.draftingStats.to }
      : null);

  return (
    <PageContainer>
      <PageHeader
        eyebrow={t('qualityAsk.page.eyebrow')}
        title={t('qualityAsk.page.title')}
        description={t('qualityAsk.page.description')}
      />

      <form
        onSubmit={(event) => {
          void submit(event);
        }}
        className='flex flex-col gap-4'
      >
        <Card>
          <CardHeader>
            <CardTitle>{t('qualityAsk.form.title')}</CardTitle>
            <CardDescription>{t('qualityAsk.form.description')}</CardDescription>
          </CardHeader>
          <CardContent className='flex flex-col gap-3'>
            <label htmlFor='quality-ask-question' className='text-sm font-medium'>
              {t('qualityAsk.form.label')}
            </label>
            <Textarea
              id='quality-ask-question'
              value={question}
              maxLength={500}
              rows={3}
              placeholder={t('qualityAsk.form.placeholder')}
              onChange={(event) => setQuestion(event.target.value)}
            />
            <div className='flex flex-wrap items-center gap-3'>
              <Button type='submit' disabled={busy || question.trim().length === 0}>
                {t('qualityAsk.form.submit')}
              </Button>
              <span className='text-xs text-muted-foreground'>
                {t('qualityAsk.form.maxLength')}
              </span>
            </div>
          </CardContent>
        </Card>
      </form>

      {error !== null ? (
        <Alert variant='destructive'>
          <AlertTitle>{t('qualityAsk.error.title')}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {result === null ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('qualityAsk.answer.title')}</CardTitle>
            <CardDescription>{t('qualityAsk.answer.empty')}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className='flex flex-col gap-4'>
          <Card>
            <CardHeader>
              <CardTitle>{t('qualityAsk.answer.title')}</CardTitle>
              <CardDescription>{t('qualityAsk.answer.notice')}</CardDescription>
            </CardHeader>
            <CardContent className='flex flex-col gap-3'>
              <p className='text-sm break-words'>{result.answer}</p>
              <div className='rounded-lg bg-muted p-3 text-xs text-muted-foreground'>
                <p className='font-medium'>{t('qualityAsk.scope.title')}</p>
                <p>{t('qualityAsk.scope.onlyAggregates')}</p>
                {range !== null ? (
                  <p>
                    {t('qualityAsk.scope.range', {
                      from: range.from ?? t('qualityAsk.scope.all'),
                      to: range.to ?? t('qualityAsk.scope.all'),
                    })}
                  </p>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <div className='grid gap-4 md:grid-cols-2'>
            {result.ticketStats ? (
              <Card>
                <CardHeader>
                  <CardTitle>{t('qualityAsk.stats.ticketTitle')}</CardTitle>
                  <CardDescription>
                    {t('qualityAsk.stats.total', { count: result.ticketStats.total })}
                  </CardDescription>
                </CardHeader>
                <CardContent className='flex flex-col gap-2 text-sm'>
                  {STATES.map((state) => (
                    <p key={state}>
                      {t(`qualityAsk.stats.states.${state}`)}:{' '}
                      {result.ticketStats!.byState[state] ?? 0}
                    </p>
                  ))}
                  <p>{t('qualityAsk.stats.unassigned')}: {result.ticketStats.unassigned}</p>
                  {result.ticketStats.byDepartment.map((row) => (
                    <p key={row.departmentTitle} className='break-words'>
                      {row.departmentTitle}: {row.count}
                    </p>
                  ))}
                  {result.ticketStats.byAssignee.map((row) => (
                    <p key={row.key}>
                      {row.key}（{names.get(row.key) ?? '—'}）: {row.count}
                    </p>
                  ))}
                </CardContent>
              </Card>
            ) : null}

            {result.draftingStats ? (
              <Card>
                <CardHeader>
                  <CardTitle>{t('qualityAsk.stats.draftingTitle')}</CardTitle>
                  <CardDescription>
                    {t('qualityAsk.scope.range', {
                      from: result.draftingStats.from,
                      to: result.draftingStats.to,
                    })}
                  </CardDescription>
                </CardHeader>
                <CardContent className='flex flex-col gap-2 text-sm'>
                  <p>
                    {t('qualityAsk.stats.total', { count: result.draftingStats.total })}
                  </p>
                  <p>
                    {t('qualityAsk.stats.rules')}: {result.draftingStats.engines.rules}
                  </p>
                  <p>
                    {t('qualityAsk.stats.model')}: {result.draftingStats.engines.model}
                  </p>
                  <p>
                    {t('qualityAsk.stats.confirmed')}: {result.draftingStats.confirmed}
                  </p>
                </CardContent>
              </Card>
            ) : null}
          </div>
        </div>
      )}
    </PageContainer>
  );
}
