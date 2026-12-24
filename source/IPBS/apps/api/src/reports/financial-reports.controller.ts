import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { ownerFilter } from '../common/owner-scope';
import { exportResponse, isExportFormat } from '../common/utils/export-response';
import { FinancialReportQuery } from './dto/reports.dto';
import { FinancialReportFilter, FinancialReportsService } from './financial-reports.service';

/**
 * Financial reports. Same access rules as the dashboards: `reports.financial` to read, `reports.export` on top for CSV / Excel, and
 * owner users are always limited to their own owner (the owner filter is derived from the account, never from the request).
 * `?format=csv|xlsx` returns exactly the rows the screen shows.
 */
@ApiTags('Admin – Financial reports')
@ApiBearerAuth()
@RequirePermissions('reports.financial')
@Controller({ path: 'admin/reports/financial', version: '1' })
export class FinancialReportsController {
  constructor(private readonly reports: FinancialReportsService) {}

  private filter(u: AuthUser, q: FinancialReportQuery): FinancialReportFilter {
    return { from: q.from, to: q.to, ownerId: ownerFilter(u, q.ownerId), routeId: q.routeId, busId: q.busId, granularity: q.granularity, groupBy: q.groupBy };
  }

  private respond(u: AuthUser, res: Response, rows: Array<Record<string, unknown>>, name: string, q: FinancialReportQuery) {
    return isExportFormat(q.format) ? exportResponse(u, res, rows, name, q.format) : rows;
  }

  @Get('revenue-trends')
  async revenueTrends(@CurrentUser() u: AuthUser, @Query() q: FinancialReportQuery, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.revenueTrends(this.filter(u, q)), 'ipbs-revenue-trends', q);
  }

  @Get('commission')
  async commission(@CurrentUser() u: AuthUser, @Query() q: FinancialReportQuery, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.commission(this.filter(u, q)), 'ipbs-commission', q);
  }

  @Get('owner-payables')
  async ownerPayables(@CurrentUser() u: AuthUser, @Query() q: FinancialReportQuery, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.ownerPayables(this.filter(u, q)), 'ipbs-owner-payables', q);
  }

  @Get('refunds')
  async refunds(@CurrentUser() u: AuthUser, @Query() q: FinancialReportQuery, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.refundsSummary(this.filter(u, q)), 'ipbs-refunds-cancellations', q);
  }

  @Get('refund-details')
  async refundDetails(@CurrentUser() u: AuthUser, @Query() q: FinancialReportQuery, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.refundDetails(this.filter(u, q)), 'ipbs-refund-details', q);
  }

  @Get('occupancy')
  async occupancy(@CurrentUser() u: AuthUser, @Query() q: FinancialReportQuery, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.occupancy(this.filter(u, q)), `ipbs-occupancy-${q.groupBy === 'route' ? 'route' : 'bus'}`, q);
  }

  @Get('expenses-pnl')
  async expensesPnl(@CurrentUser() u: AuthUser, @Query() q: FinancialReportQuery, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.expensesAndPnl(this.filter(u, q)), 'ipbs-expenses-pnl', q);
  }

  @Get('settlements')
  async settlements(@CurrentUser() u: AuthUser, @Query() q: FinancialReportQuery, @Res({ passthrough: true }) res: Response) {
    return this.respond(u, res, await this.reports.settlementHistory(this.filter(u, q)), 'ipbs-settlement-history', q);
  }
}
