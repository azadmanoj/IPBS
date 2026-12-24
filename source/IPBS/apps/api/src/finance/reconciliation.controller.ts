import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { isPlatformUser } from '../common/owner-scope';
import { exportResponse, isExportFormat } from '../common/utils/export-response';
import { AdjustmentDecisionDto, AdjustmentRejectDto, AdjustmentRequestDto, AdjustmentRequestQuery, ExceptionQuery, ScanDto, WaiveExceptionDto } from './dto/reconciliation.dto';
import { FinanceAdminService } from './finance-admin.service';
import { ReconciliationExceptionsService } from './reconciliation-exceptions.service';

/** Reconciliation exceptions and the maker-checker adjustment workflow. Finalised ledger entries are never edited here. */
@ApiTags('Admin – Finance – Reconciliation')
@ApiBearerAuth()
@Controller({ path: 'admin/reconciliation', version: '1' })
export class ReconciliationController {
  constructor(
    private readonly exceptions: ReconciliationExceptionsService,
    private readonly admin: FinanceAdminService,
  ) {}

  private platformOnly(u: AuthUser) {
    if (!isPlatformUser(u)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Reconciliation is run by platform finance.' });
  }

  /** Daily platform-wide scan (gateway comparison is on demand only). */
  @Cron('30 3 * * *')
  async scheduled() {
    await this.exceptions.scan(null).catch(() => undefined);
  }

  /** `?format=csv|xlsx` exports the page of exceptions (needs reports.export). */
  @Get('exceptions')
  @RequirePermissions('reconciliation.view')
  async list(@CurrentUser() u: AuthUser, @Query() q: ExceptionQuery, @Res({ passthrough: true }) res: Response) {
    if (!isExportFormat(q.format)) return this.exceptions.list(u, q);
    const all = await this.exceptions.list(u, { ...q, page: 1, pageSize: 100 });
    const rows = all.items.map((e) => ({ kind: e.kind, severity: e.severity, status: e.status, owner: e.ownerId ?? '', expected: e.expectedAmount ?? '', actual: e.actualAmount ?? '', difference: e.difference ?? '', message: e.message, firstSeenAt: e.firstSeenAt, lastSeenAt: e.lastSeenAt, resolutionNote: e.resolutionNote ?? '' }));
    return exportResponse(u, res, rows, 'ipbs-reconciliation-exceptions', q.format, 'Exceptions');
  }

  @Get('exceptions/:id')
  @RequirePermissions('reconciliation.view')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.exceptions.get(u, id);
  }

  /** Compares payments, bookings, refunds, ledger and settlements and records every disagreement. */
  @Post('scan')
  @HttpCode(200)
  @RequirePermissions('reconciliation.manage')
  scan(@CurrentUser() u: AuthUser, @Body() dto: ScanDto) {
    this.platformOnly(u);
    return this.exceptions.scan(u, dto);
  }

  /** Re-posts missing ledger postings (idempotent) and rescans. */
  @Post('repair')
  @HttpCode(200)
  @RequirePermissions('reconciliation.manage')
  async repair(@CurrentUser() u: AuthUser, @Body() dto: ScanDto) {
    this.platformOnly(u);
    const repaired = await this.admin.runRepair({ ownerId: dto.ownerId });
    return { repaired, scan: await this.exceptions.scan(u, { ownerId: dto.ownerId }) };
  }

  @Post('exceptions/:id/waive')
  @HttpCode(200)
  @RequirePermissions('reconciliation.approve')
  waive(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: WaiveExceptionDto) {
    return this.exceptions.waive(u, id, dto.note);
  }

  @Get('adjustment-requests')
  @RequirePermissions('reconciliation.view')
  listAdjustments(@CurrentUser() u: AuthUser, @Query() q: AdjustmentRequestQuery) {
    return this.exceptions.listAdjustments(u, q);
  }

  @Post('adjustment-requests')
  @RequirePermissions('reconciliation.manage')
  requestAdjustment(@CurrentUser() u: AuthUser, @Body() dto: AdjustmentRequestDto) {
    return this.exceptions.requestAdjustment(u, dto);
  }

  @Post('adjustment-requests/:id/approve')
  @HttpCode(200)
  @RequirePermissions('reconciliation.approve')
  approveAdjustment(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdjustmentDecisionDto) {
    return this.exceptions.decideAdjustment(u, id, true, dto.note);
  }

  @Post('adjustment-requests/:id/reject')
  @HttpCode(200)
  @RequirePermissions('reconciliation.approve')
  rejectAdjustment(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdjustmentRejectDto) {
    return this.exceptions.decideAdjustment(u, id, false, dto.note);
  }
}
