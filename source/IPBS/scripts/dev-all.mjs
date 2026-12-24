/**
 * Starts the API plus both web apps with prefixed, colour-coded logs. Ctrl+C stops everything.
 *   npm run dev:all
 * Requires PostgreSQL (docker compose up -d postgres  OR  npm run db:local) and a migrated/seeded DB.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const services = [
  { name: 'api  ', color: '\x1b[36m', args: ['run', 'start:dev', '-w', '@ipbs/api'] },
  { name: 'web  ', color: '\x1b[32m', args: ['run', 'dev', '-w', '@ipbs/customer-web'] },
  { name: 'admin', color: '\x1b[35m', args: ['run', 'dev', '-w', '@ipbs/admin-web'] },
];

const children = services.map(({ name, color, args }) => {
  const child = spawn('npm', args, { cwd: root, env: process.env });
  const pipe = (stream) =>
    stream.on('data', (chunk) =>
      String(chunk)
        .split('\n')
        .filter(Boolean)
        .forEach((line) => console.log(`${color}[${name}]\x1b[0m ${line}`)),
    );
  pipe(child.stdout);
  pipe(child.stderr);
  child.on('exit', (code) => console.log(`${color}[${name}]\x1b[0m exited with code ${code}`));
  return child;
});

const stop = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
