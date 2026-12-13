import {
  useAuthentication,
  useAuthenticationErrorResolver,
} from '@nocobase/app-plugin-authentication/client';
import { useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type FormEvent, type ReactElement } from 'react';

import { FeedbackForm } from '#components/feedback-form';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { Card } from '#components/ui/card';
import { FieldGroup } from '#components/ui/field';
import { Input } from '#components/ui/input';
import {
  AuthField,
  AuthFormStatus,
} from '#extensions/nocobase-auth-forms/form-parts';
import { invalidProps } from '#extensions/nocobase-auth-forms/field-props';

/** The framework requires 8–128 characters; the server enforces the same rule. */
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

interface Values {
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly confirmation: string;
}

type FieldErrors = Partial<Record<keyof Values, string>>;

const blankValues: Values = {
  currentPassword: '',
  newPassword: '',
  confirmation: '',
};

/**
 * 每个登录用户自己的口令修改页。
 *
 * 提交走 Better Auth 自带的 `POST /api/auth/change-password`（`revokeOtherSessions: true`），
 * 不另建服务端端点：当前口令错误、新口令过短或过长都由框架判并回错误码，这里只负责
 * 文案与长度/确认的前置校验。成功后框架会删掉其它会话并为当前浏览器换发新会话，
 * 提示放在 toast 里 —— `refresh()` 会让页面重新挂载，页面内的状态留不住。
 */
export default function AccountSecurityPage(): ReactElement {
  const { t } = useTranslation();
  const { client, refresh } = useAuthentication();
  const resolveError = useAuthenticationErrorResolver();
  const toaster = useToaster();
  const id = useId();
  const ids = {
    currentPassword: `${id}-current-password`,
    newPassword: `${id}-new-password`,
    confirmation: `${id}-confirmation`,
  };
  const [values, setValues] = useState<Values>(blankValues);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const set =
    (field: keyof Values) =>
    (event: { target: { value: string } }): void =>
      setValues((current) => ({ ...current, [field]: event.target.value }));

  const handleSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    if (values.newPassword.length < MIN_PASSWORD_LENGTH)
      nextErrors.newPassword = t('accountSecurity.tooShort');
    else if (values.newPassword.length > MAX_PASSWORD_LENGTH)
      nextErrors.newPassword = t('accountSecurity.tooLong');
    if (values.newPassword !== values.confirmation)
      nextErrors.confirmation = t('accountSecurity.mismatch');
    setErrors(nextErrors);
    setFailure(undefined);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      // Better Auth returns API failures as data rather than throwing.
      const result = await client.changePassword({
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
        // Other browsers/devices lose their session; this one receives a new one.
        revokeOtherSessions: true,
      });
      if (result.error) {
        setFailure(
          resolveError(result.error)?.message ?? t('accountSecurity.failed'),
        );
        return;
      }
      setValues(blankValues);
      toaster.show({
        type: 'success',
        title: t('accountSecurity.success'),
      });
      // The response replaced this browser's session cookie. The session refresh
      // remounts the signed-in UI, so success is reported by the toast above.
      void refresh().catch(() => undefined);
    } catch (error) {
      setFailure(resolveError(error)?.message ?? t('accountSecurity.failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageContainer>
      <PageHeader
        title={t('accountSecurity.title')}
        description={t('accountSecurity.description')}
      />
      <Card className='max-w-2xl gap-4'>
        {failure ? (
          <AuthFormStatus type='error'>{failure}</AuthFormStatus>
        ) : null}
        <FeedbackForm
          submitting={submitting}
          values={() => values}
          savedValues={blankValues}
          onSubmit={handleSubmit}
        >
          <FieldGroup>
            <AuthField
              error={errors.currentPassword}
              id={ids.currentPassword}
              label={t('accountSecurity.currentPassword')}
            >
              <Input
                autoComplete='current-password'
                id={ids.currentPassword}
                name='currentPassword'
                onChange={set('currentPassword')}
                required
                type='password'
                value={values.currentPassword}
                {...invalidProps(ids.currentPassword, errors.currentPassword)}
              />
            </AuthField>
            <AuthField
              error={errors.newPassword}
              id={ids.newPassword}
              label={t('accountSecurity.newPassword')}
            >
              <Input
                autoComplete='new-password'
                id={ids.newPassword}
                maxLength={MAX_PASSWORD_LENGTH}
                name='newPassword'
                onChange={set('newPassword')}
                required
                type='password'
                value={values.newPassword}
                {...invalidProps(ids.newPassword, errors.newPassword)}
              />
            </AuthField>
            <AuthField
              error={errors.confirmation}
              id={ids.confirmation}
              label={t('accountSecurity.confirmPassword')}
            >
              <Input
                autoComplete='new-password'
                id={ids.confirmation}
                maxLength={MAX_PASSWORD_LENGTH}
                name='confirmation'
                onChange={set('confirmation')}
                required
                type='password'
                value={values.confirmation}
                {...invalidProps(ids.confirmation, errors.confirmation)}
              />
            </AuthField>
            <div>
              <PendingButton
                action='save'
                busy={submitting}
                pendingLabel={t('accountSecurity.submitting')}
                type='submit'
              >
                {t('accountSecurity.submit')}
              </PendingButton>
            </div>
          </FieldGroup>
        </FeedbackForm>
      </Card>
    </PageContainer>
  );
}
