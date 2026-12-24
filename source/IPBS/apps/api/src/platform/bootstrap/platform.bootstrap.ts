import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Env } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { CATALOG, ConfigKey } from '../catalog/config-catalog';
import { IMPLIED_BY, PERMISSIONS, SYSTEM_ROLES } from '../catalog/permissions';

export const PLATFORM_OWNER_CODE = 'IPBS-PLATFORM';

const SYSTEM_EXPENSE_CATEGORIES: Array<{ code: string; name: string; kind: 'EXPENSE' | 'INCOME' }> = [
  { code: 'FUEL', name: 'Fuel', kind: 'EXPENSE' },
  { code: 'TOLL', name: 'Toll & parking', kind: 'EXPENSE' },
  { code: 'DRIVER_PAY', name: 'Driver payments', kind: 'EXPENSE' },
  { code: 'CONDUCTOR_PAY', name: 'Conductor payments', kind: 'EXPENSE' },
  { code: 'MAINTENANCE', name: 'Maintenance & repairs', kind: 'EXPENSE' },
  { code: 'INSURANCE_PERMITS', name: 'Insurance & permits', kind: 'EXPENSE' },
  { code: 'OTHER_EXPENSE', name: 'Other expenses', kind: 'EXPENSE' },
  { code: 'ADVERTISING', name: 'Advertising income', kind: 'INCOME' },
  { code: 'OTHER_INCOME', name: 'Other income', kind: 'INCOME' },
];

/**
 * Idempotent start-up initialisation. Business values are written once as explicit, editable GLOBAL
 * configuration rows (legacy environment variables, when present, provide the initial values); runtime code
 * then reads them only through the configuration engine – there is no code fallback.
 */
