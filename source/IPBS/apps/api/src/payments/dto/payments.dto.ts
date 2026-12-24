import { Type } from 'class-transformer';
import { IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQuery } from '../../common/dto/pagination';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class CreateOrderDto {
  @IsUUID() bookingId: string;
}

export class VerifyPaymentDto {
  @IsString() @IsNotEmpty() razorpayOrderId: string;
  @IsString() @IsNotEmpty() razorpayPaymentId: string;
  @IsString() @IsNotEmpty() razorpaySignature: string;
}

export class MockCompleteDto {
  @IsString() @IsNotEmpty() orderId: string;
  @IsIn(['success', 'failure']) outcome: 'success' | 'failure';
}

export class ReportFailureDto {
  @IsString() @IsNotEmpty() razorpayOrderId: string;
  @IsString() reason: string;
}

export class SettleManualRefundDto {
  /** How the money was handed back (receipt number, UPI reference, …). Recorded in the audit trail. */
  @IsString() @MinLength(3) @MaxLength(100) reference!: string;
}

export const PAYMENT_STATUSES = ['CREATED', 'SUCCESS', 'FAILED', 'REFUNDED'] as const;
export const REFUND_STATUSES = ['PENDING', 'PROCESSED', 'FAILED'] as const;
export const REFUND_REQUEST_STATUSES = ['PENDING_APPROVAL', 'PROCESSED', 'FAILED', 'REJECTED', 'CANCELLED'] as const;

export class PaymentQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsIn(PAYMENT_STATUSES) status?: (typeof PAYMENT_STATUSES)[number];
  @IsOptional() @IsString() @MaxLength(30) provider?: string;
  /** PNR or gateway order / payment id. */
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @Matches(DATE_RE) from?: string;
  @IsOptional() @Matches(DATE_RE) to?: string;
}

export class WebhookEventQuery extends PaginationQuery {
  @IsOptional() @IsIn(['RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED']) status?: 'RECEIVED' | 'PROCESSED' | 'IGNORED' | 'FAILED';
  @IsOptional() @IsString() @MaxLength(30) provider?: string;
}

export class RefundQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() bookingId?: string;
  @IsOptional() @IsIn(REFUND_STATUSES) status?: (typeof REFUND_STATUSES)[number];
  @IsOptional() @Matches(DATE_RE) from?: string;
  @IsOptional() @Matches(DATE_RE) to?: string;
}

export class RefundRequestQuery extends PaginationQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() bookingId?: string;
  @IsOptional() @IsIn(REFUND_REQUEST_STATUSES) status?: (typeof REFUND_REQUEST_STATUSES)[number];
}

export class CreateRefundRequestDto {
  @IsUUID() bookingId!: string;
  /** Amount to give back, in the booking currency. Must not exceed what is still refundable for the payment. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(10_000_000) amount!: number;
  @IsString() @MinLength(5) @MaxLength(500) reason!: string;
}

export class DecideRefundRequestDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(500) note?: string;
}

export class RejectRefundRequestDto {
  @IsString() @MinLength(3) @MaxLength(500) note!: string;
}
