import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Min,
} from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

export enum TripSort {
  PRICE = 'price',
  DEPARTURE = 'departure',
  DURATION = 'duration',
}

const toBool = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : undefined);

export class SearchTripsQuery {
  @IsString() @IsNotEmpty() from: string;
  @IsString() @IsNotEmpty() to: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' }) date: string;
  @IsOptional() @Transform(toBool) @IsBoolean() isAc?: boolean;
  @IsOptional() @IsEnum({ SLEEPER: 'SLEEPER', SEATER: 'SEATER' }) busType?: 'SLEEPER' | 'SEATER';
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value))
  @IsString({ each: true }) slots?: string[];
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) minPrice?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxPrice?: number;
  @IsOptional() @IsEnum(TripSort) sort?: TripSort;
}

export class CreateTripDto {
  @IsUUID() busId: string;
  @IsUUID() routeId: string;
  /** ISO-8601 with offset, e.g. 2026-12-25T21:00:00+05:30 */
  @IsDateString() departureTime: string;
  @IsDateString() arrivalTime: string;
  @Type(() => Number) @IsNumber() @Min(0) seaterFare: number;
  @Type(() => Number) @IsNumber() @Min(0) sleeperSingleFare: number;
  @Type(() => Number) @IsNumber() @Min(0) sleeperDoubleFare: number;
  @IsOptional() @IsUUID() driverId?: string;
  @IsOptional() @IsUUID() conductorId?: string;
}

export class UpdateTripDto {
  @IsOptional() @IsDateString() departureTime?: string;
  @IsOptional() @IsDateString() arrivalTime?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) seaterFare?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) sleeperSingleFare?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) sleeperDoubleFare?: number;
  @IsOptional() @IsUUID() driverId?: string | null;
  @IsOptional() @IsUUID() conductorId?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class AdminTripsQuery extends PaginationQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date?: string;
  @IsOptional() @IsUUID() routeId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() upcomingOnly?: boolean;
}
