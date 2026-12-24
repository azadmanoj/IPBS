import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FinancialPostingKind, FinancialPostingStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { paginate, PaginationQuery } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { PrismaService } from '../prisma/prisma.service';
import { FinalizationService } from './finalization.service';
import { LegacyReconciliationService } from './legacy-reconciliation.service';
import { ProfitShareBilling } from './profit-share-billing.service';

const bool = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value);

class PostingQuery extends PaginationQuery {
  @IsOptional() @IsEnum(FinancialPostingStatus) status?: FinancialPostingStatus;
  @IsOptional() @IsEnum(FinancialPostingKind) kind?: FinancialPostingKind;
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() bookingId?: string;
}

class LegacyReportQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5000) limit?: number;
}

class ReleaseLegacyDto {
  @IsUUID() ownerId!: string;
  /** Only bookings confirmed on/after this date (YYYY-MM-DD). */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @IsOptional() @IsInt() @Min(1) @Max(500) limit?: number;
  /** Default true: report what would happen without changing anything. */
  @IsOptional() @Transform(bool) @IsBoolean() dryRun?: boolean;
  @IsOptional() @Transform(bool) @IsBoolean() confirm?: boolean;
  @IsOptional() @IsString() @MinLength(10) reason?: string;
}

/** Financial-finalisation status of payments and refunds (distinct from booking and payment status), exceptions and the legacy process. */
@ApiTags('Finance')
@ApiBearerAuth()
@Controller({ path: 'admin/finance', version: '1' })
export class FinalizationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly finalization: FinalizationService,
    private readonly legacy: LegacyReconciliationService,
    private readonly profitShare: ProfitShareBilling,
  ) {}

  @Get('postings')
  @RequirePermissions('finance.view')
  @ApiOperation({ summary: 'Finalisation status of money events. Filter status=FAILED for recoverable exceptions' })
  async list(@CurrentUser() user: AuthUser, @Query() q: PostingQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const where = { ...(ownerId ? { ownerId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.kind ? { kind: q.kind } : {}), ...(q.bookingId ? { bookingId: q.bookingId } : {}) };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.financialPosting.findMany({ where, orderBy: { updatedAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, include: { booking: { select: { pnr: true } } } }),
      this.prisma.financialPosting.count({ where }),
    ]);
    return paginate(rows.map(({ booking, ...r }) => ({ ...r, pnr: booking?.pnr ?? null })), total, page, pageSize);
  }

  @Post('postings/:id/retry')
  @HttpCode(200)
  @RequirePermissions('finance.settings')
  @ApiOperation({ summary: 'Retry a FAILED posting now (idempotent; never touches the payment)' })
  async retry(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.prisma.financialPosting.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Posting not found');
    assertOwnerAccess(user, row.ownerId);
    if (row.status === 'LEGACY') return { id, status: 'LEGACY', message: 'Legacy records are released through POST /admin/finance/legacy/release.' };
    if (row.kind === 'COLLECTION' && row.paymentId) return { id, ...(await this.finalization.finalizeCollection(row.paymentId, { force: true })) };
    if (row.kind === 'REFUND' && row.refundId) return { id, ...(await this.finalization.finalizeRefund(row.refundId, { force: true })) };
    await this.profitShare.run(new Date(), { force: true });
    const after = await this.prisma.financialPosting.findUniqueOrThrow({ where: { id } });
    return { id, status: after.status, failureCode: after.failureCode, failureMessage: after.failureMessage };
  }

  @Get('reconciliation/legacy')
  @RequirePermissions('finance.view')
  @ApiOperation({ summary: 'Dry-run report of legacy (pre-finalisation) money events and what the approved agreements would charge. Writes nothing' })
  legacyReport(@CurrentUser() user: AuthUser, @Query() q: LegacyReportQuery) {
    return this.legacy.report(user, q);
  }

  @Post('legacy/release')
  @HttpCode(200)
  @RequirePermissions('finance.settings')
  @ApiOperation({ summary: 'Controlled release of one owner\'s legacy records into posting (dryRun by default; needs confirm=true and a reason)' })
  release(@CurrentUser() user: AuthUser, @Body() dto: ReleaseLegacyDto) {
    return this.legacy.release(user, dto);
  }
}
