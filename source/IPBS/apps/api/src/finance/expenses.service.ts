import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CategoryQuery, CreateCategoryDto, CreateExpenseDto, ExpenseQuery, UpdateCategoryDto, UpdateExpenseDto } from './dto/expenses.dto';
import { money } from './finance.types';
import { ExpenseReceiptsService } from './expense-receipts.service';
import { PostingService } from './posting.service';

/** Owner a create/update is for: owner users are forced to their own, platform users must name one. */
export function ownerForWrite(user: AuthUser, requested?: string | null): string {
  const owner = ownerFilter(user, requested);
  if (!owner) throw new BadRequestException({ code: 'OWNER_REQUIRED', message: 'ownerId is required.' });
  return owner;
}

@Injectable()
export class ExpenseCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(user: AuthUser, q: CategoryQuery) {
    const owner = ownerFilter(user, q.ownerId);
    return this.prisma.expenseCategory.findMany({
      where: {
        ...(owner ? { OR: [{ ownerId: null }, { ownerId: owner }] } : {}),
        ...(q.kind ? { kind: q.kind } : {}),
        ...(q.includeInactive ? {} : { isActive: true }),
      },
      orderBy: [{ isSystem: 'desc' }, { kind: 'asc' }, { name: 'asc' }],
    });
  }

  async create(user: AuthUser, dto: CreateCategoryDto) {
    const ownerId = user.ownerId ? ownerFilter(user, dto.ownerId)! : (dto.ownerId ?? null);
    if (ownerId && !(await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true } }))) throw new NotFoundException('Owner not found');
    // Postgres treats NULLs as distinct in the unique index, so platform-wide uniqueness (and clashes with an owner's own codes) are checked here.
    const clash = await this.prisma.expenseCategory.findFirst({ where: { code: dto.code, OR: [{ ownerId: null }, ...(ownerId ? [{ ownerId }] : [])] } });
    if (clash) throw new ConflictException({ code: 'CATEGORY_CODE_EXISTS', message: `Category code ${dto.code} is already in use.` });
    const category = await this.prisma.expenseCategory.create({ data: { code: dto.code, name: dto.name, kind: dto.kind, ownerId, isSystem: false } });
    await this.audit.log({ actor: user, action: 'EXPENSE_CATEGORY_CREATED', entityType: 'ExpenseCategory', entityId: category.id, ownerId, after: category });
    return category;
  }

  private async load(user: AuthUser, id: string) {
    const category = await this.prisma.expenseCategory.findUnique({ where: { id } });
    if (!category) throw new NotFoundException('Category not found');
    if (category.ownerId) assertOwnerAccess(user, category.ownerId);
    else if (user.ownerId) throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'Platform-wide categories can only be changed by the platform.' });
    return category;
  }

  async update(user: AuthUser, id: string, dto: UpdateCategoryDto) {
    const before = await this.load(user, id);
    if (dto.kind && dto.kind !== before.kind) {
      if (before.isSystem) throw new ConflictException({ code: 'SYSTEM_CATEGORY', message: 'System categories cannot change kind.' });
      if (await this.prisma.expense.count({ where: { categoryId: id } })) throw new ConflictException({ code: 'CATEGORY_IN_USE', message: 'A category with expenses cannot change kind.' });
    }
    if (before.isSystem && dto.isActive === false) throw new ConflictException({ code: 'SYSTEM_CATEGORY', message: 'System categories cannot be deactivated.' });
    const after = await this.prisma.expenseCategory.update({ where: { id }, data: { name: dto.name, kind: dto.kind, isActive: dto.isActive } });
    await this.audit.log({ actor: user, action: 'EXPENSE_CATEGORY_UPDATED', entityType: 'ExpenseCategory', entityId: id, ownerId: after.ownerId, before, after });
    return after;
  }

  async remove(user: AuthUser, id: string) {
    const category = await this.load(user, id);
    if (category.isSystem) throw new ConflictException({ code: 'SYSTEM_CATEGORY', message: 'System categories cannot be deleted.' });
    if (await this.prisma.expense.count({ where: { categoryId: id } })) {
      throw new ConflictException({ code: 'CATEGORY_IN_USE', message: 'This category has expenses; deactivate it instead.' });
    }
    await this.prisma.expenseCategory.delete({ where: { id } });
    await this.audit.log({ actor: user, action: 'EXPENSE_CATEGORY_DELETED', entityType: 'ExpenseCategory', entityId: id, ownerId: category.ownerId, before: category });
    return { deleted: true };
  }
}

