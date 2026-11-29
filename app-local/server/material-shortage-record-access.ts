import { defineRecordAccess } from '@nocobase/authorization/core';
import { condition } from '@nocobase/app-plugin-authorization/server';

/**
 * R-019 波 3 加片二：`staff` 的缺料查询单只限本人建的单。
 *
 * 范围键只盖查询单头一张表，比较建单人 createdById；上表与下表通过所属单头读，
 * 不单独给范围。只有「仅本人」一把。键名与种子 202611280033 逐字一致。
 */
export const MATERIAL_SHORTAGE_CREATOR_OWN = 'materialShortage.creatorOwn';

const creatorOwn = defineRecordAccess(MATERIAL_SHORTAGE_CREATOR_OWN, (access) =>
  access
    .title({
      key: 'authorization.recordAccess.materialShortageCreator',
      ns: 'app-local',
    })
    .collections('materialShortageQueries')
    .resolver(({ principal, collection }) =>
      collection === 'materialShortageQueries' && principal.type === 'user'
        ? condition('createdById', '$eq', principal.id)
        : false,
    ),
).build();

export const MATERIAL_SHORTAGE_RECORD_ACCESS = [creatorOwn] as const;

export const MATERIAL_SHORTAGE_SCOPE_REFERENCES = {
  materialShortageQueries: {
    key: MATERIAL_SHORTAGE_CREATOR_OWN,
    collections: ['materialShortageQueries'],
  },
} as const;
