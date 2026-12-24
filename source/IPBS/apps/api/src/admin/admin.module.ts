import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module';
import { FinanceModule } from '../finance/finance.module';
import { ReportsModule } from '../reports/reports.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { DashboardOverviewService } from './dashboard-overview.service';

@Module({
  imports: [BookingsModule, ReportsModule, FinanceModule],
  controllers: [AdminController],
  providers: [AdminService, DashboardOverviewService],
})
export class AdminModule {}
