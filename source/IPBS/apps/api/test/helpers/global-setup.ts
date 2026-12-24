import { PrismaClient } from '@prisma/client';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { assertTestDatabase, TEST_DATABASE_URL, TEST_DB_NAME } from './test-env';

export default async function globalSetup(): Promise<void> {
  assertTestDatabase(TEST_DATABASE_URL);

  // Maintenance connection to the `postgres` DB only to create the test DB – never touches `ipbs`.
  const admin = new PrismaClient({
    datasourceUrl: 'postgresql://ipbs:change_me_local_only@localhost:5432/postgres?schema=public',
  });
  try {
    const exists = await admin.$queryRaw<{ datname: string }[]>`SELECT datname FROM pg_database WHERE datname = ${TEST_DB_NAME}`;
    if (!exists.length) await admin.$executeRawUnsafe(`CREATE DATABASE "${TEST_DB_NAME}"`);
  } finally {
    await admin.$disconnect();
  }

  const repoRoot = resolve(__dirname, '../../../..');
  execSync('npx prisma migrate deploy --schema packages/prisma/prisma/schema.prisma', {
    cwd: repoRoot,
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: 'pipe',
  });
}
