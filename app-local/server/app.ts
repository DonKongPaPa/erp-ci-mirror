import type { Application } from '@nocobase/app-server/application';
import { DatabaseProvider } from '@nocobase/app-server/database';
import { I18nProvider, i18nHttpMiddleware } from '@nocobase/app-server/i18n';
import { CachingProvider } from '@nocobase/app-server/caching';
import { DriveProvider } from '@nocobase/app-server/drive';
import { IdGeneratorProvider } from '@nocobase/app-server/id-generator';
import {
  LoggingProvider,
  requestLoggingMiddleware,
} from '@nocobase/app-server/logging';
import { QueueServiceProvider } from '@nocobase/app-server/queue';
import { SecretsProvider } from '@nocobase/app-server/secrets';
import { JobExecutorServiceProvider } from '@nocobase/app-server/jobs';
import {
  SessionProvider,
  sessionHttpMiddleware,
} from '@nocobase/app-server/session';
import { healthCheckApiRoutes } from '@nocobase/app-server/router';
import {
  createAppFromRuntime,
  type AppRuntimeContext,
} from '@nocobase/app-server/runtime';
import { spaRootRoutes } from '@nocobase/app-server/spa';

import { aiGuardHttpMiddleware } from './ai-guard.js';
import { compressedAssetsHttpMiddleware } from './compressed-assets.js';
import { operationLogFallbackHttpMiddleware } from './operation-log-fallback.js';

export function createApp(runtime: AppRuntimeContext): Application {
  const app = createAppFromRuntime(runtime);

  app.addServiceProvider(DatabaseProvider);
  app.addServiceProvider(I18nProvider);
  app.addServiceProvider(LoggingProvider);
  app.addServiceProvider(CachingProvider);
  app.addServiceProvider(IdGeneratorProvider);
  app.addServiceProvider(SecretsProvider);
  app.addServiceProvider(SessionProvider);
  app.addServiceProvider(DriveProvider);
  app.addServiceProvider(QueueServiceProvider, {
    nodeEnv: runtime.env.NODE_ENV,
  });
  app.addServiceProvider(JobExecutorServiceProvider, {
    nodeEnv: runtime.env.NODE_ENV,
  });
  app.addHttpMiddleware(requestLoggingMiddleware);
  app.addHttpMiddleware(sessionHttpMiddleware);
  app.addHttpMiddleware(i18nHttpMiddleware);
  // 预压缩资源的协商必须先于路由：框架的 SPA 静态路由在 addRoutes 里最后挂，自己挂路由会被它抢先。
  app.addHttpMiddleware(compressedAssetsHttpMiddleware);
  // R-045：紧跟着前面的中间件注册。HTTP 中间件先注册，再挂路由；挂成应用自己的路由拦不住
  // 框架贡献的 `/api/agents/*`（框架的路由先入、先匹配先应答）。
  app.addHttpMiddleware(aiGuardHttpMiddleware);
  // R-079：兜底记框架自带写端点。也走应用级 HTTP 中间件，才能覆盖插件路由；它注册成
  // ALL 中间件，守门测试 inspectApiRoutes 会跳过，不会改变写端点总数。
  app.addHttpMiddleware(operationLogFallbackHttpMiddleware);
  app.addRoutes(healthCheckApiRoutes);
  app.addRuntimeContributions(runtime);
  app.addRoutes(spaRootRoutes);

  return app;
}
