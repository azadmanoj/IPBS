import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { MOBILE_RULE, PASSWORD_RULE } from '../../auth/dto/auth.dto';

export enum RoleScopeDto {
  PLATFORM = 'PLATFORM',
  OWNER = 'OWNER',
}

export class CreateRoleDto {
  @IsString() @Matches(/^[A-Z][A-Z0-9_]{2,39}$/, { message: 'Role name must be UPPER_SNAKE_CASE (3-40 characters)' }) name: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsEnum(RoleScopeDto) scope: RoleScopeDto;
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) permissionCodes: string[];
  @IsString() @IsNotEmpty() @MaxLength(200) reason: string;
}

export class UpdateRoleDto {
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) permissionCodes?: string[];
  @IsString() @IsNotEmpty() @MaxLength(200) reason: string;
}

export class CreateStaffUserDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsEmail() email: string;
  @IsOptional() @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone?: string;
  @Matches(PASSWORD_RULE, { message: 'Password must be 8-64 characters with at least one letter and one number' }) password: string;
  @IsUUID() roleId: string;
  /** Required when a platform user creates an owner-scoped staff account; forced for owner users. */
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsString() @MaxLength(80) title?: string;
}

export class UpdateStaffUserDto {
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsUUID() roleId?: string;
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @Matches(PASSWORD_RULE, { message: 'Password must be 8-64 characters with at least one letter and one number' }) newPassword?: string;
}