const expenseInclude = {
  category: { select: { id: true, code: true, name: true, kind: true } },
  bus: { select: { id: true, registrationNumber: true, name: true } },
  trip: { select: { id: true, departureTime: true, routeId: true } },
  _count: { select: { receipts: true } },
} satisfies Prisma.ExpenseInclude;

type ExpenseRow = Prisma.ExpenseGetPayload<{ include: typeof expenseInclude }>;
const view = (e: ExpenseRow) => {
  const { _count, ...rest } = e;
  return { ...rest, amount: money(e.amount), receiptCount: _count.receipts };
};

@Injectable()
export class ExpensesService {
  private readonly logger = new Logger(ExpensesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly engine: ConfigEngine,
    private readonly posting: PostingService,
    private readonly receipts: ExpenseReceiptsService,
  ) {}

  private async validateLinks(ownerId: string, links: { busId?: string | null; tripId?: string | null; categoryId?: string }) {
    if (links.categoryId) {
      const c = await this.prisma.expenseCategory.findUnique({ where: { id: links.categoryId } });
      if (!c || !c.isActive || (c.ownerId && c.ownerId !== ownerId)) throw new BadRequestException({ code: 'INVALID_CATEGORY', message: 'Expense category is not available for this owner.' });
    }
    const bus = links.busId ? await this.prisma.bus.findUnique({ where: { id: links.busId }, select: { ownerId: true } }) : null;
    if (links.busId && (!bus || bus.ownerId !== ownerId)) throw new BadRequestException({ code: 'INVALID_BUS', message: 'Bus does not belong to this owner.' });
    const trip = links.tripId ? await this.prisma.trip.findUnique({ where: { id: links.tripId }, select: { ownerId: true, busId: true } }) : null;
    if (links.tripId && (!trip || trip.ownerId !== ownerId)) throw new BadRequestException({ code: 'INVALID_TRIP', message: 'Trip does not belong to this owner.' });
    if (trip && links.busId && trip.busId !== links.busId) throw new BadRequestException({ code: 'TRIP_BUS_MISMATCH', message: 'The trip is not operated by this bus.' });
  }

