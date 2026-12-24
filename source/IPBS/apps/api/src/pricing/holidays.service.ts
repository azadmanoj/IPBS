import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { isPlatformUser } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { PrismaService } from '../prisma/prisma.service';
import { PricingEngine } from './pricing-engine.service';
import { CreateHolidayDto, ListHolidaysQuery, UpdateHolidayDto } from './pricing.dto';
import { isValidYmd } from './rule-evaluator';

const toDate = (ymd: string) => {
  if (!isValidYmd(ymd)) throw new BadRequestException({ code: 'INVALID_DATE', message: 'date must be a valid YYYY-MM-DD.' });
  return new Date(`${ymd}T00:00:00.000Z`);
};

const present = (h: { id: string; date: Date; name: string; regionCode: string | null; isActive: boolean; createdAt: Date; updatedAt: Date }) => ({
  ...h,
  date: h.date.toISOString().slice(0, 10),
});

@Injectable()
export class HolidaysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly engine: PricingEngine,
  ) {}

  private assertPlatform(user: AuthUser) {
    if (!isPlatformUser(user)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only platform users can manage holidays.' });
  }

  private async load(id: string) {
    const h = await this.prisma.holiday.findUnique({ where: { id } });
    if (!h) throw new NotFoundException('Holiday not found.');
    return h;
  }

  /** The (date, regionCode) unique index does not cover NULL regions, so check explicitly. */
  private async assertUnique(date: Date, regionCode: string | null, exceptId?: string) {
    const dup = await this.prisma.holiday.findFirst({ where: { date, regionCode, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
    if (dup) throw new ConflictException({ code: 'HOLIDAY_EXISTS', message: 'A holiday already exists for this date and region.' });
  }

  async list(user: AuthUser, q: ListHolidaysQuery) {
    this.assertPlatform(user);
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const where: Prisma.HolidayWhereInput = {
      ...(q.from || q.to ? { date: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
      ...(q.regionCode ? { regionCode: q.regionCode } : {}),
      ...(q.isActive !== undefined ? { isActive: q.isActive } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.holiday.findMany({ where, orderBy: [{ date: 'asc' }, { name: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.holiday.count({ where }),
    ]);
    return paginate(rows.map(present), total, page, pageSize);
  }

  async get(user: AuthUser, id: string) {
    this.assertPlatform(user);
    return present(await this.load(id));
  }

  async create(user: AuthUser, dto: CreateHolidayDto) {
    this.assertPlatform(user);
    const date = toDate(dto.date);
    const regionCode = dto.regionCode ?? null;
    await this.assertUnique(date, regionCode);
    const holiday = await this.prisma.$transaction(async (tx) => {
      const h = await tx.holiday.create({ data: { date, name: dto.name.trim(), regionCode, isActive: dto.isActive ?? true } });
      await this.audit.log({ actor: user, action: 'HOLIDAY_CREATED', entityType: 'Holiday', entityId: h.id, after: present(h), reason: dto.reason }, tx);
      return h;
    });
    this.engine.invalidate();
    return present(holiday);
  }

  async update(user: AuthUser, id: string, dto: UpdateHolidayDto) {
    this.assertPlatform(user);
    const before = await this.load(id);
    const date = dto.date ? toDate(dto.date) : before.date;
    const regionCode = dto.regionCode === undefined ? before.regionCode : dto.regionCode;
    await this.assertUnique(date, regionCode, id);
    const holiday = await this.prisma.$transaction(async (tx) => {
      const h = await tx.holiday.update({ where: { id }, data: { date, regionCode, name: dto.name?.trim(), isActive: dto.isActive } });
      await this.audit.log({ actor: user, action: 'HOLIDAY_UPDATED', entityType: 'Holiday', entityId: id, before: present(before), after: present(h), reason: dto.reason }, tx);
      return h;
    });
    this.engine.invalidate();
    return present(holiday);
  }

  async remove(user: AuthUser, id: string, reason: string) {
    this.assertPlatform(user);
    const before = await this.load(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.holiday.delete({ where: { id } });
      await this.audit.log({ actor: user, action: 'HOLIDAY_DELETED', entityType: 'Holiday', entityId: id, before: present(before), reason }, tx);
    });
    this.engine.invalidate();
    return { id, deleted: true };
  }
}
