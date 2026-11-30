/** R-023 W3-1：`mesSettings` 的业务资源。页面路由与页面内的读、写判定都取这一个资源。 */
export const MES_RESOURCE = { type: 'composite', id: 'mesSettings' } as const;

export const MES_PATHS = {
  workCenters: '/mes/work-centers',
  operations: '/mes/operations',
  processRoutes: '/mes/process-routes',
  defectItems: '/mes/defect-items',
  reportRules: '/mes/report-rules',
  operationPrices: '/mes/operation-prices',
  workTimes: '/mes/work-times',
} as const;

export type MesPathKey = keyof typeof MES_PATHS;

/** 四个普通设置端点：一页一个，增改查的形状相同。 */
export const MES_CRUD_KINDS = [
  'workCenters',
  'operations',
  'processRoutes',
  'defectItems',
] as const;
export type MesCrudKind = (typeof MES_CRUD_KINDS)[number];

/** 端点路径与表仓库同名，列表、建、改都用它。 */
export const MES_ENDPOINTS: Readonly<Record<MesPathKey, string>> = {
  workCenters: 'work-centers',
  operations: 'operations',
  processRoutes: 'process-routes',
  defectItems: 'defect-items',
  reportRules: 'report-rules',
  operationPrices: 'operation-prices',
  workTimes: 'work-time-settings',
};

/** 四个报工规则的固定键；值只由这里的下拉给，服务端只收 value。 */
export const MES_RULE_CODES = [
  'scanReportLimit',
  'reportOrderLimit',
  'miniProgramPriceDisplay',
  'autoReport',
] as const;
export type MesRuleCode = (typeof MES_RULE_CODES)[number];

export interface RuleOption {
  readonly value: string;
  readonly labelKey: string;
}

/** 设计给的默认值在每个选项的第一位；没有的业务含义不加。 */
export const MES_RULE_OPTIONS: Readonly<
  Record<MesRuleCode, readonly RuleOption[]>
> = {
  scanReportLimit: [
    {
      value: 'unrestricted',
      labelKey: 'mesSettings.reportRules.values.unrestricted',
    },
    {
      value: 'restricted',
      labelKey: 'mesSettings.reportRules.values.restricted',
    },
  ],
  reportOrderLimit: [
    { value: 'none', labelKey: 'mesSettings.reportRules.values.none' },
    { value: 'limited', labelKey: 'mesSettings.reportRules.values.limited' },
  ],
  miniProgramPriceDisplay: [
    { value: 'hidden', labelKey: 'mesSettings.reportRules.values.hidden' },
    { value: 'shown', labelKey: 'mesSettings.reportRules.values.shown' },
  ],
  autoReport: [
    { value: 'no', labelKey: 'mesSettings.reportRules.values.no' },
    { value: 'yes', labelKey: 'mesSettings.reportRules.values.yes' },
  ],
};

/** 六个工序现行列：只做原样展示与编辑，语义补查前不进任何规则。 */
export const MES_OPERATION_SWITCHES = [
  'equipmentRequired',
  'handoverConfirm',
  'inspectionFree',
  'autoComplete',
] as const;
export const MES_OPERATION_LIMITS = [
  'currentReportLimit',
  'previousReportLimit',
] as const;

/** 侧栏图标从 page-icons 取；这里只留路由名到分组的对应关系。 */
export const MES_GROUP = 'businessProduction';
export const MES_NAV_PAGES: readonly string[] = [
  'mesWorkCenters',
  'mesOperations',
  'mesProcessRoutes',
  'mesDefectItems',
  'mesReportRules',
  'mesOperationPrices',
  'mesWorkTimes',
];
