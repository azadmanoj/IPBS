import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

const STATUSES = ['PENDING', 'CONFIRMED', 'CANCELLATION_REQUESTED', 'CANCELLED', 'COMPLETED', 'EXPIRED', 'FAILED'];

export class AdminBookingsQuery extends PaginationQuery {
  @IsOptional() @IsString() @MaxLength(20) @Transform(({ value }) => String(value).trim()) pnr?: string;
  @IsOptional() @IsString() @MaxLength(60) @Transform(({ value }) => String(value).trim()) passenger?: string;
  @IsOptional() @IsEnum(Object.fromEntries(STATUSES.map((s) => [s, s]))) status?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'journeyDate must be YYYY-MM-DD' }) journeyDate?: string;
  @IsOptional() @IsEnum({ SUCCESS: 'SUCCESS', FAILED: 'FAILED', CREATED: 'CREATED', REFUNDED: 'REFUNDED' }) paymentStatus?: string;
}
