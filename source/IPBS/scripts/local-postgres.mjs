/**
 * Docker-free local PostgreSQL for development (uses the `embedded-postgres` package).
 * Preferred setup is `docker compose up -d postgres`; use this when Docker is unavailable.
 *
 *   npm run db:local          # starts Postgres on POSTGRES_PORT (default 5432) and keeps running
 *
 * Data is stored in .local-postgres/ (git-ignored).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, '.local-postgres', 'data');

const user = process.env.POSTGRES_USER ?? 'ipbs';
const password = process.env.POSTGRES_PASSWORD ?? 'change_me_local_only';
const database = process.env.POSTGRES_DB ?? 'ipbs';
const port = Number(process.env.POSTGRES_PORT ?? 5432);

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user,
  password,
  port,
  persistent: true,
});

const firstRun = !fs.existsSync(path.join(dataDir, 'PG_VERSION'));
if (firstRun) await pg.initialise();
await pg.start();
if (firstRun) await pg.createDatabase(database);

console.log(`Local PostgreSQL ready: postgresql://${user}:***@localhost:${port}/${database}`);

const shutdown = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
