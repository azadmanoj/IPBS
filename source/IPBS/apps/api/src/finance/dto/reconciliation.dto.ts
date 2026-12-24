import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

export const EXCEPTION_STATUSES = ['OPEN', 'ADJUSTMENT_PENDING', 'RESOLVED', 'WAIVED'] as const;
export const ADJUSTMENT_STATUSES = ['PENDING_APPROVAL', 'POSTED', 'REJECTED'] as const;

export class ExceptionQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsIn(EXCEPTION_STATUSES) status?: (typeof EXCEPTION_STATUSES)[number];
  @IsOptional() @IsString() @MaxLength(60) kind?: string;
  @IsOptional() @IsIn(['HIGH', 'MEDIUM', 'LOW']) severity?: 'HIGH' | 'MEDIUM' | 'LOW';
  @IsOptional() @IsIn(['json', 'csv', 'xlsx']) format?: 'json' | 'csv' | 'xlsx';
}

export class AdjustmentRequestQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsIn(ADJUSTMENT_STATUSES) status?: (typeof ADJUSTMENT_STATUSES)[number];
}

export class ScanDto {
  @IsOptional() @IsUUID() ownerId?: string;
  /** Also compare recent successful payments with the gateway's own records. */
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() provider?: boolean;
}

export class AdjustmentRequestDto {
  /** Optional link to the reconciliation exception this adjustment answers. */
  @IsOptional() @IsUUID() exceptionId?: string;
  /** Required unless the exception names an owner. */
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() bookingId?: string;
  @IsIn(['CREDIT_OWNER', 'DEBIT_OWNER']) direction!: 'CREDIT_OWNER' | 'DEBIT_OWNER';
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100_000_000) amount!: number;
  @IsString() @MinLength(10) @MaxLength(500) reason!: string;
}

export class AdjustmentDecisionDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(500) note?: string;
}

export class AdjustmentRejectDto {
  @IsString() @MinLength(3) @MaxLength(500) note!: string;
}

export class WaiveExceptionDto {
  @IsString() @MinLength(10) @MaxLength(500) note!: string;
}
