import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ForbiddenException } from '@nestjs/common';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { isPlatformUser } from '../common/owner-scope';
import { exportResponse } from '../common/utils/export-response';
import {
  CancelSettlementDto, ConfirmPayoutDto, CreateSettlementDto, FailPayoutDto, GenerateSettlementsDto, InitiatePayoutDto, ReversePayoutDto, SettlementQuery, StatementFormatQuery,
} from './dto/settlements.dto';
import { SettlementPayoutsService } from './settlement-payouts.service';
import { SettlementStatementService } from './settlement-statements.service';
import { SettlementsService } from './settlements.service';

/** Settlements: owner users get read-only access to their own; creation/approval need settlements.manage / settlements.approve. */
@ApiTags('Admin – Finance – Settlements')
@ApiBearerAuth()
@Controller({ path: 'admin/finance/settlements', version: '1' })
export class SettlementsController {
  constructor(
    private readonly settlements: SettlementsService,
    private readonly payouts: SettlementPayoutsService,
    private readonly statements: SettlementStatementService,
  ) {}

  @Get()
  @RequirePermissions('settlements.view')
  list(@CurrentUser() u: AuthUser, @Query() q: SettlementQuery) {
    return this.settlements.list(u, q);
  }

  /** Settlement statement. `?format=csv|xlsx` downloads it (needs reports.export); owners only ever get their own. */
  @Get(':id/statement')
  @RequirePermissions('settlements.view')
  async statement(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: StatementFormatQuery, @Res({ passthrough: true }) res: Response) {
    const st = await this.statements.build(u, id);
    if (q.format !== 'csv' && q.format !== 'xlsx') return st;
    const { rows, summary } = this.statements.exportSheets(st);
    return exportResponse(u, res, rows, `settlement-${st.settlement.owner.code}-${st.settlement.periodStart.toISOString().slice(0, 10)}`, q.format, 'Entries', [summary]);
  }

  /** Declared before `:id` so it is not read as a settlement id. */
  @Get('payout-methods')
  @RequirePermissions('settlements.payout')
  payoutMethods() {
    return this.payouts.methods();
  }

  @Get(':id/payouts')
  @RequirePermissions('settlements.view')
  listPayouts(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.payouts.list(u, id);
  }

  @Get(':id')
  @RequirePermissions('settlements.view')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.settlements.get(u, id);
  }

  /** Idempotent per owner + period: repeating the call returns the existing settlement (HTTP 200). */
  @Post()
  @RequirePermissions('settlements.manage')
  async create(@CurrentUser() u: AuthUser, @Body() dto: CreateSettlementDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.settlements.create(u, dto);
    res.status(r.outcome === 'CREATED' ? HttpStatus.CREATED : HttpStatus.OK);
    if (!r.settlement) return { outcome: r.outcome, settlement: null, carriedForward: r.outcome === 'BELOW_MINIMUM', netPayable: r.netPayable ?? 0, minimumPayout: r.minimumPayout ?? null, eligibleEntries: r.eligibleEntries ?? 0 };
    return { ...r.settlement, outcome: r.outcome };
  }

  /** Runs the scheduled generation now for one owner (or every owner with unsettled entries). */
  @Post('generate')
  @RequirePermissions('settlements.manage')
  generate(@CurrentUser() u: AuthUser, @Body() dto: GenerateSettlementsDto) {
    if (!isPlatformUser(u)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only platform users can generate settlements in bulk.' });
    return this.settlements.generate({ ownerId: dto.ownerId, force: true });
  }

  @Post(':id/submit')
  @RequirePermissions('settlements.manage')
  submit(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.settlements.submit(u, id);
  }

  @Post(':id/approve')
  @RequirePermissions('settlements.approve')
  approve(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.settlements.approve(u, id);
  }

  /** Step 1 of paying: records the intent to transfer the net payable. The settlement is not PAID until the bank reference is confirmed. */
  @Post(':id/payouts')
  @RequirePermissions('settlements.payout')
  initiatePayout(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: InitiatePayoutDto) {
    return this.payouts.initiate(u, id, dto.method);
  }

  /** Step 2: the bank's reference (UTR) is recorded and the ledger payout is posted. Needs a different user than the one who initiated. */
  @Post('payouts/:payoutId/confirm')
  @HttpCode(200)
  @RequirePermissions('settlements.payout')
  confirmPayout(@CurrentUser() u: AuthUser, @Param('payoutId', ParseUUIDPipe) payoutId: string, @Body() dto: ConfirmPayoutDto) {
    return this.payouts.confirm(u, payoutId, dto);
  }

  @Post('payouts/:payoutId/fail')
  @HttpCode(200)
  @RequirePermissions('settlements.payout')
  failPayout(@CurrentUser() u: AuthUser, @Param('payoutId', ParseUUIDPipe) payoutId: string, @Body() dto: FailPayoutDto) {
    return this.payouts.fail(u, payoutId, dto.reason);
  }

  @Post('payouts/:payoutId/reverse')
  @HttpCode(200)
  @RequirePermissions('settlements.payout')
  reversePayout(@CurrentUser() u: AuthUser, @Param('payoutId', ParseUUIDPipe) payoutId: string, @Body() dto: ReversePayoutDto) {
    return this.payouts.reverse(u, payoutId, dto.reason);
  }

  @Post(':id/cancel')
  @RequirePermissions('settlements.manage')
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelSettlementDto) {
    return this.settlements.cancel(u, id, dto.reason);
  }
}
