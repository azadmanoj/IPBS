import { Module } from '@nestjs/common';
import { AssignmentsService } from './assignments.service';
import { FleetAlertsService } from './fleet-alerts.service';
import { FleetController } from './fleet.controller';
import { FleetService } from './fleet.service';

/** Fleet operations: vehicle documents, maintenance schedules, alerts, extra crew assignments. */
@Module({
  controllers: [FleetController],
  providers: [FleetService, FleetAlertsService, AssignmentsService],
  exports: [FleetService, FleetAlertsService],
})
export class FleetModule {}
