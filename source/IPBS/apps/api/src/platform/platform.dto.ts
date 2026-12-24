import { Transform, Type } from 'class-transformer';
import { Allow, IsBoolean, IsDate, IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PaginationQuery } from '../common/dto/pagination';

export enum ConfigScopeDto {
  GLOBAL = 'GLOBAL',
  OWNER = 'OWNER',
  ROUTE = 'ROUTE',
  BUS = 'BUS',
  TRIP = 'TRIP',
}

export class ProposeConfigDto {
  @IsString() @IsNotEmpty() key: string;
  @IsEnum(ConfigScopeDto) scopeType: ConfigScopeDto;
  @IsOptional() @IsUUID() scopeId?: string;
  /** Validated against the catalog schema for the key. */
  @Allow() value?: unknown;
  @IsOptional() @IsBoolean() inherit?: boolean;
  @IsOptional() @IsBoolean() allowOverride?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @Type(() => Date) @IsDate() effectiveFrom?: Date;
  @IsOptional() @Type(() => Date) @IsDate() effectiveTo?: Date;
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class ConfigListQuery {
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() key?: string;
  @IsOptional() @IsEnum(ConfigScopeDto) scopeType?: ConfigScopeDto;
  @IsOptional() @IsUUID() scopeId?: string;
}

export class EffectiveConfigQuery {
  @IsString() @IsNotEmpty() key: string;
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() routeId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsUUID() tripId?: string;
}

export class DecisionDto {
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class SetActiveDto {
  @IsBoolean() isActive: boolean;
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class AuditQuery extends PaginationQuery {
  @IsOptional() @IsString() entityType?: string;
  @IsOptional() @IsString() action?: string;
  @IsOptional() @IsUUID() actorUserId?: string;
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsString() entityId?: string;
  @IsOptional() @Transform(({ value }) => (value ? new Date(value) : undefined)) @IsDate() from?: Date;
  @IsOptional() @Transform(({ value }) => (value ? new Date(value) : undefined)) @IsDate() to?: Date;
}

export class DeleteRoleDto {
  @IsString() @IsNotEmpty() @MaxLength(200) reason: string;
}
