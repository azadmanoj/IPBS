import { Gender, PaymentKind, PaymentMethod } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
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

const NAME_RULE = /^[A-Za-z][A-Za-z .'-]*$/;
const mobileMsg = { message: 'Enter a valid 10-digit mobile number' };

export const OFFLINE_SOURCES = ['ADMIN', 'OFFLINE', 'WALK_IN', 'AGENT'] as const;
export type OfflineSource = (typeof OFFLINE_SOURCES)[number];

export class OfflinePassengerDto {
  /** Optional: when omitted, passengers are matched to `seatIds` by position. */
  @IsOptional() @IsUUID() seatId?: string;
  @IsString() @MinLength(2) @MaxLength(60) @Matches(NAME_RULE, { message: 'Enter a valid name' }) name: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(130) age: number;
  @IsEnum(Gender) gender: Gender;
  @IsOptional() @Matches(MOBILE_RULE, mobileMsg) mobile?: string;
  @IsOptional() @IsEmail() email?: string;
}

export class OfflineContactDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @Matches(MOBILE_RULE, mobileMsg) phone: string;
  @IsOptional() @IsEmail() email?: string;
}

export class RecordPaymentBodyDto {
  @IsEnum(PaymentMethod) method: PaymentMethod;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount: number;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  @IsOptional() @IsIn([PaymentKind.FULL, PaymentKind.PARTIAL]) kind?: PaymentKind;
}

export class CreateOfflineBookingDto {
  @IsUUID() tripId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ArrayUnique() @IsUUID('all', { each: true }) seatIds: string[];
  @IsUUID() boardingPointId: string;
  @IsUUID() droppingPointId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => OfflinePassengerDto)
  passengers: OfflinePassengerDto[];
  @ValidateNested() @Type(() => OfflineContactDto) contact: OfflineContactDto;
  @IsIn(OFFLINE_SOURCES) source: OfflineSource;
  @IsOptional() @IsString() @MaxLength(30) couponCode?: string;
  @IsOptional() @IsUUID() agentUserId?: string;
  @ValidateNested() @Type(() => RecordPaymentBodyDto) payment: RecordPaymentBodyDto;
}

export class RecordBalancePaymentDto {
  @IsEnum(PaymentMethod) method: PaymentMethod;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount: number;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  /** Unique per booking; a retry with the same key never records a second payment. */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(64) @Matches(/^[\w.:-]+$/, { message: 'Use letters, digits and . _ : -' }) idempotencyKey?: string;
}

export class PassengerChangeDto {
  @IsUUID() passengerId: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) @Matches(NAME_RULE, { message: 'Enter a valid name' }) name?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(130) age?: number;
  @IsOptional() @IsEnum(Gender) gender?: Gender;
  @IsOptional() @Matches(MOBILE_RULE, mobileMsg) mobile?: string;
  @IsOptional() @IsEmail() email?: string;
}

export class UpdatePassengersDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => PassengerChangeDto)
  passengers: PassengerChangeDto[];
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
}

export class UpdateContactDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @Matches(MOBILE_RULE, mobileMsg) phone?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
}

export class VerifyTicketBodyDto {
  @IsString() @MinLength(4) @MaxLength(20) pnr: string;
}

export class ManifestQuery {
  @IsOptional() @IsIn(['json', 'csv']) format?: 'json' | 'csv';
}
