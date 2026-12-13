import {
  ApiClientError,
  useApiClient,
  useSubmission,
} from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import {
  UsersClient,
  type ManagedUser,
} from '@nocobase/app-plugin-users/client/user-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useMemo, useRef, useState, type ReactElement } from 'react';
import { RefreshCw } from 'lucide-react';

import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import { PendingButton } from '#components/pending-button';
import { SettingsError } from './shared.js';

/** 生成器用的字符集去掉了容易看错的 I、O、0、1。 */
const GENERATED_PASSWORD_LENGTH = 16;
const GENERATED_PASSWORD_ALPHABET =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';

function generatePassword(): string {
  const values = new Uint32Array(GENERATED_PASSWORD_LENGTH);
  globalThis.crypto.getRandomValues(values);
  return [...values]
    .map(
      (value) =>
        GENERATED_PASSWORD_ALPHABET[value % GENERATED_PASSWORD_ALPHABET.length],
    )
    .join('');
}

/**
 * R-128：管理员替别人重置口令。
 *
 * 新口令在本次对话框里输入两遍（或由「随机生成」填两栏），提交成功后只在成功页显示一次；
 * 关闭对话框即卸载，不落 localStorage、不进 toast、也没有任何回查入口。
 */
export function ResetPasswordDialog({
  user,
  onClose,
}: {
  readonly user: ManagedUser;
  readonly onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new UsersClient(api), [api]);
  const { session } = useAuthentication();
  const submission = useSubmission({
    scope: `${session?.user.id ?? 'anonymous'}:settings:user:${user.id}:reset-password`,
  });
  const formId = useId();
  const passwordId = useId();
  const confirmationId = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmationRef = useRef<HTMLInputElement>(null);
  const runningRef = useRef(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<{ readonly password: string }>();
  const busy = submission.submitting;
  const tooShort = password.length < 8;
  const mismatch = password !== confirmation;
  const showTooShort = submitted && tooShort;
  const showMismatch = submitted && !tooShort && mismatch;
  const policyError =
    error instanceof ApiClientError &&
    ['PASSWORD_TOO_SHORT', 'PASSWORD_TOO_LONG'].includes(error.reason ?? '');

  const submit = async () => {
    if (runningRef.current) return;
    setSubmitted(true);
    if (tooShort) {
      passwordRef.current?.focus();
      return;
    }
    if (mismatch) {
      confirmationRef.current?.focus();
      return;
    }
    runningRef.current = true;
    setError(undefined);
    try {
      const outcome = await submission.run(
        { userId: user.id, password },
        async (idempotencyKey) => {
          await client.resetPassword(user.id, password, idempotencyKey);
          return { done: true as const };
        },
      );
      if (!outcome) return;
      setResult({ password });
      setPassword('');
      setConfirmation('');
    } catch (next) {
      setError(next);
    } finally {
      runningRef.current = false;
    }
  };

  const generate = () => {
    const next = generatePassword();
    setPassword(next);
    setConfirmation(next);
    setSubmitted(false);
    setError(undefined);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className='sm:max-w-md'>
        {result ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {t('settings.resetPasswordDoneTitle', { name: user.name })}
              </DialogTitle>
              <DialogDescription>
                {t('settings.resetPasswordDone')}
              </DialogDescription>
            </DialogHeader>
            <div className='flex flex-col gap-2'>
              <Label htmlFor={passwordId}>{t('settings.newPassword')}</Label>
              <Input
                id={passwordId}
                readOnly
                autoComplete='off'
                spellCheck={false}
                className='font-mono break-all'
                value={result.password}
                onFocus={(event) => event.currentTarget.select()}
              />
            </div>
            <DialogFooter>
              <Button onClick={onClose}>{t('settings.done')}</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {t('settings.resetPasswordTitle', { name: user.name })}
              </DialogTitle>
              <DialogDescription>
                {t('settings.resetPasswordHint')}
              </DialogDescription>
            </DialogHeader>
            <form
              id={formId}
              noValidate
              className='flex flex-col gap-4'
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <div className='flex flex-col gap-2'>
                <Label htmlFor={passwordId}>
                  {t('settings.newPassword')} *
                </Label>
                <Input
                  ref={passwordRef}
                  id={passwordId}
                  name='newPassword'
                  type='password'
                  required
                  minLength={8}
                  autoComplete='new-password'
                  disabled={busy}
                  value={password}
                  aria-invalid={showTooShort}
                  aria-describedby={
                    showTooShort ? `${passwordId}-error` : undefined
                  }
                  onChange={(event) => setPassword(event.target.value)}
                />
                {showTooShort && (
                  <p
                    id={`${passwordId}-error`}
                    className='text-xs text-destructive'
                  >
                    {t('settings.resetPasswordTooShort')}
                  </p>
                )}
              </div>
              <div className='flex flex-col gap-2'>
                <Label htmlFor={confirmationId}>
                  {t('settings.confirmPassword')} *
                </Label>
                <Input
                  ref={confirmationRef}
                  id={confirmationId}
                  name='confirmPassword'
                  type='password'
                  required
                  minLength={8}
                  autoComplete='new-password'
                  disabled={busy}
                  value={confirmation}
                  aria-invalid={showMismatch}
                  aria-describedby={
                    showMismatch ? `${confirmationId}-error` : undefined
                  }
                  onChange={(event) => setConfirmation(event.target.value)}
                />
                {showMismatch && (
                  <p
                    id={`${confirmationId}-error`}
                    className='text-xs text-destructive'
                  >
                    {t('settings.resetPasswordMismatch')}
                  </p>
                )}
              </div>
              <div>
                <Button
                  type='button'
                  variant='outline'
                  disabled={busy}
                  onClick={generate}
                >
                  <RefreshCw data-icon='inline-start' aria-hidden='true' />
                  {t('settings.generatePassword')}
                </Button>
              </div>
              {error ? (
                policyError ? (
                  <p role='alert' className='text-sm text-destructive'>
                    {t('settings.passwordPolicy')}
                  </p>
                ) : (
                  <SettingsError error={error} />
                )
              ) : null}
            </form>
            <DialogFooter>
              <Button variant='outline' disabled={busy} onClick={onClose}>
                {t('settings.cancel')}
              </Button>
              <PendingButton
                busy={busy}
                pendingLabel={t('settings.saving')}
                form={formId}
                type='submit'
                disabled={busy}
              >
                {t('settings.resetPasswordSubmit')}
              </PendingButton>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
