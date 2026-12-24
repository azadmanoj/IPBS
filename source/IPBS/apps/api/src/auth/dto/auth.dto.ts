import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;
export const MOBILE_RULE = /^[6-9]\d{9}$/;

export class RegisterDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsEmail() email: string;
  @IsOptional() @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone?: string;
  @Matches(PASSWORD_RULE, { message: 'Password must be 8-64 characters with at least one letter and one number' })
  password: string;
}

export class LoginDto {
  @IsEmail() email: string;
  @IsString() @IsNotEmpty() password: string;
}

export class RefreshDto {
  @IsString() @IsNotEmpty() refreshToken: string;
}

export class ForgotPasswordDto {
  @IsEmail() email: string;
}

export class ResetPasswordDto {
  @IsString() @IsNotEmpty() token: string;
  @Matches(PASSWORD_RULE, { message: 'Password must be 8-64 characters with at least one letter and one number' })
  password: string;
}

export class OtpRequestDto {
  @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone: string;
}

export class OtpVerifyDto {
  @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone: string;
  @Matches(/^\d{6}$/, { message: 'OTP must be 6 digits' }) code: string;
}
