import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma, RefundRequest } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, isPlatformUser, ownerFilter } from '../common/owner-scope';
import { fromPaise, toPaise } from '../common/utils';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRefundRequestDto, RefundRequestQuery } from './dto/payments.dto';
import { RefundsService } from './refunds.service';

/**
 * Full / partial / goodwill refunds outside the automatic cancellation slabs.
 * Maker-checker: whoever requests cannot approve (unless the platform's self-approval switch is on for development), approval is a
 * platform-finance decision, and nothing moves until it is approved. The amount is re-checked against the refundable balance when
 * the refund is issued, so two requests can never refund more than was paid.
 */
@Injectable()
export class RefundRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly refunds: RefundsService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
  ) {}

  private view(r: RefundRequest & { booking?: { pnr: string } | null; refund?: { status: string } | null }) {
    return {
      id: r.id, bookingId: r.bookingId, pnr: r.booking?.pnr ?? null, paymentId: r.paymentId, ownerId: r.ownerId, amount: toPaise(r.amount) / 100,
      reason: r.reason, status: r.status, requestedByUserId: r.requestedByUserId, decidedByUserId: r.decidedByUserId, decidedAt: r.decidedAt,
      decisionNote: r.decisionNote, refundId: r.refundId, refundStatus: r.refund?.status ?? null, createdAt: r.createdAt,
    };
  }

  private include = { booking: { select: { pnr: true } }, refund: { select: { status: true } } } as const;

  private async load(user: AuthUser, id: string) {
    const r = await this.prisma.refundRequest.findUnique({ where: { id }, include: this.include });
    if (!r) throw new NotFoundException('Refund request not found');
    try {
      assertOwnerAccess(user, r.ownerId);
    } catch {
      throw new NotFoundException('Refund request not found');
    }
    return r;
  }

  async create(user: AuthUser, dto: CreateRefundRequestDto) {
    const booking = await this.prisma.booking.findUnique({ where: { id: dto.bookingId }, select: { id: true, ownerId: true, status: true, pnr: true } });
    if (!booking) throw new NotFoundException('Booking not found');
    try {
      assertOwnerAccess(user, booking.ownerId); // an owner user can only ask for refunds of their own bookings
    } catch {
      throw new NotFoundException('Booking not found');
    }
    const payment = await this.prisma.payment.findFirst({ where: { bookingId: booking.id, status: { in: ['SUCCESS', 'REFUNDED'] } }, orderBy: { paidAt: 'desc' } });
    if (!payment) throw new ConflictException({ code: 'NO_PAYMENT_TO_REFUND', message: 'This booking has no successful payment to refund.' });
    const amountPaise = toPaise(dto.amount);
    const { refundablePaise } = await this.refunds.refundable(payment.id);
    const reserved = await this.prisma.refundRequest.aggregate({ where: { paymentId: payment.id, status: 'PENDING_APPROVAL' }, _sum: { amount: true } });
    const available = refundablePaise - toPaise(reserved._sum.amount ?? 0);
    if (amountPaise > available) {
      throw new UnprocessableEntityException({
        code: 'REFUND_EXCEEDS_REFUNDABLE',
        message: `Only ${fromPaise(Math.max(0, available))} ${payment.currency} can still be refunded for this booking (requested ${dto.amount}).`,
        details: { refundable: fromPaise(Math.max(0, available)), requested: dto.amount },
      });
    }
    const r = await this.prisma.refundRequest.create({
      data: { bookingId: booking.id, paymentId: payment.id, ownerId: booking.ownerId, amount: dto.amount, reason: dto.reason, requestedByUserId: user.id },
      include: this.include,
    });
    await this.audit.log({ actor: user, action: 'REFUND_REQUESTED', entityType: 'RefundRequest', entityId: r.id, ownerId: booking.ownerId, after: { bookingId: booking.id, pnr: booking.pnr, amount: dto.amount }, reason: dto.reason });
    return this.view(r);
  }

  async approve(user: AuthUser, id: string, note?: string) {
    if (!isPlatformUser(user)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Refund requests are approved by platform finance.' });
    const req = await this.load(user, id);
    await this.engine.assertIndependentApprover(req.requestedByUserId, user.id, 'refund request');
    // Claim first: only one approval (or rejection) can win; a failure below puts the request back.
    const claim = await this.prisma.refundRequest.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: { status: 'PROCESSED', decidedByUserId: user.id, decidedAt: new Date(), decisionNote: note ?? null } });
    if (!claim.count) throw new ConflictException({ code: 'INVALID_STATE', message: `This request is already ${req.status.toLowerCase().replace('_', ' ')}.` });
    let refund;
    try {
      refund = await this.refunds.issue({ paymentId: req.paymentId, amountPaise: toPaise(req.amount), reason: `${req.reason} (refund request ${id})`, key: `request:${id}`, actor: user, calculation: { source: 'REFUND_REQUEST', requestId: id } });
    } catch (e) {
      await this.prisma.refundRequest.update({ where: { id }, data: { status: 'PENDING_APPROVAL', decidedByUserId: null, decidedAt: null, decisionNote: null } });
      throw e;
    }
    await this.prisma.refundRequest.update({ where: { id }, data: { refundId: refund?.id ?? null, status: refund?.status === 'FAILED' ? 'FAILED' : 'PROCESSED' } });
    await this.audit.log({ actor: user, action: 'REFUND_REQUEST_APPROVED', entityType: 'RefundRequest', entityId: id, ownerId: req.ownerId, after: { refundId: refund?.id, refundStatus: refund?.status, amount: req.amount.toNumber() }, reason: note });
    return this.view(await this.load(user, id));
  }

  async reject(user: AuthUser, id: string, note: string) {
    if (!isPlatformUser(user)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Refund requests are decided by platform finance.' });
    const req = await this.load(user, id);
    const res = await this.prisma.refundRequest.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: { status: 'REJECTED', decidedByUserId: user.id, decidedAt: new Date(), decisionNote: note } });
    if (!res.count) throw new ConflictException({ code: 'INVALID_STATE', message: `This request is already ${req.status.toLowerCase().replace('_', ' ')}.` });
    await this.audit.log({ actor: user, action: 'REFUND_REQUEST_REJECTED', entityType: 'RefundRequest', entityId: id, ownerId: req.ownerId, reason: note });
    return this.view(await this.load(user, id));
  }

  /** The requester withdraws their own pending request. */
  async cancel(user: AuthUser, id: string) {
    const req = await this.load(user, id);
    if (req.requestedByUserId !== user.id) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the requester can withdraw a refund request.' });
    const res = await this.prisma.refundRequest.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: { status: 'CANCELLED', decidedByUserId: null, decidedAt: new Date() } });
    if (!res.count) throw new ConflictException({ code: 'INVALID_STATE', message: 'Only a pending request can be withdrawn.' });
    await this.audit.log({ actor: user, action: 'REFUND_REQUEST_CANCELLED', entityType: 'RefundRequest', entityId: id, ownerId: req.ownerId });
    return this.view(await this.load(user, id));
  }

  /** Retries the gateway refund of an approved request whose refund failed. */
  async retry(user: AuthUser, id: string) {
    const req = await this.load(user, id);
    if (req.status !== 'FAILED' || !req.refundId) throw new ConflictException({ code: 'INVALID_STATE', message: 'Only an approved request whose refund failed can be retried.' });
    const refund = await this.refunds.retry(req.refundId, user);
    await this.prisma.refundRequest.update({ where: { id }, data: { status: refund.status === 'FAILED' ? 'FAILED' : 'PROCESSED' } });
    return this.view(await this.load(user, id));
  }

  async list(user: AuthUser, q: RefundRequestQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const where: Prisma.RefundRequestWhereInput = { ...(ownerId ? { ownerId } : {}), ...(q.bookingId ? { bookingId: q.bookingId } : {}), ...(q.status ? { status: q.status } : {}) };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.refundRequest.findMany({ where, include: this.include, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.refundRequest.count({ where }),
    ]);
    return paginate(rows.map((r) => this.view(r)), total, page, pageSize);
  }

  async get(user: AuthUser, id: string) {
    return this.view(await this.load(user, id));
  }
}
