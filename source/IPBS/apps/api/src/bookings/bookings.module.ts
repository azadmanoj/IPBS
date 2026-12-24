import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { SeatsModule } from '../seats/seats.module';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';
import { PricingService } from './pricing.service';
import { RefundPolicy } from './refund-policy';
import { TicketService } from './ticket.service';

@Module({
  imports: [PaymentsModule, SeatsModule],
  controllers: [BookingsController],
  providers: [BookingsService, PricingService, TicketService, RefundPolicy],
  exports: [BookingsService, PricingService, RefundPolicy],
})
export class BookingsModule {}
