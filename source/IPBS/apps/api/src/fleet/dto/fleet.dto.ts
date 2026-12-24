import { BusDocumentType, MaintenanceStatus, StaffAssignmentRole } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

const DATE_RULE = /^\d{4}-\d{2}-\d{2}$/;
const dateMsg = { message: 'Use a YYYY-MM-DD date' };

/** Multipart form: every field arrives as a string. */
export class CreateBusDocumentDto {
  @IsEnum(BusDocumentType) type: BusDocumentType;
  @IsOptional() @IsString() @MaxLength(80) number?: string;
  @IsOptional() @Matches(DATE_RULE, dateMsg) issuedOn?: string;
  @IsOptional() @Matches(DATE_RULE, dateMsg) expiresOn?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class UpdateBusDocumentDto {
  @IsOptional() @IsEnum(BusDocumentType) type?: BusDocumentType;
  @IsOptional() @IsString() @MaxLength(80) number?: string;
  @IsOptional() @Matches(DATE_RULE, dateMsg) issuedOn?: string;
  @IsOptional() @Matches(DATE_RULE, dateMsg) expiresOn?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class CreateMaintenanceDto {
  @IsString() @MinLength(2) @MaxLength(120) title: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @Matches(DATE_RULE, dateMsg) dueOn: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3650) repeatEveryDays?: number;
  @IsOptional() @IsIn([MaintenanceStatus.SCHEDULED, MaintenanceStatus.IN_PROGRESS]) status?: MaintenanceStatus;
}

export class UpdateMaintenanceDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) title?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @Matches(DATE_RULE, dateMsg) dueOn?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3650) repeatEveryDays?: number;
  @IsOptional() @IsIn([MaintenanceStatus.SCHEDULED, MaintenanceStatus.IN_PROGRESS, MaintenanceStatus.CANCELLED]) status?: MaintenanceStatus;
}

export class CompleteMaintenanceDto {
  @Matches(DATE_RULE, dateMsg) completedOn: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) cost?: number;
}

export class MaintenanceQuery {
  @IsOptional() @IsEnum(MaintenanceStatus) status?: MaintenanceStatus;
}

export class FleetAlertsQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsIn(['CRITICAL', 'HIGH', 'MEDIUM']) severity?: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  @IsOptional() @IsUUID() busId?: string;
}

export class FleetSummaryQuery {
  @IsOptional() @IsUUID() ownerId?: string;
}

export class CreateAssignmentDto {
  @IsIn([StaffAssignmentRole.CO_DRIVER, StaffAssignmentRole.HELPER, StaffAssignmentRole.CONDUCTOR])
  role: StaffAssignmentRole;
  @IsOptional() @IsUUID() driverId?: string;
  @IsOptional() @IsUUID() conductorId?: string;
}
