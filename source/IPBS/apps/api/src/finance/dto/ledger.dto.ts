import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';
import { DATE_RE } from './expenses.dto';

const KINDS = ['TICKET_COLLECTION', 'REFUND', 'PLATFORM_COMMISSION', 'REGISTRATION_FEE', 'SUBSCRIPTION_FEE', 'EXPENSE', 'INCOME', 'STAFF_PAYMENT', 'SETTLEMENT_PAYOUT', 'ADJUSTMENT', 'REVERSAL'] as const;

export class TransactionQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsUUID() bookingId?: string;
  @IsOptional() @IsIn(KINDS) kind?: (typeof KINDS)[number];
  @IsOptional() @Matches(DATE_RE, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @IsOptional() @Matches(DATE_RE, { message: 'to must be YYYY-MM-DD' }) to?: string;
}

export class OwnerLedgerQuery extends PaginationQuery {
  @IsOptional() @Matches(DATE_RE, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @IsOptional() @Matches(DATE_RE, { message: 'to must be YYYY-MM-DD' }) to?: string;
  @IsOptional() @IsIn(['asc', 'desc']) order?: 'asc' | 'desc';
}

export class StatementQuery {
  @Matches(DATE_RE, { message: 'from must be YYYY-MM-DD' }) from!: string;
  @Matches(DATE_RE, { message: 'to must be YYYY-MM-DD' }) to!: string;
  @IsOptional() @IsIn(['json', 'csv', 'xlsx']) format?: 'json' | 'csv' | 'xlsx';
}

export class CommissionSummaryQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @Matches(DATE_RE, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @IsOptional() @Matches(DATE_RE, { message: 'to must be YYYY-MM-DD' }) to?: string;
}

export class BalancesQuery {
  @IsOptional() @IsUUID() ownerId?: string;
}

export class AdjustmentDto {
  @IsUUID() ownerId!: string;
  @IsEnum({ CREDIT_OWNER: 'CREDIT_OWNER', DEBIT_OWNER: 'DEBIT_OWNER' }) direction!: 'CREDIT_OWNER' | 'DEBIT_OWNER';
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount!: number;
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsUUID() bookingId?: string;
  /** Client key making a retried request post once. */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(100) idempotencyKey?: string;
}

export class ReverseDto {
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
}

export class ReconcileQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @Matches(DATE_RE) from?: string;
  @IsOptional() @Matches(DATE_RE) to?: string;
}
