import * as bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { ConfigEngine } from '../src/platform/config/config.engine';
import { Api, Fixture, Harness, mintToken, TestUser } from './helpers/harness';

export const pdf = (bytes = 2000) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(Math.max(0, bytes - 9), 0x20)]);

export const ownerBody = (o: Record<string, unknown> = {}) => ({
  type: 'BUSINESS', legalName: 'Sharma Travels Pvt Ltd', displayName: 'Sharma Travels', contactPerson: 'Ravi Sharma', email: 'ravi@sharma.test', phone: '9876543210',
  addressLine: '12 MG Road', city: 'Indore', state: 'Madhya Pradesh', postalCode: '452001', countryCode: 'IN', operatingLocations: ['Indore', 'Pune'],
  pan: 'ABCDE1234F', gstin: '23ABCDE1234F1Z5', registrationNumber: 'U60210MP2020PTC000001', internalNotes: 'Referred by the Pune office',
  bankAccount: { accountHolderName: 'Sharma Travels Pvt Ltd', bankName: 'State Bank of India', accountNumber: '123456789012', ifscOrSwift: 'SBIN0001234' },
  ...o,
});

export const termsBody = (o: Record<string, unknown> = {}) => ({
  effectiveFrom: new Date().toISOString(),
  settlementTerms: { frequency: 'WEEKLY', holdDays: 2, minimumPayout: 0, paymentTermsDays: 7 },
  components: [{ label: 'Booking commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 12.5, frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_PROPORTIONAL' }],
  reason: 'Negotiated terms',
  ...o,
});

export const agreementBody = (ownerId: string, o: Record<string, unknown> = {}) => ({ ownerId, name: 'Standard agreement', scopeType: 'OWNER', ...termsBody(), ...o });

export const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

/** Shared fixtures and request helpers for the owner / agreement suites. */
export function makeKit(h: Harness) {
  const api = new Api(h.baseUrl);
  const engine = () => h.app.get(ConfigEngine);

  const staff = async (roleName: string, email: string, ownerId: string | null = null): Promise<TestUser> => {
    const role = await h.prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const user = await h.prisma.user.create({
      data: { name: email.split('@')[0], email, passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: role.id, ...(ownerId ? { ownerStaff: { create: { ownerId, roleId: role.id } } } : {}) },
    });
    return { id: user.id, name: user.name, email, password: 'Passw0rd1', token: mintToken(user, roleName) };
  };

  /** A platform user holding exactly the listed permissions. */
  const customPlatformUser = async (name: string, permissions: string[]): Promise<TestUser> => {
    const role = await h.prisma.role.create({ data: { name, scope: 'PLATFORM', isSystem: false } });
    const perms = await h.prisma.permission.findMany({ where: { code: { in: permissions } } });
    await h.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });
    const user = await h.prisma.user.create({ data: { name, email: `${name.toLowerCase()}@test.ipbs.dev`, passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: role.id } });
    return { id: user.id, name, email: user.email, password: 'Passw0rd1', token: mintToken(user, name) };
  };

  /** Direct-to-DB owner in the given status (for suites that are not about onboarding). */
  const dbOwner = (code: string, status: 'ACTIVE' | 'DRAFT' | 'SUSPENDED' = 'ACTIVE') =>
    h.prisma.busOwner.create({ data: { code, type: 'BUSINESS', legalName: `${code} Travels`, displayName: `${code} Travels`, status, verificationStatus: status === 'ACTIVE' ? 'VERIFIED' : 'PENDING' } });

  const setCfg = async (key: string, value: unknown) => {
    const res = await h.prisma.platformConfiguration.updateMany({ where: { key, scopeType: 'GLOBAL' }, data: { value: value as never } });
    if (res.count !== 1) throw new Error(`${key} is not seeded`);
    engine().invalidateAll();
  };

  const uploadDoc = (token: string, ownerId: string, type: string, file: Buffer = pdf(), filename = 'kyc.pdf') =>
    api.call('post', `/admin/owners/${ownerId}/documents`, { token }).field('type', type).attach('file', file, { filename, contentType: 'application/pdf' });

  /** Full onboarding through the public API: register → documents verified → submit → independent approval. */
  const onboard = async (admin: TestUser, approver: TestUser, extra: Record<string, unknown> = {}) => {
    const created = await api.post('/admin/owners', admin.token, ownerBody(extra));
    if (created.status !== 201) throw new Error(`owner create failed: ${JSON.stringify(created.body)}`);
    const id = created.body.data.id as string;
    for (const type of ['IDENTITY_PROOF', 'BANK_PROOF']) {
      const up = await uploadDoc(admin.token, id, type);
      if (up.status !== 201) throw new Error(`upload failed: ${JSON.stringify(up.body)}`);
      await api.post(`/admin/owners/${id}/documents/${up.body.data.id}/verify`, admin.token, {});
    }
    const sub = await api.post(`/admin/owners/${id}/submit`, admin.token, {});
    if (sub.status !== 200) throw new Error(`submit failed: ${JSON.stringify(sub.body)}`);
    const ok = await api.post(`/admin/owners/${id}/approve`, approver.token, {});
    if (ok.status !== 200) throw new Error(`approve failed: ${JSON.stringify(ok.body)}`);
    return id;
  };

  const baseUsers = async (fx: Fixture) => {
    const approver = await staff('SUPER_ADMIN', 'approver@test.ipbs.dev');
    return { admin: fx.admin, approver };
  };

  const audits = (where: Record<string, unknown>) => h.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'asc' } });

  return { api, engine, staff, customPlatformUser, dbOwner, setCfg, uploadDoc, onboard, baseUsers, audits, prisma: h.prisma as PrismaClient };
}
