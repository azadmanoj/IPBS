import { Module } from '@nestjs/common';
import { PaymentsAdminController, PaymentsController, RefundRequestsController, RefundsAdminController } from './payments.controller';
import { PaymentOpsService } from './payment-ops.service';
import { PaymentWebhooksService } from './payment-webhooks.service';
import { PaymentsService } from './payments.service';
import { RefundRequestsService } from './refund-requests.service';
import { RefundsService } from './refunds.service';

@Module({
  controllers: [PaymentsController, PaymentsAdminController, RefundsAdminController, RefundRequestsController],
  providers: [PaymentsService, RefundsService, PaymentWebhooksService, PaymentOpsService, RefundRequestsService],
  exports: [PaymentsService, RefundsService, PaymentOpsService],
})
export class PaymentsModule {}
