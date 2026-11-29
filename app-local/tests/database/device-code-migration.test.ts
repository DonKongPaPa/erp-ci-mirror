import path from 'node:path';
import type { MigrationSource } from '@nocobase/db';
import { describeMigration } from '@nocobase/app-testing/server';
import { expect } from 'vitest';

const sources: readonly MigrationSource[] = [
  {
    packageName: 'device-code-test',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

// The table Better Auth's `deviceAuthorization()` reads and writes (`server/config/auth.ts`).
describeMigration('202610060001_create_device_code', {
  sources,
  up: async ({ connection, expectCollection }) => {
    // This migration creates the table: assert each of its own columns, not a whole-table list.
    const deviceCode = await expectCollection('deviceCode').toExist();
    expect(deviceCode.primaryKey).toEqual(['id']);
    await expectCollection('deviceCode').toHaveField('id', {
      type: 'string', length: 64, nullable: false,
    });
    await expectCollection('deviceCode').toHaveField('deviceCode', {
      type: 'string', length: 191, nullable: false,
    });
    await expectCollection('deviceCode').toHaveField('userCode', {
      type: 'string', length: 191, nullable: false,
    });
    await expectCollection('deviceCode').toHaveField('status', {
      type: 'string', length: 32, nullable: false,
    });
    await expectCollection('deviceCode').toHaveField('lastPolledAt', {
      type: 'datetime', nullable: true,
    });
    await expectCollection('deviceCode').toHaveField('pollingInterval', {
      type: 'integer', nullable: true,
    });
    await expectCollection('deviceCode').toHaveField('clientId', {
      type: 'string', length: 255, nullable: true,
    });
    await expectCollection('deviceCode').toHaveField('scope', {
      type: 'text', nullable: true,
    });
    await expectCollection('deviceCode').toHaveField('userId', {
      nullable: true,
    });
    await expectCollection('deviceCode').toHaveField('expiresAt', {
      nullable: false,
    });
    const row = {
      deviceCode: 'device-1',
      userCode: 'WXYZ2345',
      expiresAt: new Date(),
      status: 'pending',
      pollingInterval: 5000,
      clientId: 'cli',
    };
    await connection.query
      .insertInto('deviceCode')
      .values({ ...row, id: 'a' })
      .execute();
    // Both codes are unique.
    await expect(
      connection.query
        .insertInto('deviceCode')
        .values({ ...row, id: 'b', userCode: 'OTHER234' })
        .execute(),
    ).rejects.toThrow();
    await expect(
      connection.query
        .insertInto('deviceCode')
        .values({ ...row, id: 'c', deviceCode: 'device-2' })
        .execute(),
    ).rejects.toThrow();
  },
  down: async ({ expectCollection }) => {
    await expectCollection('deviceCode').not.toExist();
  },
});
