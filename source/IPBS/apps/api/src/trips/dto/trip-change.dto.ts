import { TripChangeKind } from '@prisma/client';
import { IsDateString, IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

export class CreateTripChangeDto {
  @IsEnum(TripChangeKind) kind!: TripChangeKind;
  /** Why the trip has to be cancelled or moved – shown to the platform and to the audit trail. */
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
  /** Required for RESCHEDULE (ISO-8601 with offset). */
  @IsOptional() @IsDateString() newDepartureTime?: string;
  @IsOptional() @IsDateString() newArrivalTime?: string;
}

export class TripChangeQuery extends PaginationQuery {
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED']) status?: 'PENDING' | 'APPROVED' | 'REJECTED';
  @IsOptional() @IsUUID() tripId?: string;
}

export class DecideTripChangeDto {
  /** Required when rejecting. */
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
