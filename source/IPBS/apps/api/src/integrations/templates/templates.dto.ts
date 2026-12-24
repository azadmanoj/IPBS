import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

const CHANNELS = ['IN_APP', 'EMAIL', 'SMS', 'PUSH'] as const;
const LOCALE = /^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})?$/;
const CODE = /^[a-z][a-z0-9_]{1,63}$/;
const bool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

export class TemplateListQuery extends PaginationQuery {
  @IsOptional() @IsString() code?: string;
  @IsOptional() @IsIn(CHANNELS) channel?: (typeof CHANNELS)[number];
  @IsOptional() @IsString() locale?: string;
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @Transform(bool) @IsBoolean() isActive?: boolean;
}

export class CreateTemplateDto {
  @Matches(CODE, { message: 'code must be lower_snake_case' }) code: string;
  @IsIn(CHANNELS) channel: (typeof CHANNELS)[number];
  @Matches(LOCALE, { message: 'locale must look like "en" or "en-IN"' }) locale: string;
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @MinLength(1) @MaxLength(5000) body: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** Platform users only; owner users always create their own override. */
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class UpdateTemplateDto {
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(5000) body?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class DeleteTemplateDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class PreviewTemplateDto {
  @IsOptional() @IsIn(CHANNELS) channel?: (typeof CHANNELS)[number];
  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @MaxLength(5000) body: string;
  @IsOptional() @IsObject() variables?: Record<string, unknown>;
}
