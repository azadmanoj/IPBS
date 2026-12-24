import { OwnerStatus, OwnerType, VerificationStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { MOBILE_RULE } from '../../auth/dto/auth.dto';
import { PaginationQuery } from '../../common/dto/pagination';

/** Indian tax identifiers (PAN / GSTIN) – the platform's owners are Indian businesses and individuals. */
export const PAN_RULE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const GSTIN_RULE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const IFSC_OR_SWIFT_RULE = /^[A-Za-z0-9]{8,11}$/;
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const bool = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value);

export class ReasonDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class OptionalNoteDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class BankAccountInputDto {
  @IsString() @MinLength(2) @MaxLength(120) accountHolderName!: string;
  @IsString() @MinLength(2) @MaxLength(120) bankName!: string;
  @Transform(trim) @Matches(/^[0-9]{6,24}$/, { message: 'accountNumber must be 6-24 digits' }) accountNumber!: string;
  @Transform(upper) @Matches(IFSC_OR_SWIFT_RULE, { message: 'Enter a valid IFSC / SWIFT code' }) ifscOrSwift!: string;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

/** Optional profile fields shared by registration and update. Everything is validated; nothing is defaulted. */
class OwnerProfileFields {
  @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) contactPerson?: string;
  @IsOptional() @Transform(trim) @IsEmail() @MaxLength(160) email?: string;
  @IsOptional() @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(250) addressLine?: string;
  @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(80) city?: string;
  @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(80) state?: string;
  @IsOptional() @Transform(trim) @Matches(/^[0-9A-Za-z -]{3,12}$/, { message: 'Enter a valid postal code' }) postalCode?: string;
  @IsOptional() @Transform(upper) @Length(2, 2) countryCode?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MinLength(2, { each: true }) @MaxLength(80, { each: true }) operatingLocations?: string[];
  @IsOptional() @Transform(upper) @Matches(PAN_RULE, { message: 'Enter a valid PAN (e.g. ABCDE1234F)' }) pan?: string;
  @IsOptional() @Transform(upper) @Matches(GSTIN_RULE, { message: 'Enter a valid 15-character GSTIN' }) gstin?: string;
  @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(60) registrationNumber?: string;
}

export class CreateOwnerDto extends OwnerProfileFields {
  /** Optional human-readable unique code; generated when omitted. */
  @IsOptional() @Transform(upper) @Matches(/^[A-Z0-9][A-Z0-9-]{2,29}$/, { message: 'code must be 3-30 characters: A-Z, 0-9 and "-"' }) code?: string;
  @IsEnum(OwnerType) type!: OwnerType;
  /** Owner's legal name (the individual, or the registered business). */
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) legalName!: string;
  /** Business / trade name shown to customers. */
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) displayName!: string;
  @IsOptional() @IsString() @MaxLength(2000) internalNotes?: string;
  @IsOptional() @ValidateNested() @Type(() => BankAccountInputDto) bankAccount?: BankAccountInputDto;
}

export class UpdateOwnerDto extends OwnerProfileFields {
  /** Changing the owner type is a sensitive change. */
  @IsOptional() @IsEnum(OwnerType) type?: OwnerType;
  @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) legalName?: string;
  @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) displayName?: string;
  /** Platform users only. */
  @IsOptional() @IsString() @MaxLength(2000) internalNotes?: string;
  /** Why a sensitive field (legal name, type, PAN, GSTIN, registration number) is being changed. */
  @IsOptional() @IsString() @MinLength(3) @MaxLength(500) reason?: string;
}

export class OwnerListQuery extends PaginationQuery {
  /** Searches code, legal/business name, contact person, e-mail, phone and city. */
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsEnum(OwnerStatus) status?: OwnerStatus;
  @IsOptional() @IsEnum(OwnerType) type?: OwnerType;
  @IsOptional() @IsEnum(VerificationStatus) verificationStatus?: VerificationStatus;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(80) state?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use a YYYY-MM-DD date' }) createdFrom?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use a YYYY-MM-DD date' }) createdTo?: string;
  @IsOptional() @IsIn(['createdAt', 'displayName', 'status']) sortBy?: 'createdAt' | 'displayName' | 'status';
  @IsOptional() @IsIn(['asc', 'desc']) order?: 'asc' | 'desc';
}

export class OwnerGetQuery {
  /** Return PAN / GSTIN unmasked (needs `owners.kyc.view`; the reveal is audited). */
  @IsOptional() @Transform(bool) @IsBoolean() revealTaxIds?: boolean;
}

export class ActivityQuery extends PaginationQuery {
  @IsOptional() @IsString() @MaxLength(60) action?: string;
}

export class ContactDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(80) designation?: string;
  @IsOptional() @Transform(trim) @IsEmail() email?: string;
  @IsOptional() @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone?: string;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

export class UpdateContactDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(80) designation?: string;
  @IsOptional() @Transform(trim) @IsEmail() email?: string;
  @IsOptional() @Matches(MOBILE_RULE, { message: 'Enter a valid 10-digit Indian mobile number' }) phone?: string;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

export class AddBankAccountDto extends BankAccountInputDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(500) reason?: string;
}

/** Multipart form: every field arrives as a string. */
export class CreateOwnerDocumentDto {
  @IsString() @MinLength(2) @MaxLength(40) type!: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use a YYYY-MM-DD date' }) expiresOn?: string;
}

export class ChangeRequestQuery extends PaginationQuery {
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED']) status?: 'PENDING' | 'APPROVED' | 'REJECTED';
  @IsOptional() @IsUUID() ownerId?: string;
}
