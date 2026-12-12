import type { ClientApplication } from '@nocobase/app-client';
import {
  defineAppRoutes,
  defineClientPlugin,
} from '@nocobase/app-client/plugins';
import { ServiceProvider } from '@nocobase/service-provider';

/**
 * 开发环境专用的扩展（R-037 的账号切换器）进客户端组合的唯一入口。生产常驻，本身不含任何扩展的代码。
 *
 * 组合数组里只放这一项工厂调用（应用的 Vite 插件要求每一项都是显式的工厂调用，条件展开会让构建失败）。
 * 它的提供者在启动时才去引入开发扩展：`import.meta.env.DEV` 在生产构建里是常量假，下面那个分支连同
 * 被引入的模块一起不进模块图 —— 不是「进了包只是没登记」，是包里没有（R-073）。
 *
 * 放在 `start()` 里而不是 `register()` 里：动态引入只能异步，而应用要等所有提供者的 start 跑完才开始
 * 渲染，所以头像菜单第一次出现时，那一段已经登记好了。
 */
class DevelopmentExtensionsProvider extends ServiceProvider<ClientApplication> {
  public readonly name: string = 'app-local/development-extensions';

  public override async start(): Promise<void> {
    if (!import.meta.env.DEV) return;
    const extension = await import('./dev-account-switcher/index.js');
    extension.registerDevAccountSwitcher(this.app);
    // R-087：头像菜单「提交反馈」打开的面板宿主也是动态引入，生产构建里连模块都不进图。
    const panel = await import('./dev-feedback/register.js');
    panel.registerFeedbackPanel(this.app);
  }
}

const developmentExtensions = /* @__PURE__ */ defineClientPlugin({
  // 这个入口归应用自己所有，不是安装的包，所以用应用的包名。
  packageName: 'app-local',
  serviceProviders: () => [DevelopmentExtensionsProvider],
  // R-082：看板的路由也只在开发构建里存在。框架没有运行时加路由的入口，所以在这个生产常驻的
  // 插件上声明；`import.meta.env.DEV` 在生产构建里是常量假，整段分支（含 componentLoader 的
  // 动态引入）一起被摇掉 —— 不是「进了包只是没登记」，是模块图里没有（R-073）。
  routes: () => {
    if (!import.meta.env.DEV) return defineAppRoutes([]);
    return defineAppRoutes([
      {
        name: 'devRequirementsBoard',
        path: '/dev/requirements-board',
        auth: 'required',
        authz: 'unrestricted',
        componentLoader: () => import('./dev-requirements-board/index.js'),
      },
      // R-083：待确认事项页，挂法与看板一致。
      {
        name: 'devConfirmations',
        path: '/dev/confirmations',
        auth: 'required',
        authz: 'unrestricted',
        componentLoader: () => import('./dev-confirmations/index.js'),
      },
      // 待验收事项页（开发工具）：272 条复刻验收基线的逐条判断，挂法与待确认页一致。
      {
        name: 'devAcceptance',
        path: '/dev/acceptance',
        auth: 'required',
        authz: 'unrestricted',
        componentLoader: () => import('./dev-acceptance/index.js'),
      },
      // R-087：测试反馈页，挂法同上。
      {
        name: 'devFeedback',
        path: '/dev/feedback',
        auth: 'required',
        authz: 'unrestricted',
        componentLoader: () => import('./dev-feedback/index.js'),
      },
      // R-101：列表搜索、筛选与移动端密度打样页；数据与逻辑都在页面内，不调真实端点。
      {
        name: 'devDesignSamples',
        path: '/dev/design-samples/list',
        auth: 'required',
        authz: 'unrestricted',
        componentLoader: () => import('./dev-design-samples/index.js'),
      },
      // R-015：订单 BOM 核算阶段的供应商比价打样页；同样只用页内样例数据。
      {
        name: 'devDesignSamplePriceCompare',
        path: '/dev/design-samples/price-compare',
        auth: 'required',
        authz: 'unrestricted',
        componentLoader: () => import('./dev-design-samples/price-compare.js'),
      },
    ]);
  },
});

export default developmentExtensions;
