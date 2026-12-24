import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class DateRangeQuery {
  @IsOptional() @Matches(DATE, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @IsOptional() @Matches(DATE, { message: 'to must be YYYY-MM-DD' }) to?: string;
  @IsOptional() @IsIn(['json', 'csv', 'xlsx']) format?: 'json' | 'csv' | 'xlsx';
  /** Platform users may filter by owner; owner users are always forced to their own. */
  @IsOptional() @IsUUID() ownerId?: string;
}

export class MonthlyQuery {
  @IsOptional() @Transform(({ value }) => parseInt(value, 10)) @IsInt() @Min(2020) @Max(2100) year?: number;
  @IsOptional() @IsIn(['json', 'csv', 'xlsx']) format?: 'json' | 'csv' | 'xlsx';
  @IsOptional() @IsUUID() ownerId?: string;
}

export class PaymentsReportQuery extends DateRangeQuery {
  @IsOptional() @IsEnum({ CREATED: 'CREATED', SUCCESS: 'SUCCESS', FAILED: 'FAILED', REFUNDED: 'REFUNDED' })
  status?: 'CREATED' | 'SUCCESS' | 'FAILED' | 'REFUNDED';
}

/** Filters shared by the financial reports; owner users are always forced to their own owner. */
export class FinancialReportQuery extends DateRangeQuery {
  @IsOptional() @IsUUID() routeId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsIn(['day', 'week', 'month']) granularity?: 'day' | 'week' | 'month';
  @IsOptional() @IsIn(['owner', 'bus', 'route']) groupBy?: 'owner' | 'bus' | 'route';
}
