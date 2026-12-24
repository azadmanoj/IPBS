import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateCityDto {
  @IsString() @IsNotEmpty() @MaxLength(60) name: string;
  @IsString() @IsNotEmpty() @MaxLength(60) state: string;
}

export class CreateRouteDto {
  @IsUUID() sourceCityId: string;
  @IsUUID() destinationCityId: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(5000) distanceKm: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(4000) durationMinutes: number;
}

export class UpdateRouteDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5000) distanceKm?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(4000) durationMinutes?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class PointDto {
  @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @IsString() @IsNotEmpty() @MaxLength(200) address: string;
  @IsOptional() @IsString() @MaxLength(120) landmark?: string;
  @IsOptional() @Type(() => Number) @IsNumber() latitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() longitude?: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(1440) offsetMinutes: number;
}

export class UpdatePointDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200) address?: string;
  @IsOptional() @IsString() @MaxLength(120) landmark?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1440) offsetMinutes?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
