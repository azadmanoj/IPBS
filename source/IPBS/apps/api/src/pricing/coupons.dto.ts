import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDate, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQuery } from '../common/dto/pagination';

export enum DiscountTypeDto { PERCENT = 'PERCENT', FLAT = 'FLAT' }
export enum FundingDto { PLATFORM = 'PLATFORM', OWNER = 'OWNER' }

const toBool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

export class CreateCouponDto {
  @IsString() @Matches(/^[A-Z0-9][A-Z0-9_-]{2,29}$/, { message: 'Code must be 3-30 characters: capital letters, digits, - or _' }) code!: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsEnum(DiscountTypeDto) discountType!: DiscountTypeDto;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) value!: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) maxDiscount?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) minAmount?: number;
  @IsOptional() @Type(() => Date) @IsDate() validFrom?: Date;
  @IsOptional() @Type(() => Date) @IsDate() validTo?: Date;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) usageLimit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) perUserLimit?: number;
  /** Platform users may bind a coupon to one owner and one route; owner users are always bound to themselves. */
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() routeId?: string;
  @IsOptional() @IsEnum(FundingDto) fundedBy?: FundingDto;
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

export class UpdateCouponDto {
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) value?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) maxDiscount?: number | null;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) minAmount?: number | null;
  @IsOptional() @Type(() => Date) @IsDate() validFrom?: Date | null;
  @IsOptional() @Type(() => Date) @IsDate() validTo?: Date | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) usageLimit?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) perUserLimit?: number | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

export class ListCouponsQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(60) q?: string;
}
