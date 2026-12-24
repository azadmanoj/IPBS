import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { ConfigEngine } from '../src/platform/config/config.engine';
import { Api, Harness, mintToken, TestUser } from './helpers/harness';

/** Fake credentials used to prove that secrets never leave the process. */
export const FAKE_SECRETS = {
  RAZORPAY_KEY_ID: 'rzp_test_FAKEKEYID123456',
  RAZORPAY_KEY_SECRET: 'FAKE-razorpay-secret-value-9f8e7d6c',
  RAZORPAY_WEBHOOK_SECRET: 'FAKE-webhook-secret-value-1a2b3c4d',
} as const;

export const withEnv = async <T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> => {
  const before: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

export async function grant(prisma: PrismaClient, roleName: string, codes: string[]) {
  const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
  for (const code of codes) {
    const permission = await prisma.permission.findUniqueOrThrow({ where: { code } });
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
      update: {},
      create: { roleId: role.id, permissionId: permission.id },
    });
  }
}

let counter = 0;
export async function createOwnerWithStaff(prisma: PrismaClient, label: string, roleName = 'BUS_OWNER') {
  counter += 1;
  const owner = await prisma.busOwner.create({
    data: { code: `OWN-${label}-${counter}`, legalName: `${label} Travels Pvt Ltd`, displayName: `${label} Travels`, status: 'ACTIVE' },
  });
  const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
  const email = `${label.toLowerCase()}.${counter}@owner.test`;
  const user = await prisma.user.create({
    data: { name: `${label} Owner`, email, passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: role.id, ownerStaff: { create: { ownerId: owner.id, roleId: role.id } } },
  });
  const staff: TestUser = { id: user.id, name: user.name, email, password: 'Passw0rd1', token: mintToken(user, roleName) };
  return { owner, staff };
}

export async function createBusFor(prisma: PrismaClient, ownerId: string, layoutId: string, reg: string) {
  return prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId, registrationNumber: reg, name: `Bus ${reg}`, busType: 'SLEEPER', isAc: true, seatLayoutId: layoutId } });
}

export const patch = (api: Api, path: string, token: string, body: object) => api.call('patch', path, { token, body });
export const del = (api: Api, path: string, token: string, body: object = {}) => api.call('delete', path, { token, body });

/** The config engine caches rows for a few seconds; tests reset the DB between cases. */
export const clearConfigCache = (h: Harness) => (h.app.get(ConfigEngine) as unknown as { cache: Map<string, unknown> }).cache.clear();

export const providerRow = (prisma: PrismaClient, type: string, providerKey: string, ownerId: string | null = null) =>
  prisma.integrationProvider.findFirstOrThrow({ where: { type: type as never, providerKey, ownerId } });
