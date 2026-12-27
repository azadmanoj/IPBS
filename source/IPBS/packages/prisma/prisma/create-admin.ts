/**
 * Script to create an admin user account.
 * Run with: npm run create-admin -w @ipbs/prisma -- --name "Admin Name" --email "admin@example.com" --phone "9876543210" --password "SecurePassword123!"
 *
 * Usage:
 *   npm run create-admin -w @ipbs/prisma -- \
 *     --name "Admin Name" \
 *     --email "admin@example.com" \
 *     --phone "9876543210" \
 *     --password "SecurePassword123!"
 *
 * Or from root:
 *   npm run create-admin -- --name "Admin Name" --email "admin@example.com" --phone "9876543210" --password "SecurePassword123!"
 */

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Load the repo-root .env when not already provided
const rootEnv = path.resolve(__dirname, '../../../.env');
if (!process.env.DATABASE_URL && existsSync(rootEnv)) {
  for (const line of readFileSync(rootEnv, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const prisma = new PrismaClient();
const BCRYPT_ROUNDS = 10;

// Parse command line arguments
const args = process.argv.slice(2);
const params = new Map<string, string>();
for (let i = 0; i < args.length; i += 2) {
  if (args[i].startsWith('--')) {
    params.set(args[i].substring(2), args[i + 1] || '');
  }
}

async function createAdmin() {
  const name = params.get('name');
  const email = params.get('email');
  const phone = params.get('phone');
  const password = params.get('password');

  // Validate inputs
  if (!name) {
    console.error('Error: --name is required');
    console.log('Usage: npx ts-node create-admin.ts --name "Name" --email "email@example.com" --phone "9876543210" --password "password"');
    process.exit(1);
  }

  if (!email || !email.includes('@')) {
    console.error('Error: --email is required and must be valid');
    process.exit(1);
  }

  if (!password) {
    console.error('Error: --password is required');
    process.exit(1);
  }

  if (password.length < 8) {
    console.error('Error: Password must be at least 8 characters');
    process.exit(1);
  }

  // Check if DATABASE_URL is configured
  if (!process.env.DATABASE_URL) {
    console.error('❌ Error: DATABASE_URL environment variable is not configured');
    console.error('\nPlease set up your database connection:');
    console.error('1. Copy .env.example to .env: cp .env.example .env');
    console.error('2. Update DATABASE_URL in .env with your database connection string');
    console.error('3. For local development, you can run: npm run db:local (requires Docker)');
    console.error('\nExample DATABASE_URL:');
    console.error('  DATABASE_URL="postgresql://user:password@localhost:5432/ipbs"');
    process.exit(1);
  }

  try {
    // Check if user already exists
    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          { email: email.toLowerCase() },
          ...(phone ? [{ phone }] : []),
        ],
      },
    });

    if (existing) {
      console.error(`Error: An account with email "${email}"${phone ? ` or phone "${phone}"` : ''} already exists.`);
      process.exit(1);
    }

    // Ensure SUPER_ADMIN role exists
    const superAdminRole = await prisma.role.upsert({
      where: { name: 'SUPER_ADMIN' },
      update: {},
      create: {
        name: 'SUPER_ADMIN',
        description: 'Platform super administrator',
        isSystem: true,
      },
    });

    // Hash the password
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    // Create the admin user
    const admin = await prisma.user.create({
      data: {
        name: name.trim(),
        email: email.toLowerCase(),
        phone: phone || undefined,
        passwordHash,
        roleId: superAdminRole.id,
        isActive: true,
      },
      include: { role: true },
    });

    console.log('\n✅ Admin user created successfully!\n');
    console.log('User Details:');
    console.log(`  ID:    ${admin.id}`);
    console.log(`  Name:  ${admin.name}`);
    console.log(`  Email: ${admin.email}`);
    if (phone) console.log(`  Phone: ${admin.phone}`);
    console.log(`  Role:  ${admin.role.name}`);
    console.log(`  Active: ${admin.isActive}`);
    console.log('\n');
  } catch (error) {
    if (error instanceof Error && error.message.includes('Environment variable not found')) {
      console.error('❌ Error: DATABASE_URL environment variable is not configured');
      console.error('\nPlease set up your database connection:');
      console.error('1. Copy .env.example to .env: cp .env.example .env');
      console.error('2. Update DATABASE_URL in .env with your database connection string');
      console.error('\nExample DATABASE_URL:');
      console.error('  DATABASE_URL="postgresql://user:password@localhost:5432/ipbs"');
    } else {
      console.error('Error creating admin user:', error instanceof Error ? error.message : error);
    }
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

createAdmin();
