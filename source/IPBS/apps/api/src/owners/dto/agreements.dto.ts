import { AgreementComponentType, AgreementScope, AgreementStatus, CalculationBasis, PaymentFrequency, RefundTreatment } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsDefined, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export const SETTLEMENT_FREQUENCIES = ['DAILY', 'WEEKLY', 'FORTNIGHTLY', 'MONTHLY', 'QUARTERLY'] as const;

export class SettlementTermsDto {
  @IsIn(SETTLEMENT_FREQUENCIES as unknown as string[]) frequency!: (typeof SETTLEMENT_FREQUENCIES)[number];
  /** Days earnings are held before they can be settled. */
  @IsInt() @Min(0) @Max(120) holdDays!: number;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) minimumPayout!: number;
  /** Days after the settlement date by which the owner is paid. */
  @IsInt() @Min(0) @Max(365) paymentTermsDays!: number;
  /** Charge approved owner expenses against the settlement (otherwise they stay in the owner's own books). */
  @IsOptional() @IsBoolean() deductExpenses?: boolean;
}

export class AgreementComponentDto {
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) label!: string;
  @IsEnum(AgreementComponentType) type!: AgreementComponentType;
  /** What the rate applies to. Always explicit – never guessed. */
  @IsEnum(CalculationBasis) basis!: CalculationBasis;
  /** Percentage (0–100, up to 4 decimals) for percentage / share components. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100) rate?: number;
  /** Fixed amount (up to 2 decimals) for fixed / subscription / registration components. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) minAmount?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) maxAmount?: number;
  /** Tax codes (from the `tax.rules` configuration) charged on top of this component. */
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) taxCodes?: string[];
  @IsEnum(PaymentFrequency) frequency!: PaymentFrequency;
  /** What happens to this component when a booking is refunded. Always explicit. */
  @IsEnum(RefundTreatment) refundTreatment!: RefundTreatment;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

export class AgreementTermsDto {
  /** ISO date (`2027-01-01`, start of day in the business timezone) or full ISO instant. */
  @IsDateString() effectiveFrom!: string;
  @IsOptional() @IsDateString() effectiveTo?: string;
  /** Required: settlement frequency, hold days, minimum payout and payment terms are never assumed. */
  @IsDefined() @ValidateNested() @Type(() => SettlementTermsDto) settlementTerms!: SettlementTermsDto;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => AgreementComponentDto) components!: AgreementComponentDto[];
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  /** Why this agreement / version is being created. */
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class CreateAgreementDto extends AgreementTermsDto {
  @IsUUID() ownerId!: string;
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(160) name!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  /** What the agreement covers. Explicit: OWNER (all of the owner's operations), ROUTE, BUS or TRIP. */
  @IsEnum(AgreementScope) scopeType!: AgreementScope;
  @IsOptional() @IsUUID() routeId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsUUID() tripId?: string;
}

export class CreateVersionDto extends AgreementTermsDto {}

export class UpdateVersionDto {
  @IsOptional() @IsDateString() effectiveFrom?: string;
  /** Send `null` to remove the end date. */
  @IsOptional() @IsDateString() effectiveTo?: string | null;
  @IsOptional() @ValidateNested() @Type(() => SettlementTermsDto) settlementTerms?: SettlementTermsDto;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => AgreementComponentDto) components?: AgreementComponentDto[];
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(500) reason?: string;
}

export class TerminateAgreementDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
  /** When the agreement ends (defaults to now). */
  @IsOptional() @IsDateString() effectiveTo?: string;
}

export class AgreementListQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsEnum(AgreementStatus) status?: AgreementStatus;
  @IsOptional() @IsEnum(AgreementScope) scopeType?: AgreementScope;
  /** Searches agreement name, description and owner name. */
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) q?: string;
  /** Only agreements with a version in force at this instant. */
  @IsOptional() @IsDateString() effectiveOn?: string;
}

export class ResolveAgreementQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsUUID() routeId?: string;
  /** Instant to resolve for (default: now). */
  @IsOptional() @IsDateString() at?: string;
}

/** Multipart form: every field arrives as a string. */
export class CreateAgreementDocumentDto {
  @IsString() @MinLength(2) @MaxLength(40) type!: string;
  @IsOptional() @IsUUID() versionId?: string;
}
