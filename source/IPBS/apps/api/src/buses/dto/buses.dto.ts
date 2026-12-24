import { BusType, Deck, SeatType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MOBILE_RULE } from '../../auth/dto/auth.dto';

export class CreateBusDto {
  @IsString() @Matches(/^[A-Z0-9][A-Z0-9 -]{3,19}$/i, { message: 'Enter a valid registration number' })
  registrationNumber: string;
  @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @IsEnum(BusType) busType: BusType;
  @IsBoolean() isAc: boolean;
  @IsUUID() seatLayoutId: string;
  /** Platform users must choose the owner; owner users are always bound to their own owner. */
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) amenities?: string[];
}

export class UpdateBusDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @IsEnum(BusType) busType?: BusType;
  @IsOptional() @IsBoolean() isAc?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) amenities?: string[];
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class SeatSpecDto {
  @IsString() @IsNotEmpty() @MaxLength(10) seatNumber: string;
  @IsEnum(Deck) deck: Deck;
  @IsEnum(SeatType) seatType: SeatType;
  @Type(() => Number) @IsInt() @Min(0) @Max(30) rowIndex: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(10) colIndex: number;
  /** Seat category used by pricing rules (e.g. WINDOW, PREMIUM). */
  @IsOptional() @IsString() @MaxLength(30) category?: string;
}

export class CreateSeatLayoutDto {
  @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(30) rows: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(10) columns: number;
  @IsOptional() @IsUUID() ownerId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(120) @ValidateNested({ each: true }) @Type(() => SeatSpecDto)
  seats: SeatSpecDto[];
}

export class CreateStaffDto {
  @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone: string;
  @IsOptional() @IsString() @MaxLength(30) licenseNumber?: string;
  @IsOptional() @IsUUID() ownerId?: string;
}

export class UpdateStaffDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @Matches(MOBILE_RULE) phone?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
