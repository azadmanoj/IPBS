import { IsIn, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';
import { DATE_RE } from './expenses.dto';

export const SETTLEMENT_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PAYOUT_PENDING', 'PAID', 'CANCELLED', 'REVERSED'] as const;

export class CreateSettlementDto {
  @IsUUID() ownerId!: string;
  /** Date (YYYY-MM-DD = start of that business day) or ISO instant. Defaults to the period before today, sized by `settlement.frequency`. */
  @IsOptional() @IsISO8601() periodStart?: string;
  /** Date (YYYY-MM-DD = END of that business day) or ISO instant. Defaults to the start of today. */
  @IsOptional() @IsISO8601() periodEnd?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class GenerateSettlementsDto {
  @IsOptional() @IsUUID() ownerId?: string;
}

export class SettlementQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsIn(SETTLEMENT_STATUSES) status?: (typeof SETTLEMENT_STATUSES)[number];
  @IsOptional() @Matches(DATE_RE) from?: string;
  @IsOptional() @Matches(DATE_RE) to?: string;
}

export class InitiatePayoutDto {
  /** One of `settlement.payout_methods`. */
  @IsString() @MinLength(2) @MaxLength(30) method!: string;
}

export class ConfirmPayoutDto {
  /** Bank transfer reference (UTR / transaction id) from the bank statement. Unique across payouts. */
  @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9\-_/]{5,59}$/, { message: 'reference must be 6–60 letters, digits, - _ /' }) reference!: string;
  /** Date the money left the bank (YYYY-MM-DD); defaults to today and cannot be in the future. */
  @IsOptional() @Matches(DATE_RE) paidOn?: string;
}

export class FailPayoutDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class ReversePayoutDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export const STATEMENT_FORMATS = ['json', 'csv', 'xlsx'] as const;

export class StatementFormatQuery {
  @IsOptional() @IsIn(STATEMENT_FORMATS) format?: (typeof STATEMENT_FORMATS)[number];
}

export class CancelSettlementDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}
