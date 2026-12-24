import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';
import { TripChangesController } from './trip-changes.controller';
import { TripChangesService } from './trip-changes.service';
import { TripsController } from './trips.controller';
import { TripsService } from './trips.service';

@Module({
  imports: [BookingsModule],
  controllers: [TripsController, TripChangesController, SchedulesController],
  providers: [TripsService, TripChangesService, SchedulesService],
  exports: [TripsService],
})
export class TripsModule {}
