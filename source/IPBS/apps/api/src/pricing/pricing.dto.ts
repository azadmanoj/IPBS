import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDate, IsDefined, IsEnum, IsInt, IsNotEmpty, IsNumber, IsOptional,
  IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { PaginationQuery } from '../common/dto/pagination';

export enum ConditionFieldDto {
  DAY_OF_WEEK = 'DAY_OF_WEEK', IS_WEEKEND = 'IS_WEEKEND', IS_HOLIDAY = 'IS_HOLIDAY', DATE_RANGE = 'DATE_RANGE', ADVANCE_DAYS = 'ADVANCE_DAYS',
  OCCUPANCY_PERCENT = 'OCCUPANCY_PERCENT', SEAT_TYPE = 'SEAT_TYPE', DECK = 'DECK', SEAT_CATEGORY = 'SEAT_CATEGORY', BUS_TYPE = 'BUS_TYPE',
  IS_AC = 'IS_AC', ROUTE_ID = 'ROUTE_ID', BOARDING_POINT_ID = 'BOARDING_POINT_ID', DROPPING_POINT_ID = 'DROPPING_POINT_ID',
  DEPARTURE_HOUR = 'DEPARTURE_HOUR', SEAT_COUNT = 'SEAT_COUNT',
}
export enum OperatorDto { EQ = 'EQ', NE = 'NE', IN = 'IN', NOT_IN = 'NOT_IN', GTE = 'GTE', LTE = 'LTE', BETWEEN = 'BETWEEN' }
export enum ActionTypeDto {
  ADD_PERCENT = 'ADD_PERCENT', SUBTRACT_PERCENT = 'SUBTRACT_PERCENT', ADD_AMOUNT = 'ADD_AMOUNT', SUBTRACT_AMOUNT = 'SUBTRACT_AMOUNT',
  SET_PRICE = 'SET_PRICE', MULTIPLY = 'MULTIPLY',
}
export enum RuleScopeDto { GLOBAL = 'GLOBAL', OWNER = 'OWNER', ROUTE = 'ROUTE', BUS = 'BUS', TRIP = 'TRIP' }
export enum StackModeDto { STACK = 'STACK', EXCLUSIVE = 'EXCLUSIVE' }
export enum ApprovalStatusDto { PENDING = 'PENDING', APPROVED = 'APPROVED', REJECTED = 'REJECTED' }
export enum InitialStatusDto { PENDING = 'PENDING', APPROVED = 'APPROVED' }

const toBool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

export class RuleConditionDto {
  @IsEnum(ConditionFieldDto) field: ConditionFieldDto;
  @IsEnum(OperatorDto) operator: OperatorDto;
  /** Shape depends on field/operator; validated by the pricing rule evaluator. */
  @IsDefined() value: unknown;
}

export class RuleActionDto {
  @IsEnum(ActionTypeDto) type: ActionTypeDto;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) value: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) cap?: number;
  @IsOptional() @IsString() @MaxLength(80) label?: string;
}

export class CreatePricingRuleDto {
  @IsString() @IsNotEmpty() @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  /** Platform users only: restrict the rule to one owner's trips. Omit for a platform-wide rule. Forced for owner users. */
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsEnum(RuleScopeDto) scopeType?: RuleScopeDto;
  @IsOptional() @IsUUID() scopeId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100000) priority?: number;
  @IsOptional() @IsEnum(StackModeDto) stackMode?: StackModeDto;
  @IsOptional() @Type(() => Date) @IsDate() effectiveFrom?: Date;
  @IsOptional() @Type(() => Date) @IsDate() effectiveTo?: Date;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** Platform users only; owner-created rules are always PENDING until approved. */
  @IsOptional() @IsEnum(InitialStatusDto) status?: InitialStatusDto;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => RuleConditionDto) conditions?: RuleConditionDto[];
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => RuleActionDto) actions: RuleActionDto[];
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class UpdatePricingRuleDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsEnum(RuleScopeDto) scopeType?: RuleScopeDto;
  @IsOptional() @IsUUID() scopeId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100000) priority?: number;
  @IsOptional() @IsEnum(StackModeDto) stackMode?: StackModeDto;
  @IsOptional() @Type(() => Date) @IsDate() effectiveFrom?: Date;
  @IsOptional() @Type(() => Date) @IsDate() effectiveTo?: Date;
  /** Replaces all existing conditions (send [] to clear). */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => RuleConditionDto) conditions?: RuleConditionDto[];
  /** Replaces all existing actions. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => RuleActionDto) actions?: RuleActionDto[];
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class RuleReasonDto {
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class ListPricingRulesQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() platformOnly?: boolean;
  @IsOptional() @IsEnum(RuleScopeDto) scopeType?: RuleScopeDto;
  @IsOptional() @IsUUID() scopeId?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() isActive?: boolean;
  @IsOptional() @IsEnum(ApprovalStatusDto) status?: ApprovalStatusDto;
  @IsOptional() @IsString() @MaxLength(120) q?: string;
  /** Include versions that a newer approved version replaced (history view). */
  @IsOptional() @Transform(toBool) @IsBoolean() includeSuperseded?: boolean;
}

export class PreviewPricingDto {
  @IsUUID() tripId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ArrayUnique() @IsUUID('all', { each: true }) seatIds: string[];
  /** Pretend the booking happens at this instant (defaults to now). */
  @IsOptional() @Type(() => Date) @IsDate() at?: Date;
  @IsOptional() @IsUUID() boardingPointId?: string;
  @IsOptional() @IsUUID() droppingPointId?: string;
  @IsOptional() @IsString() @MaxLength(30) couponCode?: string;
  /** Also evaluate these draft rules (inactive / pending) on top of the live rules. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsUUID('all', { each: true }) includeRuleIds?: string[];
}

export class CreateHolidayDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' }) date: string;
  @IsString() @IsNotEmpty() @MaxLength(120) name: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(20) regionCode?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class UpdateHolidayDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' }) date?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(20) regionCode?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class ListHolidaysQuery extends PaginationQuery {
  /** Inclusive YYYY-MM-DD bounds. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @IsOptional() @IsString() @MaxLength(20) regionCode?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() isActive?: boolean;
}
