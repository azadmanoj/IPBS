import { Gender } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsNumber,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { MOBILE_RULE } from '../../auth/dto/auth.dto';

export class PassengerDto {
  @IsUUID() seatId: string;
  @IsString() @MinLength(2) @MaxLength(60) @Matches(/^[A-Za-z][A-Za-z .'-]*$/, { message: 'Enter a valid name' }) name: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(110) age: number;
  @IsEnum(Gender) gender: Gender;
  @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit mobile number' }) mobile: string;
  @IsEmail() email: string;
}

export class CreateBookingDto {
  @IsUUID() tripId: string;
  @IsUUID() boardingPointId: string;
  @IsUUID() droppingPointId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => PassengerDto)
  passengers: PassengerDto[];
  @IsString() @MinLength(2) @MaxLength(60) contactName: string;
  @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit mobile number' }) contactPhone: string;
  @IsEmail() contactEmail: string;
  @IsOptional() @IsString() @MaxLength(30) couponCode?: string;
  @IsOptional() @IsString() @MaxLength(64) idempotencyKey?: string;
  /** The total the customer was shown. A different current price is refused (409 PRICE_CHANGED) rather than silently charged. */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) expectedTotal?: number;
}

export class QuoteDto {
  @IsUUID() tripId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsUUID('all', { each: true }) seatIds: string[];
  @IsOptional() @IsString() @MaxLength(30) couponCode?: string;
  /** Pricing rules can depend on the boarding / dropping point, so the quote needs them to match the booking price. */
  @IsOptional() @IsUUID() boardingPointId?: string;
  @IsOptional() @IsUUID() droppingPointId?: string;
}

export class CancelBookingDto {
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
}

export class AdminCancelDto {
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
  /** Override the policy refund percentage (0–100). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) refundPercent?: number;
}

export class MyBookingsQuery {
  @IsOptional() @IsIn(['upcoming', 'completed', 'cancelled']) tab?: 'upcoming' | 'completed' | 'cancelled';
}

export class VerifyTicketQuery {
  @IsString() @IsNotEmpty() pnr: string;
  @IsString() @IsNotEmpty() sig: string;
}