@Injectable()
export class PlatformBootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlatformBootstrap.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly env: ConfigService<Env, true>,
  ) {}

  async onApplicationBootstrap() {
    await this.run();
  }

  async run() {
    await this.syncPermissionsAndRoles();
    await this.seedGlobalConfiguration();
    await this.ensurePlatformOwner();
    await this.ensurePlatformAgreement();
    await this.ensureExpenseCategories();
  }

  private async syncPermissionsAndRoles() {
    // Permissions introduced after a role was created are granted once to the system roles that define them;
    // grants a Super Admin has since changed for existing permissions are never touched.
    const known = new Set((await this.prisma.permission.findMany({ select: { code: true } })).map((p) => p.code));
    const introduced = new Set(PERMISSIONS.map((p) => p.code).filter((c) => !known.has(c)));
    for (const p of PERMISSIONS) {
      await this.prisma.permission.upsert({ where: { code: p.code }, update: { module: p.module, description: p.description }, create: p });
    }
    const all = await this.prisma.permission.findMany();
    const byCode = new Map(all.map((p) => [p.code, p.id]));

    // A newly introduced permission that refines an existing one is also given to every role holding that existing permission.
    for (const code of introduced) {
      const parent = IMPLIED_BY[code];
      if (!parent || !byCode.has(code) || !byCode.has(parent)) continue;
      const holders = await this.prisma.rolePermission.findMany({ where: { permissionId: byCode.get(parent)! }, select: { roleId: true } });
      await this.prisma.rolePermission.createMany({ data: holders.map((h) => ({ roleId: h.roleId, permissionId: byCode.get(code)! })), skipDuplicates: true });
    }

    for (const def of SYSTEM_ROLES) {
      let role = await this.prisma.role.findUnique({ where: { name: def.name } });
      const created = !role;
      if (!role) {
        role = await this.prisma.role.create({ data: { name: def.name, description: def.description, scope: def.scope, isSystem: true } });
      } else if (!role.isSystem) {
        role = await this.prisma.role.update({ where: { id: role.id }, data: { isSystem: true } });
      }
      // SUPER_ADMIN always holds every permission; other roles get defaults only when first created (then Super Admin edits them).
      const grants = def.permissions === '*' ? all.map((p) => p.code) : created ? def.permissions : def.permissions.filter((c) => introduced.has(c));
      if (grants.length) {
        await this.prisma.rolePermission.createMany({
          data: grants.filter((c) => byCode.has(c)).map((c) => ({ roleId: role!.id, permissionId: byCode.get(c)! })),
          skipDuplicates: true,
        });
      }
    }
  }

  /** Initial values may come from legacy env vars so existing deployments keep behaving identically. */
  private legacyOverride(key: ConfigKey): unknown {
    const e = this.env;
    const n = (name: keyof Env) => e.get(name as never, { infer: true }) as number | undefined;
    switch (key) {
      case 'seat_lock.minutes':
      case 'seat_lock.payment_window_minutes':
        return n('SEAT_LOCK_MINUTES');
      case 'booking.max_seats_per_booking':
        return n('MAX_SEATS_PER_BOOKING');
      case 'tax.rules': {
        const pct = n('TAX_PERCENT');
        return pct === undefined ? undefined : [{ code: 'GST', name: 'GST', percent: pct, appliesTo: 'FARE' }];
      }
      case 'pricing.convenience_fee': {
        const fee = n('CONVENIENCE_FEE');
        return fee === undefined ? undefined : { mode: fee > 0 ? 'FIXED' : 'NONE', value: fee, perSeat: false };
      }
      default:
        return undefined;
    }
  }

  private async seedGlobalConfiguration() {
    const existing = await this.prisma.platformConfiguration.findMany({ where: { scopeType: 'GLOBAL' }, select: { key: true } });
    const have = new Set(existing.map((e) => e.key));
    let created = 0;
    for (const [key, def] of Object.entries(CATALOG)) {
      if (have.has(key) || !def.scopes.includes('GLOBAL')) continue;
      const value = this.legacyOverride(key as ConfigKey) ?? def.seedDefault;
      const parsed = def.schema.parse(value);
      await this.prisma.$transaction(async (tx) => {
        const cfg = await tx.platformConfiguration.create({
          data: { key, category: def.category, scopeType: 'GLOBAL', value: parsed as Prisma.InputJsonValue, isActive: true, currentVersion: 1, effectiveFrom: new Date(0) },
        });
        await tx.configurationVersion.create({
          data: { configurationId: cfg.id, version: 1, value: parsed as Prisma.InputJsonValue, isActive: true, effectiveFrom: new Date(0), status: 'APPROVED', reason: 'Initial platform defaults', decidedAt: new Date() },
        });
      });
      created++;
    }
    if (created) this.logger.log(`Seeded ${created} global configuration value(s)`);
  }

  private async ensurePlatformOwner() {
    if (await this.prisma.busOwner.findUnique({ where: { code: PLATFORM_OWNER_CODE } })) return;
    await this.prisma.busOwner.create({
      data: {
        code: PLATFORM_OWNER_CODE, type: 'BUSINESS', legalName: 'IPBS Platform Fleet', displayName: 'IPBS Platform Fleet',
        status: 'ACTIVE', verificationStatus: 'VERIFIED', isPlatformOwned: true, onboardedAt: new Date(),
      },
    });
  }

  /** The platform-operated fleet needs an agreement like any owner; it carries no commission. */
  private async ensurePlatformAgreement() {
    const owner = await this.prisma.busOwner.findUniqueOrThrow({ where: { code: PLATFORM_OWNER_CODE } });
    if (await this.prisma.ownerAgreement.findFirst({ where: { ownerId: owner.id } })) return;
    const currency = (await this.prisma.platformConfiguration.findFirst({ where: { key: 'financial.currency', scopeType: 'GLOBAL' } }))?.value as string | null;
    if (!currency) return;
    await this.prisma.ownerAgreement.create({
      data: {
        ownerId: owner.id, title: 'Platform-operated fleet (no commission)', status: 'ACTIVE', currentVersion: 1,
        versions: {
          create: {
            version: 1, status: 'ACTIVE', effectiveFrom: new Date(0), currency, changeReason: 'Initial agreement for the platform-operated fleet',
            settlementTerms: { frequency: 'MONTHLY', holdDays: 0 }, approvedAt: new Date(), acceptedAt: new Date(),
            components: { create: [{ label: 'Platform fleet – no commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 0, frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_PROPORTIONAL', sortOrder: 0 }] },
          },
        },
      },
    });
  }

  private async ensureExpenseCategories() {
    for (const c of SYSTEM_EXPENSE_CATEGORIES) {
      const exists = await this.prisma.expenseCategory.findFirst({ where: { code: c.code, ownerId: null } });
      if (!exists) await this.prisma.expenseCategory.create({ data: { ...c, ownerId: null, isSystem: true } });
    }
  }
}
