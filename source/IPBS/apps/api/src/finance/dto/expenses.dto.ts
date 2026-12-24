import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const bool = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value);

export class CreateCategoryDto {
  @IsString() @Matches(/^[A-Z][A-Z0-9_]{1,39}$/, { message: 'code must be UPPER_SNAKE_CASE (2-40 chars)' }) code!: string;
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  @IsEnum({ EXPENSE: 'EXPENSE', INCOME: 'INCOME' }) kind!: 'EXPENSE' | 'INCOME';
  /** Platform users: omit for a platform-wide category. Owner users are always forced to their own owner. */
  @IsOptional() @IsUUID() ownerId?: string;
}

export class UpdateCategoryDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsEnum({ EXPENSE: 'EXPENSE', INCOME: 'INCOME' }) kind?: 'EXPENSE' | 'INCOME';
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CategoryQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsEnum({ EXPENSE: 'EXPENSE', INCOME: 'INCOME' }) kind?: 'EXPENSE' | 'INCOME';
  @IsOptional() @Transform(bool) @IsBoolean() includeInactive?: boolean;
}

export class CreateExpenseDto {
  /** Platform users must name the owner; owner users are forced to their own. */
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsUUID() categoryId!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount!: number;
  @Matches(DATE_RE, { message: 'incurredOn must be YYYY-MM-DD' }) incurredOn!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(120) payee?: string;
  /** Submit for approval immediately instead of keeping a draft. */
  @IsOptional() @IsBoolean() submit?: boolean;
}

export class UpdateExpenseDto {
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount?: number;
  @IsOptional() @Matches(DATE_RE, { message: 'incurredOn must be YYYY-MM-DD' }) incurredOn?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(120) payee?: string;
}

export class RejectExpenseDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class ExpenseQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() busId?: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsIn(['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED']) status?: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  @IsOptional() @IsEnum({ EXPENSE: 'EXPENSE', INCOME: 'INCOME' }) kind?: 'EXPENSE' | 'INCOME';
  @IsOptional() @Matches(DATE_RE) from?: string;
  @IsOptional() @Matches(DATE_RE) to?: string;
}
