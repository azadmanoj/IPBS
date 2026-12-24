import { ScheduleKind } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const ymdMsg = { message: 'Use YYYY-MM-DD' };

export class CreateScheduleDto {
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  @IsUUID() busId!: string;
  @IsUUID() routeId!: string;
  @IsEnum(ScheduleKind) kind!: ScheduleKind;
  /** First day of the pattern (not needed for ONCE / CUSTOM, which use `customDates`). */
  @IsOptional() @Matches(YMD, ymdMsg) startDate?: string;
  /** Last day (inclusive). Open-ended when omitted; trips are generated only up to the configured horizon. */
  @IsOptional() @Matches(YMD, ymdMsg) endDate?: string;
  /** WEEKLY: 0 = Sunday … 6 = Saturday. */
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) daysOfWeek?: number[];
  /** ONCE (exactly one date) and CUSTOM (any list). */
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(366) @Matches(YMD, { each: true, ...ymdMsg }) customDates?: string[];
  /** Departure wall-clock time in the business timezone. */
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Use HH:mm (24 hour)' }) departureTime!: string;
  /** Trip length; an overnight journey is simply a duration that crosses midnight. Defaults to the route's duration. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(30) @Max(7 * 24 * 60) durationMinutes?: number;
  @Type(() => Number) @IsNumber() @Min(0) seaterFare!: number;
  @Type(() => Number) @IsNumber() @Min(0) sleeperSingleFare!: number;
  @Type(() => Number) @IsNumber() @Min(0) sleeperDoubleFare!: number;
  @IsOptional() @IsUUID() driverId?: string;
  @IsOptional() @IsUUID() conductorId?: string;
  /** Validate and report every date without creating anything. */
  @IsOptional() @IsBoolean() dryRun?: boolean;
  /** Create the schedule only, without generating trips yet. */
  @IsOptional() @IsBoolean() generate?: boolean;
}

export class GenerateScheduleDto {
  /** Generate through this date (inclusive); defaults to today + the configured horizon. */
  @IsOptional() @Matches(YMD, ymdMsg) through?: string;
  @IsOptional() @IsBoolean() dryRun?: boolean;
}

export class CancelScheduleDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
  /** Also switch off future generated trips that have no bookings (trips with bookings need a cancellation request). */
  @IsOptional() @IsBoolean() cancelFutureTrips?: boolean;
}

export class DuplicateTripDto {
  @IsArray() @ArrayUnique() @ArrayMaxSize(366) @Matches(YMD, { each: true, ...ymdMsg }) dates!: string[];
  @IsOptional() @IsBoolean() dryRun?: boolean;
}

const toBool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

export class ListSchedulesQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsEnum({ ACTIVE: 'ACTIVE', PAUSED: 'PAUSED', CANCELLED: 'CANCELLED' }) status?: 'ACTIVE' | 'PAUSED' | 'CANCELLED';
  @IsOptional() @Transform(toBool) @IsBoolean() includeCancelled?: boolean;
}
