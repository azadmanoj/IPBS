import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { MOBILE_RULE, PASSWORD_RULE } from '../../auth/dto/auth.dto';

export class UpdateProfileDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone?: string;
}

export class ChangePasswordDto {
  @IsString() @IsNotEmpty() currentPassword: string;
  @Matches(PASSWORD_RULE, { message: 'Password must be 8-64 characters with at least one letter and one number' })
  newPassword: string;
}
