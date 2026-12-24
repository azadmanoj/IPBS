import { IsOptional, IsUUID, Matches } from 'class-validator';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export class OverviewQuery {
  /** First business day of the period (YYYY-MM-DD, business timezone). Default: 29 days before `to`. */
  @IsOptional() @Matches(YMD, { message: 'from must be YYYY-MM-DD' }) from?: string;
  /** Last business day of the period, inclusive. Default: today. */
  @IsOptional() @Matches(YMD, { message: 'to must be YYYY-MM-DD' }) to?: string;
  /** Platform users may narrow to one owner; owner users are always confined to their own. */
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() routeId?: string;
  /** Narrow to one bus (an owner user can only name one of their own buses; any other bus simply yields no data). */
  @IsOptional() @IsUUID() busId?: string;
}
