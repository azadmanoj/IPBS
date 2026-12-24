import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { ownerFilter } from '../common/owner-scope';
import { canSeePassengers } from '../common/pii';
import { exportResponse, isExportFormat } from '../common/utils/export-response';
import { DateRangeQuery, MonthlyQuery, PaymentsReportQuery } from './dto/reports.dto';
import { ReportsService } from './reports.service';

@ApiTags('Admin – Reports')
@ApiBearerAuth()
@RequirePermissions('reports.view')
@Controller({ path: 'admin/reports', version: '1' })
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** `?format=csv|xlsx` downloads the same rows as a file (needs reports.export). */
  private respond(user: AuthUser, res: Response, rows: Array<Record<string, unknown>>, name: string, format?: string) {
    if (!isExportFormat(format)) return rows;
    return exportResponse(user, res, rows, name, format);
  }

  @Get('revenue/daily')
  async daily(@Query() q: DateRangeQuery, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.dailyRevenue(q.from, q.to, ownerFilter(u, q.ownerId)), 'ipbs-daily-revenue', q.format);
  }

  @Get('revenue/monthly')
  async monthly(@Query() q: MonthlyQuery, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.monthlyRevenue(q.year, ownerFilter(u, q.ownerId)), 'ipbs-monthly-revenue', q.format);
  }

  @Get('routes')
  async routes(@Query() q: DateRangeQuery, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.routeWise(q.from, q.to, ownerFilter(u, q.ownerId)), 'ipbs-route-bookings', q.format);
  }

  @Get('bus-occupancy')
  async occupancy(@Query() q: DateRangeQuery, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.busOccupancy(q.from, q.to, ownerFilter(u, q.ownerId)), 'ipbs-bus-occupancy', q.format);
  }

  @Get('payments')
  async payments(@Query() q: PaymentsReportQuery, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.payments(q.from, q.to, q.status, ownerFilter(u, q.ownerId), canSeePassengers(u)), 'ipbs-payments', q.format);
  }
}
