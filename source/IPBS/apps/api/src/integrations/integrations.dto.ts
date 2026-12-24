import { IntegrationType } from '@prisma/client';
import { IsEnum, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export class ReasonDto {
  @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class IntegrationListQuery {
  @IsOptional() @IsEnum(IntegrationType) type?: IntegrationType;
  @IsOptional() @IsUUID() ownerId?: string;
}

export class UpdateSettingsDto extends ReasonDto {
  @IsObject() settings: Record<string, unknown>;
}

export class CreateProviderDto extends ReasonDto {
  @IsEnum(IntegrationType) type: IntegrationType;
  @Matches(/^[a-z][a-z0-9_-]{1,40}$/) providerKey: string;
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @IsObject() settings?: Record<string, unknown>;
  /** Platform users only; owner users always create providers for their own owner. */
  @IsOptional() @IsUUID() ownerId?: string;
}

export class AccountingExportDto {
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsUUID() ownerId?: string;
}
