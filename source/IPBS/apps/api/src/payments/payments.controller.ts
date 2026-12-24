import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AuthUser, CurrentUser, Public, RequirePermissions } from '../common/decorators';
import {
  CreateOrderDto, CreateRefundRequestDto, DecideRefundRequestDto, MockCompleteDto, PaymentQuery, RefundQuery, RefundRequestQuery, RejectRefundRequestDto, ReportFailureDto,
  SettleManualRefundDto, VerifyPaymentDto, WebhookEventQuery,
} from './dto/payments.dto';
import { PaymentOpsService } from './payment-ops.service';
import { PaymentWebhooksService } from './payment-webhooks.service';
import { PaymentsService } from './payments.service';
import { RefundRequestsService } from './refund-requests.service';
import { RefundsService } from './refunds.service';

@ApiTags('Payments')
@Controller({ path: 'payments', version: '1' })
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly webhooks: PaymentWebhooksService,
  ) {}

  @Public()
  @Get('config')
  config() {
    return this.payments.publicConfig();
  }

  @ApiBearerAuth()
  @Post('orders')
  createOrder(@CurrentUser() user: AuthUser, @Body() dto: CreateOrderDto) {
    return this.payments.createOrder(user.id, dto.bookingId);
  }

  @ApiBearerAuth()
  @Post('verify')
  @HttpCode(200)
  verify(@CurrentUser() user: AuthUser, @Body() dto: VerifyPaymentDto) {
    return this.payments.verify(user.id, dto.razorpayOrderId, dto.razorpayPaymentId, dto.razorpaySignature);
  }

  @ApiBearerAuth()
  @Post('failure')
  @HttpCode(200)
  failure(@CurrentUser() user: AuthUser, @Body() dto: ReportFailureDto) {
    return this.payments.markFailed(dto.razorpayOrderId, dto.reason, user.id);
  }

  /** Local development only – returns 404 unless the active payment gateway is the mock one. */
  @ApiBearerAuth()
  @Post('mock/complete')
  @HttpCode(200)
  mockComplete(@CurrentUser() user: AuthUser, @Body() dto: MockCompleteDto) {
    return this.payments.mockComplete(user.id, dto.orderId, dto.outcome);
  }

  /** Provider callbacks (`razorpay`, `mock`, …): signature-verified over the raw body and processed once per event id. */
  @Public()
  @SkipThrottle()
  @Post('webhook/:provider')
  @HttpCode(200)
  webhook(@Param('provider') provider: string, @Req() req: Request & { rawBody?: Buffer }) {
    return this.webhooks.handle(provider, req.rawBody, req.headers as Record<string, string | undefined>);
  }
}

@ApiTags('Admin – Payments')
@ApiBearerAuth()
@Controller({ path: 'admin/payments', version: '1' })
export class PaymentsAdminController {
  constructor(private readonly ops: PaymentOpsService) {}

  @Get()
  @RequirePermissions('payments.view')
  list(@CurrentUser() u: AuthUser, @Query() q: PaymentQuery) {
    return this.ops.list(u, q);
  }

  /** Platform-only operational feed of provider callbacks. Declared before `:id` so it is not read as an id. */
  @Get('webhook-events')
  @RequirePermissions('payments.manage')
  webhookEvents(@Query() q: WebhookEventQuery) {
    return this.ops.webhookEvents(q);
  }

  @Post('sweep')
  @HttpCode(200)
  @RequirePermissions('payments.manage')
  sweep() {
    return this.ops.sweep();
  }

  @Get(':id')
  @RequirePermissions('payments.view')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.ops.get(u, id);
  }

  @Post(':id/recheck')
  @HttpCode(200)
  @RequirePermissions('payments.manage')
  recheck(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.ops.recheckForUser(u, id);
  }
}

@ApiTags('Admin – Refunds')
@ApiBearerAuth()
@Controller({ path: 'admin/refunds', version: '1' })
export class RefundsAdminController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly refunds: RefundsService,
  ) {}

  @Get()
  @RequirePermissions('refunds.view')
  list(@CurrentUser() u: AuthUser, @Query() q: RefundQuery) {
    return this.refunds.list(u, q);
  }

  @Get(':id')
  @RequirePermissions('refunds.view')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.refunds.get(u, id);
  }

  /** Asks the gateway where a pending refund stands. */
  @Post(':id/sync')
  @HttpCode(200)
  @RequirePermissions('payments.manage')
  sync(@Param('id', ParseUUIDPipe) id: string) {
    return this.refunds.sync(id);
  }

  @Post(':id/retry')
  @HttpCode(200)
  @RequirePermissions('payments.manage')
  retry(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.refunds.retry(id, u);
  }

  @Post(':id/settle-manual')
  @HttpCode(200)
  @RequirePermissions('bookings.manage')
  settle(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SettleManualRefundDto) {
    return this.payments.settleManualRefund(id, u, dto.reference);
  }
}

@ApiTags('Admin – Refund requests')
@ApiBearerAuth()
@Controller({ path: 'admin/refund-requests', version: '1' })
export class RefundRequestsController {
  constructor(private readonly requests: RefundRequestsService) {}

  @Get()
  @RequirePermissions('refunds.view')
  list(@CurrentUser() u: AuthUser, @Query() q: RefundRequestQuery) {
    return this.requests.list(u, q);
  }

  @Get(':id')
  @RequirePermissions('refunds.view')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.get(u, id);
  }

  @Post()
  @RequirePermissions('refunds.request')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateRefundRequestDto) {
    return this.requests.create(u, dto);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('refunds.approve')
  approve(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideRefundRequestDto) {
    return this.requests.approve(u, id, dto.note);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('refunds.approve')
  reject(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectRefundRequestDto) {
    return this.requests.reject(u, id, dto.note);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions('refunds.request')
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.cancel(u, id);
  }

  @Post(':id/retry')
  @HttpCode(200)
  @RequirePermissions('payments.manage')
  retry(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.retry(u, id);
  }
}
