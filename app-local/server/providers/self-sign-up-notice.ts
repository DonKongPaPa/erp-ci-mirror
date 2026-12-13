import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { ServiceProvider } from '@nocobase/service-provider';

/**
 * 生产环境显式打开自助注册时的启动提示。
 *
 * 代码默认值在生产环境关闭自助注册（`server/config/auth.ts`）；只有配置文件里显式写
 * `auth.emailAndPassword.disableSignUp: false` 才会开放。开放是允许的，但不能悄悄发生：
 * 启动日志里留一行，说明任何能打开注册页的人都可以自建账号。
 *
 * 非生产环境默认开放，不提示。
 */
export default class SelfSignUpNoticeProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.self-sign-up-notice';

  public override async boot(): Promise<void> {
    if (this.app.nodeEnv !== 'production') return;
    const options = this.app.config.get<{
      emailAndPassword?: { enabled?: boolean; disableSignUp?: boolean };
    }>('auth')?.emailAndPassword;
    // `enabled: false` 时框架自己会提示这个开关无效；这时注册并没有被打开，不要报反了。
    if (options?.enabled === false || options?.disableSignUp !== false) return;
    const message =
      '生产环境的自助注册已被显式打开：任何能打开注册页的人都可以自建账号。';
    if (this.app.container.has(loggingToken)) {
      this.app.container
        .resolve(loggingToken)
        .getLogger('auth')
        .warn({ configKey: 'auth.emailAndPassword.disableSignUp' }, message);
      return;
    }
    console.warn(message);
  }
}