  async list(user: AuthUser, q: ExpenseQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const where: Prisma.ExpenseWhereInput = {
      ...(ownerId ? { ownerId } : {}),
      ...(q.busId ? { busId: q.busId } : {}),
      ...(q.tripId ? { tripId: q.tripId } : {}),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.kind ? { category: { kind: q.kind } } : {}),
      ...(q.from || q.to ? { incurredOn: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00.000Z`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T00:00:00.000Z`) } : {}) } } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [items, total] = await Promise.all([
      this.prisma.expense.findMany({ where, include: expenseInclude, orderBy: [{ incurredOn: 'desc' }, { createdAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.expense.count({ where }),
    ]);
    return paginate(items.map(view), total, page, pageSize);
  }

  private async load(user: AuthUser, id: string) {
    const e = await this.prisma.expense.findUnique({ where: { id }, include: expenseInclude });
    if (!e) throw new NotFoundException('Expense not found');
    try {
      assertOwnerAccess(user, e.ownerId);
    } catch {
      throw new NotFoundException('Expense not found');
    }
    return e;
  }

  async get(user: AuthUser, id: string) {
    const e = await this.load(user, id);
    const transactions = await this.prisma.financialTransaction.findMany({ where: { expenseId: id }, select: { id: true, kind: true, occurredAt: true, idempotencyKey: true } });
    return { ...view(e), transactions };
  }

  async create(user: AuthUser, dto: CreateExpenseDto) {
    const ownerId = ownerForWrite(user, dto.ownerId);
    if (!(await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true } }))) throw new NotFoundException('Owner not found');
    await this.validateLinks(ownerId, dto);
    // A new expense has no receipt yet, so when receipts are required it cannot be submitted straight away.
    if (dto.submit) await this.receipts.assertReceiptRule({ id: 'new', ownerId, amount: dto.amount });
    const currency = await this.engine.get('financial.currency', { ownerId });
    const e = await this.prisma.expense.create({
      data: {
        ownerId, busId: dto.busId ?? null, tripId: dto.tripId ?? null, categoryId: dto.categoryId, amount: dto.amount, currency,
        incurredOn: new Date(`${dto.incurredOn}T00:00:00.000Z`), description: dto.description ?? null, payee: dto.payee ?? null,
        status: dto.submit ? 'SUBMITTED' : 'DRAFT', createdByUserId: user.id,
      },
      include: expenseInclude,
    });
    await this.audit.log({ actor: user, action: 'EXPENSE_CREATED', entityType: 'Expense', entityId: e.id, ownerId, after: { amount: dto.amount, status: e.status, categoryId: dto.categoryId } });
    return view(e);
  }

  async update(user: AuthUser, id: string, dto: UpdateExpenseDto) {
    const before = await this.load(user, id);
    if (!['DRAFT', 'REJECTED'].includes(before.status)) throw new ConflictException({ code: 'EXPENSE_LOCKED', message: `A ${before.status} expense cannot be edited.` });
    await this.validateLinks(before.ownerId, { busId: dto.busId ?? before.busId, tripId: dto.tripId ?? before.tripId, categoryId: dto.categoryId });
    const e = await this.prisma.expense.update({
      where: { id },
      data: {
        busId: dto.busId, tripId: dto.tripId, categoryId: dto.categoryId, amount: dto.amount,
        incurredOn: dto.incurredOn ? new Date(`${dto.incurredOn}T00:00:00.000Z`) : undefined, description: dto.description, payee: dto.payee,
        status: 'DRAFT', rejectionReason: null,
      },
      include: expenseInclude,
    });
    await this.audit.log({ actor: user, action: 'EXPENSE_UPDATED', entityType: 'Expense', entityId: id, ownerId: e.ownerId, before: { amount: money(before.amount) }, after: { amount: money(e.amount) } });
    return view(e);
  }

  async remove(user: AuthUser, id: string) {
    const e = await this.load(user, id);
    if (e.status !== 'DRAFT') throw new ConflictException({ code: 'EXPENSE_LOCKED', message: 'Only draft expenses can be deleted.' });
    await this.prisma.expense.delete({ where: { id } });
    await this.audit.log({ actor: user, action: 'EXPENSE_DELETED', entityType: 'Expense', entityId: id, ownerId: e.ownerId });
    return { deleted: true };
  }

  async submit(user: AuthUser, id: string) {
    const e = await this.load(user, id);
    if (['DRAFT', 'REJECTED'].includes(e.status)) await this.receipts.assertReceiptRule(e);
    const res = await this.prisma.expense.updateMany({ where: { id, status: { in: ['DRAFT', 'REJECTED'] } }, data: { status: 'SUBMITTED', rejectionReason: null } });
    if (!res.count) throw new ConflictException({ code: 'INVALID_STATE', message: `A ${e.status} expense cannot be submitted.` });
    await this.audit.log({ actor: user, action: 'EXPENSE_SUBMITTED', entityType: 'Expense', entityId: id, ownerId: e.ownerId, before: { status: e.status }, after: { status: 'SUBMITTED' } });
    return view(await this.load(user, id));
  }

  async approve(user: AuthUser, id: string) {
    const e = await this.load(user, id);
    if (e.status !== 'SUBMITTED') throw new ConflictException({ code: 'INVALID_STATE', message: `Only submitted expenses can be approved (this one is ${e.status}).` });
    await this.engine.assertIndependentApprover(e.createdByUserId, user.id, 'expense');
    const res = await this.prisma.expense.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'APPROVED', approvedByUserId: user.id, decidedAt: new Date(), rejectionReason: null } });
    if (!res.count) throw new ConflictException({ code: 'INVALID_STATE', message: 'The expense was already decided.' });
    await this.audit.log({ actor: user, action: 'EXPENSE_APPROVED', entityType: 'Expense', entityId: id, ownerId: e.ownerId, before: { status: 'SUBMITTED' }, after: { status: 'APPROVED', amount: money(e.amount) } });
    try {
      await this.posting.postExpense(id, user);
    } catch (err) {
      // Approval stands; the reconciliation job posts anything that failed here.
      this.logger.error(`Posting approved expense ${id} failed: ${(err as Error).message}`);
    }
    return this.get(user, id);
  }

  async reject(user: AuthUser, id: string, reason: string) {
    const e = await this.load(user, id);
    const res = await this.prisma.expense.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'REJECTED', approvedByUserId: user.id, decidedAt: new Date(), rejectionReason: reason } });
    if (!res.count) throw new ConflictException({ code: 'INVALID_STATE', message: `Only submitted expenses can be rejected (this one is ${e.status}).` });
    await this.audit.log({ actor: user, action: 'EXPENSE_REJECTED', entityType: 'Expense', entityId: id, ownerId: e.ownerId, before: { status: 'SUBMITTED' }, after: { status: 'REJECTED' }, reason });
    return view(await this.load(user, id));
  }
}
