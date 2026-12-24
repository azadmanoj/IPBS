import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Coupon, Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCouponDto, ListCouponsQuery, UpdateCouponDto } from './coupons.dto';

const present = (c: Coupon & { _count?: { bookings: number } }) => ({
  id: c.id, code: c.code, description: c.description, discountType: c.discountType, value: c.value.toNumber(),
  maxDiscount: c.maxDiscount?.toNumber() ?? null, minAmount: c.minAmount?.toNumber() ?? null, validFrom: c.validFrom, validTo: c.validTo,
  usageLimit: c.usageLimit, perUserLimit: c.perUserLimit, usedCount: c.usedCount, isActive: c.isActive, ownerId: c.ownerId, routeId: c.routeId,
  fundedBy: c.fundedBy, createdAt: c.createdAt, bookings: c._count?.bookings,
});

/** Coupon administration. Platform users need `pricing.manage`; owner users need `pricing.owner.manage` and the platform switch for their owner. */
@Injectable()
export class CouponsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigEngine,
    private readonly audit: AuditService,
  ) {}

  private async assertCanWrite(user: AuthUser) {
    const deny = (message: string, code = 'FORBIDDEN') => new ForbiddenException({ code, message });
    if (user.ownerId) {
      if (!user.permissions.includes('pricing.owner.manage')) throw deny('You do not have permission to manage coupons.');
      if (!(await this.config.get('pricing.owners_can_manage_rules', { ownerId: user.ownerId }).catch(() => false))) {
        throw deny('Coupon management is not enabled for your account.', 'OWNER_RULE_MANAGEMENT_DISABLED');
      }
      return;
    }
    if (!user.permissions.includes('pricing.manage')) throw deny('You do not have permission to manage coupons.');
  }

  private invalid(message: string): never {
    throw new BadRequestException({ code: 'INVALID_COUPON_DEFINITION', message });
  }

  private checkShape(type: string, value: number, maxDiscount: number | null | undefined, from?: Date | null, to?: Date | null) {
    if (type === 'PERCENT' && value > 100) this.invalid('A percentage discount cannot exceed 100.');
    if (type === 'FLAT' && maxDiscount != null) this.invalid('A cap on the discount only applies to percentage coupons.');
    if (from && to && to <= from) this.invalid('validTo must be after validFrom.');
  }

  async list(user: AuthUser, q: ListCouponsQuery) {
    const owner = ownerFilter(user, q.ownerId);
    const where: Prisma.CouponWhereInput = {
      // Owner users also see the platform coupons that apply to them (read-only).
      ...(owner ? { OR: [{ ownerId: owner }, { ownerId: null }] } : q.ownerId ? { ownerId: q.ownerId } : {}),
      ...(q.isActive !== undefined ? { isActive: q.isActive } : {}),
      ...(q.q ? { code: { contains: q.q.toUpperCase() } } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.coupon.findMany({ where, include: { _count: { select: { bookings: true } } }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.coupon.count({ where }),
    ]);
    return paginate(rows.map(present), total, page, pageSize);
  }

  private async load(user: AuthUser, id: string, forWrite: boolean) {
    const c = await this.prisma.coupon.findUnique({ where: { id }, include: { _count: { select: { bookings: true } } } });
    if (!c) throw new NotFoundException('Coupon not found');
    if (forWrite) assertOwnerAccess(user, c.ownerId);
    else if (user.ownerId && c.ownerId && c.ownerId !== user.ownerId) throw new NotFoundException('Coupon not found');
    return c;
  }

  async get(user: AuthUser, id: string) {
    return present(await this.load(user, id, false));
  }

  async create(user: AuthUser, dto: CreateCouponDto) {
    await this.assertCanWrite(user);
    this.checkShape(dto.discountType, dto.value, dto.maxDiscount, dto.validFrom, dto.validTo);
    if (dto.perUserLimit && dto.usageLimit && dto.perUserLimit > dto.usageLimit) this.invalid('The per-customer limit cannot exceed the total limit.');
    let ownerId: string | null = dto.ownerId ?? null;
    if (user.ownerId) {
      if (ownerId && ownerId !== user.ownerId) throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'You can only create coupons for your own buses.' });
      ownerId = user.ownerId;
    } else if (ownerId && !(await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true } }))) {
      this.invalid('Unknown owner.');
    }
    if (dto.routeId && !(await this.prisma.route.findUnique({ where: { id: dto.routeId }, select: { id: true } }))) this.invalid('Unknown route.');
    // An owner's coupon is always paid for by the owner; a platform coupon bound to an owner may be either.
    const fundedBy = user.ownerId ? 'OWNER' : (dto.fundedBy ?? (ownerId ? 'OWNER' : 'PLATFORM'));
    if (fundedBy === 'OWNER' && !ownerId) this.invalid('An owner-funded coupon must be bound to that owner.');
    if (await this.prisma.coupon.findUnique({ where: { code: dto.code } })) throw new ConflictException({ code: 'COUPON_EXISTS', message: 'A coupon with this code already exists.' });

    const created = await this.prisma.coupon.create({
      data: {
        code: dto.code, description: dto.description ?? null, discountType: dto.discountType, value: dto.value, maxDiscount: dto.maxDiscount ?? null,
        minAmount: dto.minAmount ?? null, validFrom: dto.validFrom ?? null, validTo: dto.validTo ?? null, usageLimit: dto.usageLimit ?? null,
        perUserLimit: dto.perUserLimit ?? null, ownerId, routeId: dto.routeId ?? null, fundedBy, createdByUserId: user.id,
      },
    });
    await this.audit.log({ actor: user, action: 'COUPON_CREATED', entityType: 'Coupon', entityId: created.id, ownerId, after: present(created), reason: dto.reason });
    return present(created);
  }

  async update(user: AuthUser, id: string, dto: UpdateCouponDto) {
    await this.assertCanWrite(user);
    const before = await this.load(user, id, true);
    const value = dto.value ?? before.value.toNumber();
    const maxDiscount = dto.maxDiscount === undefined ? before.maxDiscount?.toNumber() : dto.maxDiscount;
    const from = dto.validFrom === undefined ? before.validFrom : dto.validFrom;
    const to = dto.validTo === undefined ? before.validTo : dto.validTo;
    this.checkShape(before.discountType, value, maxDiscount, from, to);
    const usage = dto.usageLimit === undefined ? before.usageLimit : dto.usageLimit;
    const perUser = dto.perUserLimit === undefined ? before.perUserLimit : dto.perUserLimit;
    if (perUser && usage && perUser > usage) this.invalid('The per-customer limit cannot exceed the total limit.');
    // Existing bookings keep the discount they were priced with (their price snapshot), so editing is safe.
    const updated = await this.prisma.coupon.update({
      where: { id },
      data: {
        description: dto.description, value: dto.value, maxDiscount: dto.maxDiscount, minAmount: dto.minAmount, validFrom: dto.validFrom, validTo: dto.validTo,
        usageLimit: dto.usageLimit, perUserLimit: dto.perUserLimit, isActive: dto.isActive,
      },
      include: { _count: { select: { bookings: true } } },
    });
    await this.audit.log({ actor: user, action: 'COUPON_UPDATED', entityType: 'Coupon', entityId: id, ownerId: updated.ownerId, before: present(before), after: present(updated), reason: dto.reason });
    return present(updated);
  }
}
