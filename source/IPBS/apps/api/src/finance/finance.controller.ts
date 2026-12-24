import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { isPlatformUser } from '../common/owner-scope';
import { exportResponse, ExportFormat } from '../common/utils/export-response';
import { AdjustmentDto, BalancesQuery, CommissionSummaryQuery, OwnerLedgerQuery, ReconcileQuery, ReverseDto, StatementQuery, TransactionQuery } from './dto/ledger.dto';
import { FinanceAdminService } from './finance-admin.service';
import { LedgerQueryService } from './ledger-query.service';

/** CSV / Excel download shared by statements and reports (requires `reports.export`). */
export function csvResponse(user: AuthUser, res: Response, rows: Array<Record<string, unknown>>, name: string, format: ExportFormat = 'csv') {
  return exportResponse(user, res, rows, name, format, 'Statement');
}

@ApiTags('Admin – Finance – Ledger')
@ApiBearerAuth()
@Controller({ path: 'admin/finance', version: '1' })
export class FinanceController {
  constructor(
    private readonly query: LedgerQueryService,
    private readonly admin: FinanceAdminService,
  ) {}

  @Get('transactions')
  @RequirePermissions('finance.view')
  transactions(@CurrentUser() u: AuthUser, @Query() q: TransactionQuery) {
    return this.query.transactions(u, q);
  }

  @Get('transactions/:id')
  @RequirePermissions('finance.view')
  transaction(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.query.transaction(u, id);
  }

  @Post('transactions/:id/reverse')
  @RequirePermissions('finance.settings')
  reverse(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReverseDto) {
    return this.admin.reverse(u, id, dto.reason);
  }

  @Post('adjustments')
  @RequirePermissions('finance.settings')
  adjust(@CurrentUser() u: AuthUser, @Body() dto: AdjustmentDto) {
    return this.admin.adjust(u, dto);
  }

  @Get('owners/:ownerId/ledger')
  @RequirePermissions('finance.view')
  ledger(@CurrentUser() u: AuthUser, @Param('ownerId', ParseUUIDPipe) ownerId: string, @Query() q: OwnerLedgerQuery) {
    return this.query.ownerLedger(u, ownerId, q);
  }

  /** `?format=csv` downloads the statement (needs reports.export). */
  @Get('owners/:ownerId/statement')
  @RequirePermissions('finance.view')
  async statement(@CurrentUser() u: AuthUser, @Param('ownerId', ParseUUIDPipe) ownerId: string, @Query() q: StatementQuery, @Res({ passthrough: true }) res: Response) {
    const s = await this.query.statement(u, ownerId, q);
    if (q.format !== 'csv' && q.format !== 'xlsx') return s;
    return csvResponse(u, res, this.query.statementCsvRows(s), `statement-${s.owner.code}-${q.from}-${q.to}`, q.format);
  }

  @Get('commission/summary')
  @RequirePermissions('finance.view')
  commissionSummary(@CurrentUser() u: AuthUser, @Query() q: CommissionSummaryQuery) {
    return this.query.commissionSummary(u, q);
  }

  @Get('balances')
  @RequirePermissions('finance.view')
  balances(@CurrentUser() u: AuthUser, @Query() q: BalancesQuery) {
    return this.query.balances(u, q);
  }

  @Get('reconciliation')
  @RequirePermissions('finance.view')
  reconciliation(@CurrentUser() u: AuthUser, @Query() q: ReconcileQuery) {
    return this.admin.reconcile(u, q);
  }

  /** Posts every missing collection / refund / expense posting (idempotent). Platform users only. */
  @Post('reconciliation/run')
  @RequirePermissions('finance.settings')
  runReconciliation(@CurrentUser() u: AuthUser, @Query() q: ReconcileQuery) {
    if (!isPlatformUser(u)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only platform users can run reconciliation repairs.' });
    return this.admin.runRepair(q);
  }

  /** Bills recurring subscription components for today (the daily job does this automatically). */
  @Post('subscriptions/run')
  @RequirePermissions('finance.settings')
  runSubscriptions(@CurrentUser() u: AuthUser) {
    if (!isPlatformUser(u)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only platform users can run billing.' });
    return this.admin.runSubscriptions();
  }
}
