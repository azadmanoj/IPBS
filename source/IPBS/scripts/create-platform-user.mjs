#!/usr/bin/env node
/**
 * Creates a platform (staff) account – the only supported way to create the FIRST Super Admin in staging/production,
 * because `npm run db:seed` refuses to run there. The password is read from the environment or a hidden prompt, never from
 * the command line, and is never printed.
 *
 *   NEW_USER_PASSWORD='…' node scripts/create-platform-user.mjs --email ops@example.com --name "Ops Admin" [--role SUPER_ADMIN]
 *
 * Requirements: the API has been started at least once (it creates the roles), DATABASE_URL is set, the password has
 * at least 12 characters with upper/lower case, a digit and a symbol. An existing e-mail is never modified.
 * Create TWO distinct admins: approvals (owners, agreements, settlements, pricing…) must be made by someone other than the author.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.DATABASE_URL) {
  const env = path.join(root, '.env');
  if (fs.existsSync(env)) {
    for (const line of fs.readFileSync(env, 'utf8').split('\n')) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}
const require = createRequire(path.join(root, 'packages/prisma/package.json'));
const { PrismaClient } = require('@prisma/client');
const bcrypt = createRequire(path.join(root, 'apps/api/package.json'))('bcryptjs');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const email = arg('email')?.trim().toLowerCase();
const name = arg('name')?.trim();
const roleName = arg('role', 'SUPER_ADMIN');
const fail = (msg) => {
  console.error(`Error: ${msg}`);
  process.exit(1);
};
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('--email is required and must be a valid address');
if (!name || name.length < 2) fail('--name is required');

async function readPassword() {
  if (process.env.NEW_USER_PASSWORD) return process.env.NEW_USER_PASSWORD;
  if (!process.stdin.isTTY) fail('set NEW_USER_PASSWORD or run from an interactive terminal');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = () => {}; // do not echo the typed password
  process.stdout.write('Password: ');
  return new Promise((resolve) => rl.question('', (a) => { rl.close(); process.stdout.write('\n'); resolve(a); }));
}

const password = await readPassword();
if (password.length < 12 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
  fail('password must have at least 12 characters with upper and lower case letters, a digit and a symbol');
}
if (/Admin@12345|Owner@12345|Customer@12345|change_me|password/i.test(password)) fail('that password is a known demo/placeholder value');

const prisma = new PrismaClient();
try {
  const role = await prisma.role.findUnique({ where: { name: roleName } });
  if (!role) fail(`role ${roleName} does not exist – start the API once so it can create the system roles`);
  if (role.scope !== 'PLATFORM' || role.name === 'CUSTOMER') fail(`${roleName} is not a platform staff role (owner staff are created by their owner in the owner console)`);
  if (await prisma.user.findUnique({ where: { email } })) fail('a user with that e-mail already exists; nothing was changed');
  const rounds = Number(process.env.BCRYPT_ROUNDS ?? 12);
  const passwordHash = await bcrypt.hash(password, rounds);
  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({ data: { name, email, passwordHash, roleId: role.id, isActive: true } });
    await tx.auditLog.create({ data: { actorRole: 'CLI', action: 'PLATFORM_USER_CREATED_CLI', entityType: 'User', entityId: created.id, after: { email, role: roleName } } });
    return created;
  });
  console.log(`Created ${roleName} account ${email} (id ${user.id}).`);
} finally {
  await prisma.$disconnect();
}
