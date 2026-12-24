import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module';
import { BoardingService } from './boarding.service';
import { BookingModificationsService } from './booking-modifications.service';
import { OfflineBookingsController } from './offline-bookings.controller';
import { OfflineBookingsService } from './offline-bookings.service';

/** Admin / offline / walk-in / agent bookings, partial payments and booking modifications. */
@Module({
  imports: [BookingsModule],
  controllers: [OfflineBookingsController],
  providers: [OfflineBookingsService, BookingModificationsService, BoardingService],
  exports: [OfflineBookingsService],
})
export class OfflineBookingsModule {}
