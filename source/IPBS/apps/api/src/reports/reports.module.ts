import { Module } from '@nestjs/common';
import { FinancialReportsController } from './financial-reports.controller';
import { FinancialReportsService } from './financial-reports.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  controllers: [ReportsController, FinancialReportsController],
  providers: [ReportsService, FinancialReportsService],
  exports: [ReportsService, FinancialReportsService],
})
export class ReportsModule {}
