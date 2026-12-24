import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDate, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class SeatIdsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @IsUUID('all', { each: true }) seatIds: string[];
}

export class UnlockSeatsDto {
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsUUID('all', { each: true }) seatIds?: string[];
}

export class BlockSeatsDto extends SeatIdsDto {
  @IsOptional() @IsString() @MaxLength(120) reason?: string;
}

export class ReserveSeatsDto extends SeatIdsDto {
  /** Who the seats are held for (agent, group, VIP …). */
  @IsString() @MinLength(2) @MaxLength(80) reservedFor: string;
  /** The hold lapses by itself at this time; omit to hold until released or sold. */
  @IsOptional() @Type(() => Date) @IsDate() until?: Date;
}
